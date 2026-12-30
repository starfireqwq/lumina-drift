import { clampSheetHeightRatio, nextSheetHeight } from './toolWindowBall';
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { VH_UNIT } from '../../utils/viewportUnits';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, ArrowUpDown, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Columns2, ExternalLink, GripHorizontal, GripVertical, Maximize2, Minimize2, MoreVertical, PanelBottom, PanelLeft, PanelRight, Square, Undo2, X } from 'lucide-react';
import {
  dockColKey, DockSide, dockActions, type FloatGroupState, type FloatPillOrientation, type FloatPillPos, FloatRect,
  getDockColumnState, getDockColumnWidth, getDockLayout, getFloatGroupState, getSideDockColumns, getSideDockTotalWidth,
  isToolDockPanel, MAX_DOCK_COLUMNS, panelColOf, PanelId, PanelPlace, type ToolDockPanelId, useDockDrawers, useDockLayout, useFloatsAllowed,
} from './dockStore';
import { getPanelDisplayTitle, renderPanelIcon } from './panelIcons';
import { isAtSideEdge } from './touchFloatStore';
import { getUiScale, useUiScale } from '../../theme/uiScale';
import { useI18n } from '../../context/I18nContext';
import { OverlayPresence } from '../OverlayPresence';
import {
  canPopOutPanel, closePanelPopout, forgetRestorablePopouts, installPanelPopoutHooks, PanelWindowContext, restorablePopouts, isOutsideViewport, isPanelPoppedOut, openPanelPopout,
  panelIdFromPopoutName, POPOUT_HEADER_PX, screenToClient, usePanelPopouts,
} from './panelPopout';
import { syncReferenceModeWithPopout, useReferenceDisplayState } from '../../services/referenceDisplayMode';

export interface PanelDef {
  id: PanelId;
  title: string;
  icon: React.ReactNode;
  render: () => React.ReactNode;
  /** Small badge text next to the title (e.g. member count) */
  badge?: React.ReactNode;
  onClose?: () => void;
}

export function ToolDockSlot({ host }: { host: HTMLElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = slot.current;
    node?.appendChild(host);
    return () => {
      if (node && host.parentNode === node) node.removeChild(host);
    };
  }, [host]);
  return <div ref={slot} className="contents" />;
}

const PLACE_OPTIONS = [
  { place: 'right', label: 'dockRight', icon: <PanelRight className="h-3.5 w-3.5" /> },
  { place: 'left', label: 'dockLeft', icon: <PanelLeft className="h-3.5 w-3.5" /> },
  { place: 'bottom', label: 'dockBottom', icon: <PanelBottom className="h-3.5 w-3.5" /> },
  { place: 'float', label: 'floatWindow', icon: <Square className="h-3.5 w-3.5" /> },
] as const;

/** Starts a pointer drag that reports the total movement since the press. */
export const startDrag = (
  e: React.PointerEvent,
  onMove: (dx: number, dy: number, ev: PointerEvent) => void,
  onEnd?: (ev: PointerEvent) => void,
) => {
  e.preventDefault();
  e.stopPropagation();
  const target = e.currentTarget as HTMLElement;
  try {
    target.setPointerCapture(e.pointerId);
  } catch {
    // capture can fail if the pointer is already gone
  }
  const sx = e.clientX;
  const sy = e.clientY;
  const move = (ev: PointerEvent) => onMove(ev.clientX - sx, ev.clientY - sy, ev);
  const up = (ev: PointerEvent) => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
    onEnd?.(ev);
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
};

/* ------------------------------------------------------------------------------------------------
 * Drag-and-drop docking (CSP / Krita style): drag any panel header or tab, or a floating window's
 * title bar. While dragging, the spot it would land on lights up: a dock (with the insertion line),
 * a screen edge (a new dock), another floating window (becomes a tab) or empty space (floats).
 * ---------------------------------------------------------------------------------------------- */

type DragSource =
  | { kind: 'panel'; id: PanelId }
  | { kind: 'group'; group: string; ids: PanelId[]; fromDock?: true }
  | { kind: 'pill-group'; group: string; ids: PanelId[] }
  | { kind: 'pill-item'; id: PanelId; fromGroup: string; orientation: FloatPillOrientation }
  | { kind: 'rail' };

type DropTarget =
  | { kind: 'dock'; side: DockSide; col?: number; index: number; before?: PanelId | null; zone: DOMRect; line?: { x: number; y: number; w: number; h: number } }
  | { kind: 'dock-col'; side: 'left' | 'right'; insertCol: number; zone: DOMRect; line: { x: number; y: number; w: number; h: number } }
  | { kind: 'tab'; group: string; leader: PanelId; zone: DOMRect }
  | { kind: 'pill-merge'; group: string; leader: PanelId; zone: DOMRect }
  | { kind: 'pill-detach'; pos: FloatPillPos; zone: DOMRect }
  | { kind: 'float'; rect: FloatRect }
  | { kind: 'rail'; side: 'left' | 'right'; zone: DOMRect }
  | { kind: 'window'; id: PanelId };

interface DragState {
  source: DragSource;
  x: number;
  y: number;
  label: string;
  target: DropTarget | null;
}

let drag: DragState | null = null;
const dragListeners = new Set<() => void>();
const setDrag = (next: DragState | null) => {
  drag = next;
  dragListeners.forEach((l) => l());
};
const useDrag = () => useSyncExternalStore(
  (cb) => { dragListeners.add(cb); return () => dragListeners.delete(cb); },
  () => drag,
  () => drag,
);

const EDGE = 56;
const PILL_MAGNET_RADIUS = 12;
const rectOf = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
const box = (x: number, y: number, w: number, h: number) => new DOMRect(x, y, w, h);
const containsPoint = (rect: DOMRect, x: number, y: number, padding = 0) =>
  x >= rect.left - padding && x <= rect.right + padding && y >= rect.top - padding && y <= rect.bottom + padding;

const getPillSizePx = (ui: number) => Math.round(44 * ui);
const clampPillPos = ({ x, y }: FloatPillPos, width: number, height: number): FloatPillPos => ({
  x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
  y: Math.max(48, Math.min(y, window.innerHeight - height - 8)),
});

const draggedPanels = (source: Exclude<DragSource, { kind: 'rail' }>) => 'id' in source ? [source.id] : source.ids;

const findMagneticPillTarget = (x: number, y: number, excludeGroup: string | null, excludeEl?: HTMLElement | null) => {
  const layout = getDockLayout();
  let target: Extract<DropTarget, { kind: 'pill-merge' }> | null = null;
  let nearest = Infinity;
  for (const el of document.querySelectorAll<HTMLElement>('[data-float-pill]')) {
    const group = el.dataset.floatPill;
    if (!group || group === excludeGroup || el === excludeEl) continue;
    const zone = el.getBoundingClientRect();
    if (!containsPoint(zone, x, y, PILL_MAGNET_RADIUS)) continue;
    const distance = Math.hypot(x - (zone.left + zone.width / 2), y - (zone.top + zone.height / 2));
    if (distance >= nearest) continue;
    const leader = layout.order.find((id) => isVisibleFloatMember(layout, id, group));
    if (!leader) continue;
    nearest = distance;
    target = { kind: 'pill-merge', group, leader, zone };
  }
  return target;
};

const isVisibleFloatMember = (layout: ReturnType<typeof getDockLayout>, id: PanelId, group: string) => {
  const panel = layout.panels[id];
  return panel.place === 'float' && panel.visible && panel.group === group;
};

/** What lies under the pointer for this drag (null: nowhere to drop, the drag is cancelled) */
/** False in the layouts without docks (touch, 口袋, 極簡): a window dropped at the edge must not vanish into one */
let docksShown = true;
const DocklessContext = createContext(false);
/** Windows float freely wherever there is no dock to hold them */
const usePanelFloats = () => {
  const allowed = useFloatsAllowed();
  return useContext(DocklessContext) || allowed;
};

const findTarget = (x: number, y: number, source: DragSource, floats: boolean, exclude?: HTMLElement | null): DropTarget | null => {
  if (source.kind === 'rail') {
    const root = rectOf('[data-dock-root]');
    if (!root) return null;
    const side = x < root.left + root.width / 2 ? 'left' : 'right';
    return { kind: 'rail', side, zone: box(side === 'left' ? root.left : root.right - 88, root.top, 88, root.height) };
  }
  const layout = getDockLayout();
  const moving = draggedPanels(source);
  // 獨立視窗: released outside the app / browser window, a single panel becomes its own OS window
  if (isOutsideViewport(x, y, window.innerWidth, window.innerHeight)) {
    const single = source.kind === 'panel' || (source.kind === 'group' && moving.length === 1) ? moving[0] : null;
    return floats && single && canPopOutPanel(single) ? { kind: 'window', id: single } : null;
  }
  const dockableTool = moving.some(isToolDockPanel);
  const myGroup = 'group' in source ? source.group : source.kind === 'pill-item' ? source.fromGroup
    : layout.panels[source.id].group;
  if (floats && !dockableTool) {
    const pill = findMagneticPillTarget(x, y, myGroup, exclude);
    if (pill) return pill;
    if (source.kind === 'pill-item') {
      const ownPill = rectOf(`[data-float-pill="${CSS.escape(source.fromGroup)}"]`);
      if (ownPill && containsPoint(ownPill, x, y)) return null;
    }
  }
  // The window being moved must not hide what is under the pointer
  const pointerEvents = exclude?.style.pointerEvents ?? '';
  if (exclude) exclude.style.pointerEvents = 'none';
  const hit = document.elementFromPoint(x, y);
  if (exclude) exclude.style.pointerEvents = pointerEvents;

  // 1. Another floating window: join it as a tab (a tab dropped back on its own window: nothing)
  const win = hit?.closest<HTMLElement>('[data-float-group]:not([data-float-pill])');
  const winGroup = win?.getAttribute('data-float-group');
  if (!dockableTool && win && winGroup && floats) {
    if (winGroup === myGroup) return null;
    const leader = layout.order.find((id) => isVisibleFloatMember(layout, id, winGroup));
    if (leader) return { kind: 'tab', group: winGroup, leader, zone: win.getBoundingClientRect() };
  }

  if (!docksShown) return null;

  // 2. An existing dock: split into a new side column at left/right edges, merge over header/center, or insert vertically
  const dockEl = hit?.closest<HTMLElement>('[data-dock-side]');
  const dockSide = dockEl?.getAttribute('data-dock-side') as DockSide | null;
  if (dockEl && dockSide && (!dockableTool || dockSide !== 'bottom')) {
    const vertical = dockSide !== 'bottom';
    const dockCol = vertical ? Math.max(0, Number(dockEl.getAttribute('data-dock-col') ?? '0') || 0) : 0;
    const zone = dockEl.getBoundingClientRect();

    if (vertical && (dockSide === 'left' || dockSide === 'right')) {
      const existingCols = getSideDockColumns(layout, dockSide);
      const sameColVisible = layout.order.filter((id) =>
        layout.panels[id].visible && layout.panels[id].place === dockSide && panelColOf(layout.panels[id]) === dockCol);
      const leavesPanelBehind = sameColVisible.some((id) => !moving.includes(id));
      const fromOtherPlaceOrCol = moving.some((id) =>
        layout.panels[id].place !== dockSide || panelColOf(layout.panels[id]) !== dockCol);
      const canAddCol = existingCols.length < MAX_DOCK_COLUMNS && (fromOtherPlaceOrCol || leavesPanelBehind);
      const colEdge = Math.min(36, Math.max(12, Math.round(zone.width * 0.2)));
      const previewW = Math.max(28, Math.min(72, Math.round(zone.width * 0.32)));

      if (canAddCol && x < zone.left + colEdge) {
        return {
          kind: 'dock-col',
          side: dockSide,
          insertCol: dockCol,
          zone: box(zone.left, zone.top, previewW, zone.height),
          line: { x: zone.left - 2, y: zone.top + 4, w: 4, h: zone.height - 8 },
        };
      }
      if (canAddCol && x > zone.right - colEdge) {
        return {
          kind: 'dock-col',
          side: dockSide,
          insertCol: dockCol + 1,
          zone: box(zone.right - previewW, zone.top, previewW, zone.height),
          line: { x: zone.right - 2, y: zone.top + 4, w: 4, h: zone.height - 8 },
        };
      }
    }

    const hovered = hit?.closest<HTMLElement>('[data-dock-leader]');
    if (hovered?.dataset.dockGroup === myGroup) return null;
    const sections = Array.from(dockEl.querySelectorAll<HTMLElement>('[data-dock-leader]')).flatMap((section) => {
      const leader = section.dataset.dockLeader as PanelId;
      const anchor = moving.includes(leader)
        ? Array.from(section.querySelectorAll<HTMLElement>('[data-dock-tab]'))
          .map((tab) => tab.dataset.dockTab as PanelId).find((id) => !moving.includes(id))
        : leader;
      return anchor ? [{ section, leader, anchor }] : [];
    });
    let index = sections.length;
    let edge: number | undefined;
    for (const [i, { section, leader }] of sections.entries()) {
      const r = section.getBoundingClientRect();
      const start = vertical ? r.top : r.left;
      const end = vertical ? r.bottom : r.right;
      const position = ((vertical ? y : x) - start) / (end - start);
      if (section === hovered) {
        const group = section.dataset.dockGroup;
        const header = hit?.closest('[data-dock-header], [role="tablist"]');
        const overHeader = header?.closest('[data-dock-leader]') === section && section.firstElementChild?.contains(header);
        const canMerge = layout.panels[leader].place === dockSide || (!dockableTool && !isToolDockPanel(leader));
        if (group && canMerge && (overHeader || (position >= 0.24 && position <= 0.76))) {
          return { kind: 'tab', group, leader, zone: r };
        }
        index = position < 0.5 ? i : i + 1;
        edge = position < 0.5 ? start : end;
        break;
      }
      if (position < 0.5) {
        index = i;
        edge = start;
        break;
      }
      edge = end;
    }
    let line: { x: number; y: number; w: number; h: number } | undefined;
    if (edge !== undefined) {
      line = vertical ? { x: zone.left + 4, y: edge - 1.5, w: zone.width - 8, h: 3 } : { x: edge - 1.5, y: zone.top + 4, w: 3, h: zone.height - 8 };
    }
    return { kind: 'dock', side: dockSide, col: dockCol, index, before: sections[index]?.anchor ?? null, zone, line };
  }

  // 3. A screen edge next to the canvas: opens a dock (or adds a new adjacent column if that side already has a dock)
  const center = rectOf('[data-dock-center]');
  if (center && containsPoint(center, x, y)) {
    const w = Math.min(layout.dockSize.left, 300);
    if (x < center.left + EDGE) {
      const leftCols = getSideDockColumns(layout, 'left');
      const leftVisible = layout.order.filter((id) => layout.panels[id].visible && layout.panels[id].place === 'left');
      const canAddLeftCol = leftCols.length > 0 && leftCols.length < MAX_DOCK_COLUMNS && leftVisible.some((id) => !moving.includes(id));
      if (canAddLeftCol) {
        const pw = Math.min(w, 84);
        return { kind: 'dock-col', side: 'left', insertCol: leftCols.length, zone: box(center.left, center.top, pw, center.height), line: { x: center.left, y: center.top + 4, w: 4, h: center.height - 8 } };
      }
      return { kind: 'dock', side: 'left', col: 0, index: 99, zone: box(center.left, center.top, w, center.height) };
    }
    if (x > center.right - EDGE) {
      const rightCols = getSideDockColumns(layout, 'right');
      const rightVisible = layout.order.filter((id) => layout.panels[id].visible && layout.panels[id].place === 'right');
      const canAddRightCol = rightCols.length > 0 && rightCols.length < MAX_DOCK_COLUMNS && rightVisible.some((id) => !moving.includes(id));
      if (canAddRightCol) {
        const pw = Math.min(w, 84);
        return { kind: 'dock-col', side: 'right', insertCol: 0, zone: box(center.right - pw, center.top, pw, center.height), line: { x: center.right - 4, y: center.top + 4, w: 4, h: center.height - 8 } };
      }
      return { kind: 'dock', side: 'right', col: 0, index: 99, zone: box(center.right - w, center.top, w, center.height) };
    }
    if (!dockableTool && y > center.bottom - EDGE) return { kind: 'dock', side: 'bottom', index: 99, zone: box(center.left, center.bottom - layout.dockSize.bottom, center.width, layout.dockSize.bottom) };
  }

  if (!floats || (source.kind === 'group' && (!source.fromDock || dockableTool)) || source.kind === 'pill-group') return null;
  if (source.kind === 'pill-item') {
    const size = getPillSizePx(getUiScale());
    const pos = clampPillPos({ x: Math.round(x - size / 2), y: Math.round(y - size / 2) }, size, size);
    return { kind: 'pill-detach', pos, zone: box(pos.x, pos.y, size, size) };
  }
  const f = layout.panels[moving[0]].float;
  return { kind: 'float', rect: { x: Math.round(x - 60), y: Math.round(y - 14), w: f.w, h: f.h } };
};

/** Panel definitions currently rendered, for the windows' titles and contents */
let currentPanelDefs: PanelDef[] = [];
const popoutNoticeListeners = new Set<(msg: string | null) => void>();
const notifyPopout = (msg: string | null) => popoutNoticeListeners.forEach((l) => l(msg));

/** Pulls a panel out into its own window (call inside the user's gesture) */
export const popOutPanel = (id: PanelId, at: { screenX: number; screenY: number } | null, opts: { quiet?: boolean } = {}) => {
  const def = currentPanelDefs.find((d) => d.id === id);
  const f = getDockLayout().panels[id].float;
  const ok = openPanelPopout(id, { title: def?.title ?? id, size: { w: f.w, h: f.h }, at });
  if (!opts.quiet) notifyPopout(ok ? null : 'blocked');
  return ok;
};

const applyDrop = (source: DragSource, target: DropTarget | null, at?: { screenX: number; screenY: number }) => {
  if (!target) return;
  if (target.kind === 'window') {
    popOutPanel(target.id, at ?? null);
    return;
  }
  if (source.kind === 'rail') {
    if (target.kind === 'rail') dockActions.setRailSide(target.side);
    return;
  }
  const ids = draggedPanels(source);
  if (target.kind === 'dock') {
    if (source.kind === 'group' && source.fromDock) dockActions.moveDockGroup(ids[0], target);
    else dockActions.dockAt(ids, target.side, target.index, target.before, target.col ?? 0);
  } else if (target.kind === 'dock-col') {
    const keepGroup = source.kind === 'group' || source.kind === 'pill-group';
    dockActions.dockInNewColumn(ids, target.side, target.insertCol, keepGroup);
  } else if (target.kind === 'pill-merge' || target.kind === 'tab') {
    dockActions.mergePanelsInto(ids, target.leader, { keepTargetMinimized: target.kind === 'pill-merge', activeId: ids[0] });
  } else if (target.kind === 'pill-detach' && source.kind === 'pill-item') {
    dockActions.detachToPill(source.id, target.pos, source.orientation);
  } else if (target.kind === 'float') {
    if (source.kind === 'group' && source.fromDock) dockActions.moveDockGroup(ids[0], target);
    else if (source.kind === 'panel') dockActions.floatAt(source.id, target.rect);
  }
};

export function dragDockableTool(id: ToolDockPanelId, label: string, e: PointerEvent, windowEl: HTMLElement | null, done: boolean, skipDock = false) {
  const source = { kind: 'panel', id } as const;
  const hit = skipDock || e.type === 'pointercancel' ? null : findTarget(e.clientX, e.clientY, source, true, windowEl);
  const target = hit?.kind === 'dock' || hit?.kind === 'tab' ? hit : null;
  setDrag(done ? null : { source, label, x: e.clientX, y: e.clientY, target });
  if (done) applyDrop(source, target);
  return target !== null;
}

/**
 * Pointer-down handler that turns into a panel / rail drag after a few pixels of movement, so a plain
 * click (open a tab, collapse) still works. `floats` = whether floating windows are allowed here.
 */
const beginPanelDrag = (e: React.PointerEvent, source: DragSource, label: string, floats: boolean, options?: {
  exclude?: HTMLElement;
  onMove?: (dx: number, dy: number) => void;
  onEnd?: (ev: PointerEvent, target: DropTarget | null) => void;
}) => {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement;
  const sx = e.clientX;
  const sy = e.clientY;
  const pointerId = e.pointerId;
  let started = false;
  let previousCursor = '';
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const dx = ev.clientX - sx;
    const dy = ev.clientY - sy;
    if (!started) {
      if (Math.hypot(dx, dy) < 6) return;
      started = true;
      try { el.setPointerCapture(pointerId); } catch { /* pointer gone */ }
      previousCursor = document.body.style.cursor;
      document.body.style.cursor = 'grabbing';
    }
    ev.preventDefault();
    options?.onMove?.(dx, dy);
    setDrag({ source, x: ev.clientX, y: ev.clientY, label, target: findTarget(ev.clientX, ev.clientY, source, floats, options?.exclude) });
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    if (drag?.source === source) {
      document.body.style.cursor = previousCursor;
      setDrag(null);
    }
  };
  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!started) return;
    const target = ev.type === 'pointercancel' ? null : findTarget(ev.clientX, ev.clientY, source, floats, options?.exclude);
    options?.onEnd?.(ev, target);
    applyDrop(source, target, { screenX: ev.screenX, screenY: ev.screenY });
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  return cleanup;
};

/** The drop preview: the lit-up dock / edge / window and a chip with the panel's name under the pointer */
const DockDragLayer: React.FC = () => {
  const { t } = useI18n();
  const d = useDrag();
  if (!d) return null;
  const target = d.target;
  const groupDrag = d.source.kind === 'group' || d.source.kind === 'pill-group';
  const pillPreview = target?.kind === 'pill-merge' || target?.kind === 'pill-detach';
  const floatPreview = target?.kind === 'float' || target?.kind === 'pill-detach';
  const zone = !target || target.kind === 'window' ? null : target.kind === 'float'
    ? box(target.rect.x, target.rect.y, target.rect.w, Math.min(target.rect.h, 240))
    : target.zone;
  const dockHints = groupDrag
    ? { left: t.dock.dropGroupDockLeft, right: t.dock.dropGroupDockRight, bottom: t.dock.dropGroupDockBottom }
    : { left: t.dock.dropDockLeft, right: t.dock.dropDockRight, bottom: t.dock.dropDockBottom };
  let hint: string;
  switch (target?.kind) {
    case 'dock': hint = dockHints[target.side]; break;
    case 'dock-col': hint = target.side === 'left' ? t.dock.dropNewColumnLeft : t.dock.dropNewColumnRight; break;
    case 'rail': hint = target.side === 'left' ? t.dock.dropRailLeft : t.dock.dropRailRight; break;
    case 'tab': hint = groupDrag ? t.dock.dropGroupMergeTab : t.dock.dropMergeTab; break;
    case 'pill-merge': hint = groupDrag ? t.dock.dropGroupMergePill : t.dock.dropMergePill; break;
    case 'pill-detach': hint = t.dock.dropDetachPill; break;
    case 'float': hint = t.dock.dropFloat; break;
    case 'window': hint = t.layoutPlus.dropPopOut; break;
    default: hint = t.dock.dropCancel;
  }
  return (
    <div className="pointer-events-none fixed inset-0 z-[95]" aria-hidden>
      {zone && (
        <div className={`atelier-drop-zone${floatPreview ? ' atelier-drop-zone--float' : ''}${pillPreview ? ' atelier-drop-zone--pill' : ''}`}
          style={{ left: zone.left, top: zone.top, width: zone.width, height: zone.height }} />
      )}
      {(target?.kind === 'dock' || target?.kind === 'dock-col') && target.line && (
        <div className="atelier-drop-line" style={{ left: target.line.x, top: target.line.y, width: target.line.w, height: target.line.h }} />
      )}
      {(!groupDrag || target) && (
        <div className={`atelier-drag-chip ${target ? '' : 'opacity-60'}`} data-drag-target={target?.kind}
          style={{ left: Math.max(4, Math.min(window.innerWidth - 220, d.x + 14)), top: Math.max(4, Math.min(window.innerHeight - 40, d.y + 12)) }}>
          {!groupDrag && d.source.kind !== 'rail' && <span>{d.label}</span>}
          <span className={groupDrag ? undefined : 'text-neutral-400'}>{hint}</span>
        </div>
      )}
    </div>
  );
};

/** The handle at the top of the tool rail: drag it to the other side of the screen */
export const RailGrip: React.FC = () => {
  const layout = useDockLayout();
  return (
    <button type="button" aria-label="拖曳工具列到另一側" title="拖曳到另一側"
      onPointerDown={(e) => beginPanelDrag(e, { kind: 'rail' }, '工具列', false)}
      onDoubleClick={() => dockActions.setRailSide(layout.railSide === 'left' ? 'right' : 'left')}
      style={{ touchAction: 'none' }}
      className="mx-auto flex h-3 w-10 shrink-0 cursor-grab items-center justify-center rounded text-neutral-600 hover:bg-neutral-800 hover:text-neutral-300 active:cursor-grabbing">
      <GripVertical className="h-3 w-3 rotate-90" />
    </button>
  );
};

const PanelMenu: React.FC<{ id: PanelId; place: PanelPlace; onClose?: () => void }> = ({ id, place, onClose }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const layout = useDockLayout();
  const floats = usePanelFloats();
  const myGroup = layout.panels[id].group;
  // Other floating windows this panel can join as a tab (one entry per window, named by its tabs)
  const isTool = isToolDockPanel(id);
  const dockless = useContext(DocklessContext);
  const windows = floats && !isTool ? Array.from(new Set(layout.order.filter((p) => !isToolDockPanel(p) && layout.panels[p].visible && layout.panels[p].place === 'float').map((p) => layout.panels[p].group)))
    .filter((g) => !(place === 'float' && g === myGroup))
    .map((g) => {
      const members = layout.order.filter((p) => layout.panels[p].place === 'float' && layout.panels[p].visible && layout.panels[p].group === g);
      return { leader: members[0], label: members.map((m) => getPanelDisplayTitle(m, t)).join('・') };
    }) : [];
  const groupSize = layout.order.filter((p) => layout.panels[p].place === 'float' && layout.panels[p].visible && layout.panels[p].group === myGroup).length;
  const canMinimize = floats && !isTool;
  const leftCols = getSideDockColumns(layout, 'left');
  const rightCols = getSideDockColumns(layout, 'right');
  const canNewLeftCol = !dockless && leftCols.length > 0 && leftCols.length < MAX_DOCK_COLUMNS;
  const canNewRightCol = !dockless && rightCols.length > 0 && rightCols.length < MAX_DOCK_COLUMNS;
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (ev: PointerEvent) => {
      if (!ref.current?.contains(ev.target as Node) && !menuRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const resize = () => setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  const item = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-neutral-200 hover:bg-neutral-800';
  const anchor = open ? ref.current?.getBoundingClientRect() : undefined;
  const ui = getUiScale();
  const menuWidth = Math.min(window.innerWidth - 8, 176 * ui);
  const menuHeight = Math.min(window.innerHeight - 8, (174 + windows.length * 30 + (canMinimize ? 30 : 0) + (canNewLeftCol ? 30 : 0) + (canNewRightCol ? 30 : 0) + (floats && canPopOutPanel(id) ? 30 : 0)) * ui);
  return (
    <div className="relative">
      <button ref={ref} type="button" aria-label={t.dock.panelPosition} title={t.dock.dockOrFloat} aria-expanded={open}
        onClick={() => setOpen((v) => !v)} className="atelier-icon-btn h-6 w-6">
        <MoreVertical className="h-3.5 w-3.5" />
      </button>
      {anchor && createPortal(
        <div ref={menuRef} role="menu" className="atelier-popover fixed z-[100] w-44 overflow-y-auto p-1"
          style={{
            width: menuWidth,
            left: Math.max(4, Math.min(window.innerWidth - menuWidth - 4, anchor.right - menuWidth)),
            top: Math.max(4, Math.min(anchor.bottom + 4, window.innerHeight - menuHeight - 4)),
            maxHeight: menuHeight,
          }}>
          {!dockless && PLACE_OPTIONS.filter((o) => (floats || o.place !== 'float') && (!isTool || o.place !== 'bottom')).map((o) => (
            <button key={o.place} type="button" role="menuitemradio" aria-checked={place === o.place}
              onClick={() => { dockActions.moveTo(id, o.place); setOpen(false); }}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs ${place === o.place ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-neutral-800'}`}>
              {o.icon}<span>{!isTool ? t.dock[o.label] : o.place === 'left' ? t.toolOptions.dockToolLeft : o.place === 'right' ? t.toolOptions.dockToolRight : t.toolOptions.floatTool}</span>
            </button>
          ))}
          {canNewRightCol && (
            <button type="button" role="menuitem" data-dock-new-col-right={id}
              onClick={() => { dockActions.dockInNewColumn([id], 'right', 0); setOpen(false); }} className={item}>
              <Columns2 className="h-3.5 w-3.5" /><span>{t.dock.newColumnRight}</span>
            </button>
          )}
          {canNewLeftCol && (
            <button type="button" role="menuitem" data-dock-new-col-left={id}
              onClick={() => { dockActions.dockInNewColumn([id], 'left', leftCols.length); setOpen(false); }} className={item}>
              <Columns2 className="h-3.5 w-3.5" /><span>{t.dock.newColumnLeft}</span>
            </button>
          )}
          {floats && canPopOutPanel(id) && (
            <button type="button" role="menuitem" data-panel-popout-open={id} onClick={() => { popOutPanel(id, null); setOpen(false); }} className={item}>
              <ExternalLink className="h-3.5 w-3.5" /><span>{t.layoutPlus.popOut}</span>
            </button>
          )}
          {canMinimize && (
            <button type="button" role="menuitem" data-panel-minimize-pill={id}
              onClick={() => { dockActions.minimizePanelToPill(id); setOpen(false); }} className={item}>
              <Minimize2 className="h-3.5 w-3.5" /><span>{t.dock.minimizeToPill}</span>
            </button>
          )}
          {windows.length > 0 && (
            <>
              <div className="my-1 h-px bg-neutral-700/70" />
              <div className="px-2 py-0.5 text-[10px] text-neutral-500">{t.dock.mergeAsTab}</div>
              {windows.map((w) => (
                <button key={w.leader} type="button" role="menuitem" onClick={() => { dockActions.mergeInto(id, w.leader); setOpen(false); }} className={item}>
                  <Square className="h-3.5 w-3.5" /><span className="truncate">{w.label}</span>
                </button>
              ))}
            </>
          )}
          {place === 'float' && groupSize > 1 && (
            <button type="button" role="menuitem" onClick={() => { dockActions.detach(id); setOpen(false); }} className={item}>
              <Square className="h-3.5 w-3.5" /><span>{t.dock.detachWindow}</span>
            </button>
          )}
          <div className="my-1 h-px bg-neutral-700/70" />
          <button type="button" role="menuitem" onClick={() => { if (onClose) onClose(); else dockActions.hide(id); setOpen(false); }} className={item}>
            <X className="h-3.5 w-3.5" /><span>{isTool ? t.common.close : place === 'float' && groupSize > 1 ? t.dock.hideTab : t.dock.hidePanel}</span>
          </button>
        </div>, document.body
      )}
    </div>
  );
};

const MinimizeToPillButton: React.FC<{ group: string; onClick: () => void }> = ({ group, onClick }) => {
  const { t } = useI18n();
  return (
    <button type="button" data-dock-minimize-pill={group} aria-label={t.dock.minimizeToPill} title={t.dock.minimizeToPill}
      onClick={onClick} className="atelier-icon-btn h-6 w-6">
      <Minimize2 className="h-3.5 w-3.5" />
    </button>
  );
};

const PanelHeader: React.FC<{
  def: PanelDef;
  place: PanelPlace;
  collapsed: boolean;
  group?: string;
  onMinimizeToPill?: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
}> = ({ def, place, collapsed, group, onMinimizeToPill, onPointerDown }) => {
  const { t } = useI18n();
  return (
    <div
      onPointerDown={onPointerDown}
      onDoubleClick={() => dockActions.setCollapsed(def.id, !collapsed)}
      style={{ touchAction: 'none' }}
      title={place === 'float' ? t.dock.dragFloatHeaderHint : t.dock.dragPanelHint}
      className="flex h-8 shrink-0 cursor-grab items-center gap-1 border-b border-neutral-700/70 bg-neutral-800/60 pl-1 pr-1 text-xs active:cursor-grabbing"
      data-float-header={place === 'float' ? '' : undefined}
      data-dock-header={place !== 'float' ? '' : undefined}
    >
      <button type="button" aria-expanded={!collapsed} aria-label={(collapsed ? t.dock.expandPanel : t.dock.collapsePanel).replace('{title}', def.title)}
        onClick={() => dockActions.setCollapsed(def.id, !collapsed)} onPointerDown={(e) => e.stopPropagation()}
        className="atelier-icon-btn h-6 w-6">
        {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>
      <span className="text-indigo-400 [&>svg]:h-3.5 [&>svg]:w-3.5">{def.icon}</span>
      <span className="truncate font-semibold text-neutral-100">{def.title}</span>
      {def.badge}
      <div className="ml-auto flex items-center" onPointerDown={(e) => e.stopPropagation()}>
        {place === 'float' && group && <MinimizeToPillButton group={group} onClick={() => onMinimizeToPill?.()} />}
        <PanelMenu id={def.id} place={place} onClose={def.onClose} />
        <button type="button" aria-label={`${t.dock.hidePanel} · ${def.title}`} title={t.dock.hidePanelHint}
          onClick={() => def.onClose ? def.onClose() : dockActions.hide(def.id)} className="atelier-icon-btn h-6 w-6">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

/** Where a panel shows: floating panels dock on the right where floating is off, except lightweight transient panels (members, oplog) */
const placeOf = (layout: ReturnType<typeof useDockLayout>, id: PanelId, floats: boolean): PanelPlace =>
  layout.panels[id].place === 'float' && !floats && id !== 'members' && id !== 'oplog' ? 'right' : layout.panels[id].place;

const visiblePanels = (panels: PanelDef[], place: PanelPlace, layout: ReturnType<typeof useDockLayout>, floats = true) =>
  layout.order
    .map((id) => panels.find((p) => p.id === id))
    .filter((p): p is PanelDef => Boolean(p && (isToolDockPanel(p.id) || layout.panels[p.id].visible) && !isPanelPoppedOut(p.id) && placeOf(layout, p.id, floats) === place));

/** Splitter between two expanded panels: drags their flex weights. */
const Splitter: React.FC<{ a: PanelId; b: PanelId; vertical: boolean; containerRef: React.RefObject<HTMLDivElement | null> }> = ({ a, b, vertical, containerRef }) => {
  const layout = useDockLayout();
  return (
    <div
      role="separator"
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      style={{ touchAction: 'none' }}
      className={`group relative shrink-0 ${vertical ? 'h-1.5 cursor-row-resize' : 'w-1.5 cursor-col-resize'}`}
      onPointerDown={(e) => {
        const container = containerRef.current;
        const elA = container?.querySelector<HTMLElement>(`[data-panel="${a}"]`);
        const elB = container?.querySelector<HTMLElement>(`[data-panel="${b}"]`);
        if (!elA || !elB) return;
        const sizeA = vertical ? elA.offsetHeight : elA.offsetWidth;
        const sizeB = vertical ? elB.offsetHeight : elB.offsetWidth;
        const total = layout.panels[a].weight + layout.panels[b].weight;
        startDrag(e, (dx, dy) => {
          const delta = vertical ? dy : dx;
          const nextA = Math.max(70, Math.min(sizeA + sizeB - 70, sizeA + delta));
          const wa = (total * nextA) / (sizeA + sizeB);
          dockActions.setWeights({ [a]: wa, [b]: total - wa });
        });
      }}
    >
      <div className={`absolute bg-indigo-500/0 transition group-hover:bg-indigo-500/60 ${vertical ? 'inset-x-0 top-0.5 h-0.5' : 'inset-y-0 left-0.5 w-0.5'}`} />
    </div>
  );
};

const groupDockPanels = (panels: PanelDef[], layout: ReturnType<typeof useDockLayout>) => {
  const groups = new Map<string, PanelDef[]>();
  for (const def of panels) {
    const group = layout.panels[def.id].group;
    const tabs = groups.get(group);
    if (tabs) tabs.push(def);
    else groups.set(group, [def]);
  }
  return Array.from(groups);
};

const DockedPanels: React.FC<{ stacks: ReturnType<typeof groupDockPanels>; vertical: boolean; place: DockSide }> = ({ stacks, vertical, place }) => {
  const { t } = useI18n();
  const layout = useDockLayout();
  const floats = usePanelFloats();
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={`flex min-h-0 min-w-0 flex-1 ${vertical ? 'flex-col' : 'flex-row'}`}>
      {stacks.map(([group, tabs], i) => {
        const def = tabs[0];
        const p = layout.panels[def.id];
        const active = tabs.find((tab) => tab.id === layout.activeTab[group]) ?? def;
        const prev = stacks[i - 1]?.[1][0];
        const showSplitter = prev && !layout.panels[prev.id].collapsed && !p.collapsed;
        return (
          <React.Fragment key={group}>
            {showSplitter && <Splitter a={prev.id} b={def.id} vertical={vertical} containerRef={ref} />}
            {!showSplitter && i > 0 && <div className={vertical ? 'h-px shrink-0 bg-neutral-700/70' : 'w-px shrink-0 bg-neutral-700/70'} />}
            <section
              data-panel={def.id}
              data-dock-group={group}
              data-dock-leader={def.id}
              aria-label={active.title}
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={p.collapsed ? { flex: '0 0 auto' } : { flex: `${p.weight} 1 0px`, minHeight: vertical ? 70 : undefined, minWidth: vertical ? undefined : 160 }}
            >
              {tabs.length === 1 ? <PanelHeader def={def} place={place} collapsed={p.collapsed}
                onPointerDown={(e) => beginPanelDrag(e, { kind: 'panel', id: def.id }, def.title, floats)} /> : (
                <div data-dock-header="" title={t.dock.dragPanelHint} style={{ touchAction: 'none' }}
                  onPointerDown={(e) => beginPanelDrag(e, { kind: 'group', group, ids: tabs.map((tab) => tab.id), fromDock: true }, active.title, floats)}
                  onDoubleClick={() => dockActions.setCollapsed(def.id, !p.collapsed)}
                  className="flex h-8 shrink-0 cursor-grab items-center border-b border-neutral-700/70 bg-neutral-800/60 px-1 active:cursor-grabbing">
                  <span data-dock-drag-handle="" className="grid h-7 w-7 shrink-0 place-items-center text-neutral-400">
                    <GripHorizontal aria-hidden className="h-4 w-4" />
                  </span>
                  <div className="flex min-w-0 flex-1 items-stretch self-stretch overflow-x-auto no-scrollbar" role="tablist" aria-label={t.dock.windowTabsAria}>
                    {tabs.map((tab) => (
                      <button key={tab.id} type="button" role="tab" aria-selected={tab.id === active.id && !p.collapsed}
                        data-dock-tab={tab.id} title={t.dock.dragTabDetachHint} style={{ touchAction: 'none' }}
                        className={`flex shrink-0 cursor-grab items-center gap-1 px-1.5 text-xs [&>svg]:h-3.5 [&>svg]:w-3.5 ${tab.id === active.id && !p.collapsed ? 'border-b border-indigo-400 bg-indigo-600/20 text-neutral-100' : 'text-neutral-300 hover:bg-neutral-700'}`}
                        onClick={() => dockActions.activate(tab.id)}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          beginPanelDrag(e, { kind: 'panel', id: tab.id }, tab.title, floats);
                        }}>
                        {tab.icon}{tab.title}
                      </button>
                    ))}
                  </div>
                  <div className="flex shrink-0 items-center" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-expanded={!p.collapsed} aria-label={(p.collapsed ? t.dock.expandPanel : t.dock.collapsePanel).replace('{title}', active.title)}
                      onClick={() => dockActions.setCollapsed(def.id, !p.collapsed)} className="atelier-icon-btn h-6 w-6">
                      {p.collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                    <PanelMenu id={active.id} place={place} onClose={active.onClose} />
                  </div>
                </div>
              )}
              {!p.collapsed && <div role={tabs.length > 1 ? 'tabpanel' : undefined} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{active.render()}</div>}
            </section>
          </React.Fragment>
        );
      })}
    </div>
  );
};

/** One side dock column: either expanded with stacked panels, or collapsed to a slim vertical icon strip with click-to-switch flyout drawers. */
const SingleDockColumn: React.FC<{
  side: 'left' | 'right';
  col: number;
  colCount: number;
  list: PanelDef[];
}> = ({ side, col, colCount, list }) => {
  const { t } = useI18n();
  const layout = useDockLayout();
  const drawers = useDockDrawers();
  const floats = usePanelFloats();
  const ui = useUiScale();
  const suppressStripClickRef = useRef(false);

  const colKey = dockColKey(side, col);
  const colState = getDockColumnState(layout, side, col);
  const isIconStrip = Boolean(colState.iconStrip);
  const width = getDockColumnWidth(layout, side, col);
  const stacks = groupDockPanels(list, layout);
  const cap = Math.min(48, Math.round((colCount > 1 ? 26 : 34) * Math.max(1, ui)));

  const activeDrawerId = isIconStrip ? (drawers[colKey] ?? null) : null;
  const activeDrawerDef = activeDrawerId ? (list.find((d) => d.id === activeDrawerId) ?? null) : null;
  const activeDrawerStack = activeDrawerDef
    ? (stacks.find(([, tabs]) => tabs.some((tab) => tab.id === activeDrawerDef.id))?.[1] ?? [activeDrawerDef])
    : [];

  if (isIconStrip) {
    const stripW = Math.round(36 * ui);
    return (
      <aside
        aria-label={side === 'right' ? `${t.dock.dockRight} ${col + 1}` : `${t.dock.dockLeft} ${col + 1}`}
        data-dock-side={side}
        data-dock-col={col}
        data-dock-icon-strip={colKey}
        style={{ width: stripW, minWidth: stripW }}
        className={`atelier-chrome relative flex min-h-0 shrink-0 flex-col items-center ${side === 'right' ? 'border-l' : 'border-r'}`}
      >
        <button
          type="button"
          data-dock-expand-strip={colKey}
          title={t.dock.expandIconStrip}
          aria-label={t.dock.expandIconStrip}
          onClick={() => dockActions.setDockColumnIconStrip(side, col, false)}
          className="flex h-6 w-full shrink-0 items-center justify-center border-b border-neutral-800/80 text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-100"
        >
          {side === 'right' ? <ChevronsLeft className="h-3.5 w-3.5" /> : <ChevronsRight className="h-3.5 w-3.5" />}
        </button>

        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto py-1 no-scrollbar">
          {stacks.map(([group, tabs], sIdx) => (
            <React.Fragment key={group}>
              {sIdx > 0 && <div className="my-1 h-px w-5 shrink-0 bg-neutral-700/70" />}
              {tabs.map((def) => {
                const isActive = activeDrawerDef?.id === def.id;
                return (
                  <button
                    key={def.id}
                    type="button"
                    data-dock-strip-item={def.id}
                    aria-pressed={isActive}
                    aria-label={def.title}
                    title={def.title}
                    style={{ touchAction: 'none' }}
                    onPointerDown={(ev) => {
                      if (ev.button !== 0) return;
                      suppressStripClickRef.current = false;
                      beginPanelDrag(ev, { kind: 'panel', id: def.id }, def.title, floats, {
                        onMove: () => { suppressStripClickRef.current = true; },
                      });
                    }}
                    onClick={() => {
                      if (suppressStripClickRef.current) {
                        suppressStripClickRef.current = false;
                        return;
                      }
                      dockActions.toggleDockDrawer(side, col, def.id);
                    }}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${
                      isActive
                        ? 'bg-indigo-600/30 text-indigo-300 ring-1 ring-indigo-500/60'
                        : 'text-neutral-300 hover:bg-neutral-800 hover:text-neutral-100'
                    }`}
                  >
                    {renderPanelIcon(def.id, 'h-4 w-4')}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </div>

        {activeDrawerDef && (
          <section
            data-dock-drawer={colKey}
            data-panel={activeDrawerDef.id}
            aria-label={activeDrawerDef.title}
            onKeyDown={(e) => { if (e.key === 'Escape') dockActions.closeDockDrawer(side, col); }}
            style={{ width: `min(${width}px, 42vw)`, minWidth: Math.round(220 * ui) }}
            className={`atelier-chrome absolute top-0 bottom-0 z-30 flex min-h-0 flex-col shadow-2xl ${
              side === 'right' ? 'right-full border-l border-r border-neutral-700/80' : 'left-full border-l border-r border-neutral-700/80'
            }`}
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="調整抽屜寬度"
              style={{ touchAction: 'none' }}
              className={`group absolute inset-y-0 z-10 w-2 cursor-col-resize ${side === 'right' ? '-left-1' : '-right-1'}`}
              onPointerDown={(e) => {
                const start = width;
                startDrag(e, (dx) => dockActions.setDockColumnSize(side, col, Math.max(220 * ui, Math.min(560 * ui, start + (side === 'right' ? -dx : dx)))));
              }}
            >
              <div className="mx-auto h-full w-0.5 bg-indigo-500/0 transition group-hover:bg-indigo-500/60" />
            </div>

            <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-neutral-700/70 bg-neutral-800/70 px-1.5">
              {activeDrawerStack.length > 1 ? (
                <div className="flex min-w-0 flex-1 items-stretch self-stretch overflow-x-auto no-scrollbar" role="tablist" aria-label={t.dock.windowTabsAria}>
                  {activeDrawerStack.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={tab.id === activeDrawerDef.id}
                      onClick={() => dockActions.toggleDockDrawer(side, col, tab.id)}
                      className={`flex shrink-0 items-center gap-1 px-1.5 text-xs [&>svg]:h-3.5 [&>svg]:w-3.5 ${
                        tab.id === activeDrawerDef.id ? 'border-b border-indigo-400 bg-indigo-600/20 text-neutral-100' : 'text-neutral-300 hover:bg-neutral-700'
                      }`}
                    >
                      {tab.icon}{tab.title}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-xs font-medium text-neutral-100 [&>svg]:h-3.5 [&>svg]:w-3.5">
                  {activeDrawerDef.icon}
                  <span className="truncate">{activeDrawerDef.title}</span>
                </div>
              )}
              <div className="flex shrink-0 items-center">
                <button
                  type="button"
                  title={t.dock.expandIconStrip}
                  aria-label={t.dock.expandIconStrip}
                  onClick={() => dockActions.setDockColumnIconStrip(side, col, false)}
                  className="atelier-icon-btn h-6 w-6"
                >
                  {side === 'right' ? <ChevronsLeft className="h-3.5 w-3.5" /> : <ChevronsRight className="h-3.5 w-3.5" />}
                </button>
                <PanelMenu id={activeDrawerDef.id} place={side} onClose={activeDrawerDef.onClose} />
                <button
                  type="button"
                  title={t.dock.collapseDrawer}
                  aria-label={t.dock.collapseDrawer}
                  onClick={() => dockActions.closeDockDrawer(side, col)}
                  className="atelier-icon-btn h-6 w-6"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{activeDrawerDef.render()}</div>
          </section>
        )}
      </aside>
    );
  }

  return (
    <aside
      aria-label={side === 'right' ? '右側面板' : '左側面板'}
      data-dock-side={side}
      data-dock-col={col}
      style={{ width: `min(${width}px, ${cap}vw)`, minWidth: Math.round(220 * ui) }}
      className={`atelier-chrome relative flex min-h-0 shrink-0 flex-col ${side === 'right' ? 'border-l' : 'border-r'}`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="調整面板寬度"
        style={{ touchAction: 'none' }}
        className={`group absolute inset-y-0 z-10 w-2 cursor-col-resize ${side === 'right' ? '-left-1' : '-right-1'}`}
        onPointerDown={(e) => {
          const start = width;
          startDrag(e, (dx) => dockActions.setDockColumnSize(side, col, Math.max(220 * ui, Math.min(560 * ui, start + (side === 'right' ? -dx : dx)))));
        }}
      >
        <div className="mx-auto h-full w-0.5 bg-indigo-500/0 transition group-hover:bg-indigo-500/60" />
      </div>

      <div className={`flex h-5 shrink-0 items-center border-b border-neutral-800/80 bg-neutral-900/60 px-1 ${side === 'right' ? 'justify-start' : 'justify-end'}`}>
        <button
          type="button"
          data-dock-collapse-strip={colKey}
          title={t.dock.collapseToIconStrip}
          aria-label={t.dock.collapseToIconStrip}
          onClick={() => dockActions.setDockColumnIconStrip(side, col, true)}
          className="flex h-4 items-center gap-0.5 rounded px-1 text-[10px] text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-100"
        >
          {side === 'right' ? <ChevronsRight className="h-3 w-3" /> : <ChevronsLeft className="h-3 w-3" />}
        </button>
      </div>

      <DockedPanels stacks={stacks} vertical place={side} />
    </aside>
  );
};

/** Left / right dock area: renders 1 to 3 adjacent side-by-side columns, each independently resizable and collapsible to an icon strip. */
export const DockColumn: React.FC<{ side: 'left' | 'right'; panels: PanelDef[] }> = ({ side, panels }) => {
  const layout = useDockLayout();
  usePanelPopouts();
  const floats = usePanelFloats();
  const list = visiblePanels(panels, side, layout, floats);
  if (list.length === 0) return null;

  const byCol = new Map<number, PanelDef[]>();
  for (const def of list) {
    const c = panelColOf(layout.panels[def.id]);
    const bucket = byCol.get(c);
    if (bucket) bucket.push(def);
    else byCol.set(c, [def]);
  }
  const cols = Array.from(byCol.entries()).sort((a, b) => a[0] - b[0]);

  if (cols.length === 1) {
    return <SingleDockColumn side={side} col={cols[0][0]} colCount={1} list={cols[0][1]} />;
  }
  return (
    <div className="flex min-h-0 shrink-0 flex-row" data-dock-multi-col={side}>
      {cols.map(([col, colList]) => (
        <SingleDockColumn key={col} side={side} col={col} colCount={cols.length} list={colList} />
      ))}
    </div>
  );
};

/** Bottom dock row with a draggable top edge. */
export const DockRow: React.FC<{ panels: PanelDef[] }> = ({ panels }) => {
  const layout = useDockLayout();
  usePanelPopouts();
  const floats = usePanelFloats();
  const ui = useUiScale();
  const list = visiblePanels(panels, 'bottom', layout, floats);
  if (list.length === 0) return null;
  const stacks = groupDockPanels(list, layout);
  const allCollapsed = stacks.every(([, [leader]]) => layout.panels[leader.id].collapsed);
  const height = layout.dockSize.bottom;
  return (
    <div aria-label="下方面板" data-dock-side="bottom" style={allCollapsed ? undefined : { height }}
      className="atelier-chrome relative flex shrink-0 border-t">
      {!allCollapsed && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="調整下方面板高度"
          style={{ touchAction: 'none' }}
          className="group absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
          onPointerDown={(e) => {
            const start = height;
            startDrag(e, (_dx, dy) => dockActions.setDockSize('bottom', Math.max(120 * ui, Math.min(480 * ui, start - dy))));
          }}
        >
          <div className="my-auto mt-0.5 h-0.5 w-full bg-indigo-500/0 transition group-hover:bg-indigo-500/60" />
        </div>
      )}
      <DockedPanels stacks={stacks} vertical={false} place="bottom" />
    </div>
  );
};

/** Smallest floating window, at 100 % 介面縮放 */
const MIN_W_BASE = 220;
const MIN_H_BASE = 120;

/** x < 0 means "never placed": open just left of the right dock instead of on top of it. */
const clampRect = (r: FloatRect, rightInset = 0): FloatRect => {
  const ui = getUiScale();
  const MIN_W = MIN_W_BASE * ui;
  const MIN_H = MIN_H_BASE * ui;
  const topBar = Math.round(48 * ui);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(MIN_W, Math.min(r.w, vw - 16));
  const h = Math.max(MIN_H, Math.min(r.h, vh - 56));
  const x = r.x < 0 ? Math.max(8, vw - w - 16 - rightInset) : Math.max(8 - w + 80, Math.min(vw - 80, r.x));
  const y = Math.max(topBar, Math.min(vh - 40, r.y));
  return { x, y, w, h };
};

export type Edge = 'l' | 'r' | 't' | 'b' | 'lt' | 'rt' | 'lb' | 'rb';
export const EDGE_HANDLES: Array<{ edge: Edge; className: string; cursor: string }> = [
  { edge: 'l', className: 'inset-y-3 -left-1 w-2', cursor: 'ew-resize' },
  { edge: 'r', className: 'inset-y-3 -right-1 w-2', cursor: 'ew-resize' },
  { edge: 't', className: 'inset-x-3 -top-1 h-2', cursor: 'ns-resize' },
  { edge: 'b', className: 'inset-x-3 -bottom-1 h-2', cursor: 'ns-resize' },
  { edge: 'lt', className: '-left-1 -top-1 h-3.5 w-3.5', cursor: 'nwse-resize' },
  { edge: 'rb', className: '-bottom-1 -right-1 h-3.5 w-3.5', cursor: 'nwse-resize' },
  { edge: 'rt', className: '-right-1 -top-1 h-3.5 w-3.5', cursor: 'nesw-resize' },
  { edge: 'lb', className: '-bottom-1 -left-1 h-3.5 w-3.5', cursor: 'nesw-resize' },
];

/** New rect after dragging one edge / corner by (dx, dy); the opposite edge stays put */
export const resizeRect = (start: FloatRect, edge: Edge, dx: number, dy: number): FloatRect => {
  const ui = getUiScale();
  const MIN_W = MIN_W_BASE * ui;
  const MIN_H = MIN_H_BASE * ui;
  const topBar = Math.round(48 * ui);
  let { x, y, w, h } = start;
  if (edge.includes('r')) w = Math.max(MIN_W, start.w + dx);
  if (edge.includes('b')) h = Math.max(MIN_H, start.h + dy);
  if (edge.includes('l')) {
    w = Math.max(MIN_W, start.w - dx);
    x = start.x + start.w - w;
  }
  if (edge.includes('t')) {
    h = Math.max(MIN_H, start.h - dy);
    y = start.y + start.h - h;
    if (y < topBar) { h -= topBar - y; y = topBar; }
  }
  return { x, y, w, h };
};

interface FloatingGroupProps {
  group: string;
  defs: PanelDef[];
  zIndex: number;
  onFocus: () => void;
}

const FloatingPillGroup: React.FC<FloatingGroupProps & { groupState: FloatGroupState }> = ({ group, defs, zIndex, onFocus, groupState }) => {
  const { t } = useI18n();
  const layout = useDockLayout();
  const floats = usePanelFloats();
  const ui = useUiScale();
  const pillRef = useRef<HTMLElement>(null);
  const suppressClickRef = useRef(false);
  const cancelDragRef = useRef<(() => void) | undefined>(undefined);
  const [dragPos, setDragPos] = useState<FloatPillPos | null>(null);
  const { orientation, pillPos } = groupState;
  const vertical = orientation === 'vertical';
  const single = defs.length === 1;
  const leader = defs[0];
  const active = defs.find((def) => def.id === layout.activeTab[group]) ?? leader;
  const rightDockWidth = getSideDockTotalWidth(layout, 'right', ui);
  const { x, y } = pillPos ?? clampRect(layout.panels[leader.id].float, rightDockWidth);
  const pos = dragPos ?? { x, y };
  const pillSize = getPillSizePx(ui);

  useLayoutEffect(() => {
    const keepInViewport = () => {
      const el = pillRef.current;
      if (!el) return;
      const { width, height } = el.getBoundingClientRect();
      const w = Math.ceil(width);
      const h = Math.ceil(height);
      const next = clampPillPos({ x: Math.round(x), y: Math.round(y) }, w, h);
      if (!pillPos || next.x !== pillPos.x || next.y !== pillPos.y) dockActions.setFloatGroupPillPos(group, next);
      setDragPos((current) => current && clampPillPos(current, w, h));
    };
    keepInViewport();
    window.addEventListener('resize', keepInViewport);
    return () => window.removeEventListener('resize', keepInViewport);
  }, [defs.length, group, orientation, pillPos, ui, x, y]);

  useLayoutEffect(() => () => cancelDragRef.current?.(), []);

  const dragPill = (ev: React.PointerEvent, item?: PanelDef) => {
    const el = pillRef.current;
    if (ev.button !== 0 || !el) return;
    cancelDragRef.current?.();
    suppressClickRef.current = false;
    if (item) {
      cancelDragRef.current = beginPanelDrag(ev, { kind: 'pill-item', id: item.id, fromGroup: group, orientation }, item.title, floats, {
        onMove: () => { suppressClickRef.current = true; },
      });
      return;
    }
    const start = el.getBoundingClientRect();
    const startX = ev.clientX;
    const startY = ev.clientY;
    const positionAt = (dx: number, dy: number) => clampPillPos(
      { x: Math.round(start.left + dx), y: Math.round(start.top + dy) }, Math.ceil(start.width), Math.ceil(start.height),
    );
    cancelDragRef.current = beginPanelDrag(ev, { kind: 'pill-group', group, ids: defs.map((def) => def.id) }, '', floats, {
      exclude: el,
      onMove: (dx, dy) => {
        suppressClickRef.current = true;
        setDragPos(positionAt(dx, dy));
      },
      onEnd: (end, target) => {
        if (!target && end.type !== 'pointercancel') {
          dockActions.setFloatGroupPillPos(group, positionAt(end.clientX - startX, end.clientY - startY));
        }
        setDragPos(null);
      },
    });
  };

  const orientationLabel = vertical ? t.dock.switchToHorizontal : t.dock.switchToVertical;
  const controlSize = vertical ? 'h-6 w-8' : 'h-8 w-6';
  const controlClass = `atelier-pill-btn ${controlSize}`;
  return (
    <section ref={pillRef}
      data-float-group={group} data-float-pill={group} data-pill-orientation={orientation} data-pill-count={defs.length}
      role="region" aria-label={t.dock.pillGroupAria.replace('{titles}', defs.map((def) => def.title).join('、'))}
      onPointerDown={onFocus}
      style={{ left: pos.x, top: pos.y, zIndex, ...(single
        ? { width: pillSize, height: pillSize }
        : { width: 'max-content', maxWidth: 'calc(100vw - 16px)', maxHeight: `calc(100${VH_UNIT} - 56px)` }) }}
      className={`atelier-popover atelier-float-pill fixed flex select-none items-center rounded-full ${vertical ? 'flex-col' : 'flex-row'} ${single ? '' : 'gap-1 overflow-auto p-1 no-scrollbar'}`}>
      {!single && (
        <button type="button" data-pill-grip={group} aria-label={t.dock.dragPillHint} title={t.dock.dragPillHint}
          onPointerDown={(ev) => dragPill(ev)} className={`${controlClass} cursor-grab touch-none active:cursor-grabbing`}>
          {vertical ? <GripHorizontal className="h-4 w-4" /> : <GripVertical className="h-4 w-4" />}
        </button>
      )}
      {defs.map((def) => (
        <button key={def.id} type="button" data-pill-panel={def.id} data-pill-active={single ? undefined : def.id === active.id}
          aria-label={t.dock.expandFromPill.replace('{title}', def.title)}
          title={single ? `${def.title} — ${t.dock.dragPillHint}` : t.dock.dragPillIconHint.replace('{title}', def.title)}
          onPointerDown={(ev) => dragPill(ev, single ? undefined : def)}
          onClick={(ev) => {
            if (ev.detail > 0 && suppressClickRef.current) return;
            onFocus();
            dockActions.expandFloatGroup(group, def.id);
          }}
          className={`atelier-pill-btn touch-none ${single ? 'h-full w-full cursor-grab active:cursor-grabbing' : 'h-8 w-8'}`}>
          {renderPanelIcon(def.id, 'h-4 w-4')}
        </button>
      ))}
      {!single && (
        <button type="button" data-pill-toggle-orientation={group} aria-label={orientationLabel} title={orientationLabel}
          onClick={() => dockActions.toggleFloatGroupOrientation(group)} className={controlClass}>
          {vertical ? <ArrowLeftRight className="h-4 w-4" /> : <ArrowUpDown className="h-4 w-4" />}
        </button>
      )}
    </section>
  );
};

/**
 * One floating window. Several floating panels can share it as tabs (CSP-style). Drag the title bar to
 * move it (onto another window = merge, onto a dock or screen edge = dock it), drag a tab out to take
 * it apart, and resize from any edge or corner.
 */
const FloatingGroup: React.FC<FloatingGroupProps> = ({ group, defs, zIndex, onFocus }) => {
  const { t } = useI18n();
  const layout = useDockLayout();
  const floats = usePanelFloats();
  const leader = defs[0];
  const p = layout.panels[leader.id];
  const active = defs.find((d) => d.id === layout.activeTab[group]) ?? leader;
  const ui = useUiScale();
  const rightDockWidth = getSideDockTotalWidth(layout, 'right', ui);
  const [rect, setRect] = useState(() => clampRect(p.float, rightDockWidth));
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const sectionRef = useRef<HTMLElement>(null);
  const dockless = useContext(DocklessContext);

  // A panel dropped as a new window brings its own rect
  useEffect(() => {
    setRect(clampRect(p.float, rightDockWidth));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.float.x, p.float.y, p.float.w, p.float.h]);

  useEffect(() => {
    const onResize = () => setRect((r) => clampRect(r));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const save = () => dockActions.setFloat(leader.id, rectRef.current);
  const minimize = () => dockActions.minimizeFloatGroup(group);

  const dragWindow = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const start = rectRef.current;
    const source: DragSource = { kind: 'group', group, ids: defs.map((d) => d.id) };
    const el = sectionRef.current;
    startDrag(e, (dx, dy, ev) => {
      setRect(clampRect({ ...start, x: start.x + dx, y: start.y + dy }));
      setDrag({ source, x: ev.clientX, y: ev.clientY, label: defs.length === 1 ? leader.title : '', target: findTarget(ev.clientX, ev.clientY, source, floats, el) });
    }, (ev) => {
      const target = drag && ev.type !== 'pointercancel' ? findTarget(ev.clientX, ev.clientY, source, floats, el) : null;
      setDrag(null);
      if (target) applyDrop(source, target, { screenX: ev.screenX, screenY: ev.screenY });
      else if (dockless && ev.type !== 'pointercancel' && isAtSideEdge(ev.clientX, window.innerWidth)) {
        setRect(clampRect(start));
        dockActions.minimizeFloatGroup(group, { x: ev.clientX < window.innerWidth / 2 ? 8 : window.innerWidth - 64, y: Math.max(56, ev.clientY - 20) });
      } else save();
    });
  };

  const resizeFrom = (edge: Edge) => (e: React.PointerEvent) => {
    const start = rectRef.current;
    startDrag(e, (dx, dy) => setRect(clampRect(resizeRect(start, edge, dx, dy))), save);
  };

  return (
    <section
      ref={sectionRef}
      data-float-group={group}
      aria-label={defs.map((d) => d.title).join('、')}
      onPointerDown={onFocus}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: p.collapsed ? undefined : rect.h, zIndex }}
      className="atelier-popover atelier-window fixed flex flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
        {defs.length === 1 ? (
          <PanelHeader def={leader} place="float" collapsed={p.collapsed} group={group} onMinimizeToPill={minimize} onPointerDown={dragWindow} />
        ) : (
          <div onPointerDown={dragWindow} onDoubleClick={() => dockActions.setCollapsed(leader.id, !p.collapsed)} style={{ touchAction: 'none' }}
            data-float-header=""
            title={t.dock.dragFloatHeaderHint}
            className="flex h-8 shrink-0 cursor-grab items-end gap-0.5 border-b border-neutral-700/70 bg-neutral-800/60 px-1 text-xs active:cursor-grabbing">
            <span data-float-drag-handle="" title={t.dock.dragFloatHeaderHint} className="grid h-7 w-7 shrink-0 place-items-center text-neutral-400">
              <GripHorizontal aria-hidden className="h-4 w-4" />
            </span>
            <div role="tablist" aria-label={t.dock.windowTabsAria} className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto no-scrollbar">
              {defs.map((d) => (
                <button key={d.id} type="button" role="tab" aria-selected={d.id === active.id}
                  onClick={() => dockActions.setActiveTab(group, d.id)}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    beginPanelDrag(e, { kind: 'panel', id: d.id }, d.title, floats);
                  }}
                  style={{ touchAction: 'none' }}
                  title={t.dock.dragTabDetachHint}
                  className={`flex h-7 shrink-0 items-center gap-1 rounded-t-md px-2 ${d.id === active.id ? 'bg-neutral-900 text-white' : 'text-neutral-400 hover:text-neutral-100'}`}>
                  <span className="text-indigo-400 [&>svg]:h-3.5 [&>svg]:w-3.5">{d.icon}</span>
                  <span className="truncate">{d.title}</span>
                  {d.badge}
                </button>
              ))}
            </div>
            <div className="mb-0.5 flex items-center" onPointerDown={(e) => e.stopPropagation()}>
              <MinimizeToPillButton group={group} onClick={minimize} />
              <PanelMenu id={active.id} place="float" />
              <button type="button" aria-label={`${t.dock.hideTab} · ${active.title}`} title={t.dock.hideTab}
                onClick={() => dockActions.hide(active.id)} className="atelier-icon-btn h-6 w-6">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
        {!p.collapsed && (
          <div role={defs.length > 1 ? 'tabpanel' : undefined} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{active.render()}</div>
        )}
      </div>
      {!p.collapsed && EDGE_HANDLES.map((h) => (
        <div key={h.edge} data-float-resize={h.edge} onPointerDown={resizeFrom(h.edge)} aria-hidden
          style={{ touchAction: 'none', cursor: h.cursor }} className={`absolute z-10 ${h.className}`} />
      ))}
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------
 * 獨立視窗: panels pulled out of the app live in their own OS windows (see panelPopout.ts). The window
 * shows a grip bar: drag it back over the app to dock the panel where it lands (the drop preview lights up
 * in the app), or press the dock-back button. On the desktop, dropping the OS window itself onto a dock
 * also puts the panel back.
 * ---------------------------------------------------------------------------------------------- */

/** Puts a popped-out panel back: onto the dock / window under the point, else where it was */
const returnPopoutAt = (id: PanelId, x: number, y: number, floats: boolean, requireDock: boolean) => {
  if (isOutsideViewport(x, y, window.innerWidth, window.innerHeight)) return false;
  const source = { kind: 'panel', id } as const;
  const target = findTarget(x, y, source, floats);
  const docked = target?.kind === 'dock' || target?.kind === 'tab';
  const inDock = Boolean(document.elementFromPoint(x, y)?.closest('[data-dock-side]'));
  if (requireDock && !docked && !inDock) return false;
  closePanelPopout(id);
  if (target && target.kind !== 'window') applyDrop(source, target);
  return true;
};

const PopoutFrame: React.FC<{ def: PanelDef; win: Window }> = ({ def, win }) => {
  const { t } = useI18n();
  const floats = usePanelFloats();
  const dragBack = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const pointerId = e.pointerId;
    const sx = e.screenX;
    const sy = e.screenY;
    const source = { kind: 'panel', id: def.id } as const;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        if (Math.hypot(ev.screenX - sx, ev.screenY - sy) < 6) return;
        started = true;
        try { el.setPointerCapture(pointerId); } catch { /* pointer gone */ }
      }
      const p = screenToClient(ev.screenX, ev.screenY);
      const inside = !isOutsideViewport(p.x, p.y, window.innerWidth, window.innerHeight);
      el.dataset.dragBack = inside ? 'in' : 'out';
      setDrag(inside ? { source, x: p.x, y: p.y, label: def.title, target: findTarget(p.x, p.y, source, floats) } : null);
    };
    const cleanup = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      delete el.dataset.dragBack;
      if (drag?.source.kind === 'panel' && drag.source.id === def.id) setDrag(null);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (!started || ev.type === 'pointercancel') return;
      const p = screenToClient(ev.screenX, ev.screenY);
      if (returnPopoutAt(def.id, p.x, p.y, floats, false)) window.focus();
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  };
  return (
    <div className="atelier-chrome atelier-popout flex h-full flex-col" data-panel-popout={def.id}>
      <div onPointerDown={dragBack} title={t.layoutPlus.popoutDragHint} data-popout-grip={def.id}
        style={{ touchAction: 'none', height: POPOUT_HEADER_PX }}
        className="flex shrink-0 cursor-grab items-center gap-1.5 border-b border-neutral-700/70 bg-neutral-800/60 px-1.5 text-xs active:cursor-grabbing">
        <GripHorizontal aria-hidden className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
        <span className="shrink-0 text-indigo-400 [&>svg]:h-3.5 [&>svg]:w-3.5">{def.icon}</span>
        <span className="min-w-0 truncate font-semibold text-neutral-100">{def.title}</span>
        {def.badge}
        <button type="button" data-popout-dock={def.id} aria-label={t.layoutPlus.dockBack} title={t.layoutPlus.dockBack}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => { closePanelPopout(def.id); window.focus(); }}
          className="atelier-icon-btn ml-auto h-6 w-6 shrink-0">
          <Undo2 className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="atelier-popout-body min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {/* Menus, drags and measuring inside the panel use this window, not the app's */}
        <PanelWindowContext.Provider value={win as Window & typeof globalThis}>{def.render()}</PanelWindowContext.Provider>
      </div>
    </div>
  );
};

type PopoutMovedBridge = (cb: (payload: { name: string; bounds: { x: number; y: number; width: number; height: number } }) => void) => (() => void) | void;

const PanelPopoutHost: React.FC<{ panels: PanelDef[] }> = ({ panels }) => {
  const { t } = useI18n();
  const popouts = usePanelPopouts();
  const layout = useDockLayout();
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { installPanelPopoutHooks(); }, []);
  useEffect(() => {
    const listener = (msg: string | null) => setNotice(msg);
    popoutNoticeListeners.add(listener);
    return () => { popoutNoticeListeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // Windows that were out when the app closed open again where they were (a browser that wants a click
  // for each new window gets a small card with one button per panel instead)
  const [restore, setRestore] = useState<PanelId[]>([]);
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (restoredOnce.current || panels.length === 0) return;
    restoredOnce.current = true;
    const visible = getDockLayout().panels;
    const saved = restorablePopouts().filter((id) => !isPanelPoppedOut(id));
    const ids = saved.filter((id) => panels.some((d) => d.id === id) && visible[id]?.visible);
    forgetRestorablePopouts(saved.filter((id) => !ids.includes(id)));
    const failed = ids.filter((id) => !popOutPanel(id, null, { quiet: true }));
    if (failed.length) setRestore(failed);
    if (ids.length > failed.length) window.focus();
  }, [panels]);
  const reopen = (id: PanelId) => {
    if (popOutPanel(id, null)) setRestore((list) => list.filter((x) => x !== id));
  };
  // Hidden from the panels menu (or not part of this workspace any more): the window closes too
  useEffect(() => {
    for (const p of popouts) {
      if (!layout.panels[p.id]?.visible || !panels.some((d) => d.id === p.id)) closePanelPopout(p.id);
    }
  }, [popouts, layout, panels]);
  useEffect(() => {
    syncReferenceModeWithPopout(popouts.some((p) => p.id === 'subView'));
  }, [popouts]);
  // Desktop: the OS window released over a dock goes back in
  useEffect(() => {
    const bridge = (window as unknown as { atelierDesktop?: { onPopoutMoved?: PopoutMovedBridge } }).atelierDesktop?.onPopoutMoved;
    if (typeof bridge !== 'function') return;
    const off = bridge(({ name, bounds }) => {
      const id = panelIdFromPopoutName(name);
      if (!id || !isPanelPoppedOut(id)) return;
      const p = screenToClient(bounds.x + bounds.width / 2, bounds.y + Math.min(16, bounds.height / 2));
      if (returnPopoutAt(id, p.x, p.y, true, true)) window.focus();
    });
    return () => { if (typeof off === 'function') off(); };
  }, []);
  return (
    <>
      {popouts.map((p) => {
        const def = panels.find((d) => d.id === p.id);
        return def ? createPortal(<PopoutFrame def={def} win={p.win} />, p.container, p.id) : null;
      })}
      <OverlayPresence open={restore.length > 0} kind="popover">
        <div role="dialog" aria-label={t.layoutPlus.popoutRestore} data-testid="popout-restore"
          className="atelier-popover atelier-popout-restore fixed bottom-16 left-1/2 z-[96] flex w-[min(92vw,360px)] -translate-x-1/2 flex-col gap-2 px-3 py-2.5 text-xs text-neutral-100">
          <div className="flex items-start gap-2">
            <ExternalLink aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="min-w-0 flex-1 break-words">{t.layoutPlus.popoutRestoreHint}</span>
            <button type="button" data-popout-restore-dismiss aria-label={t.common.close}
              onClick={() => { forgetRestorablePopouts(restore); setRestore([]); }}
              className="atelier-icon-btn h-6 w-6 shrink-0"><X className="h-3.5 w-3.5" /></button>
          </div>
          <div className="flex flex-wrap gap-1">
            {restore.map((id) => (
              <button key={id} type="button" data-popout-restore={id} onClick={() => reopen(id)}
                className="atelier-btn min-w-0 break-words rounded-lg bg-indigo-500/25 px-2 py-1 text-[11px] text-white ring-1 ring-indigo-400/60 hover:bg-indigo-500/40">
                {panels.find((d) => d.id === id)?.title ?? id}
              </button>
            ))}
          </div>
        </div>
      </OverlayPresence>
      {notice && (
        <div role="status" data-testid="popout-blocked"
          className="atelier-popover fixed bottom-16 left-1/2 z-[96] max-w-[min(92vw,420px)] -translate-x-1/2 px-3 py-2 text-xs text-neutral-100">
          {t.layoutPlus.popoutBlocked}
        </div>
      )}
    </>
  );
};

export const FloatingPanels: React.FC<{ panels: PanelDef[]; popoutPanels?: PanelDef[]; docks?: boolean }> = ({ panels, popoutPanels = panels, docks = true }) => {
  const layout = useDockLayout();
  const refDisplay = useReferenceDisplayState();
  usePanelPopouts();
  currentPanelDefs = popoutPanels;
  docksShown = docks;
  const floats = useFloatsAllowed() || !docks;
  const list = visiblePanels(panels, 'float', layout, floats);
  const groups = new Map<string, PanelDef[]>();
  for (const def of list) {
    const g = layout.panels[def.id].group || def.id;
    groups.set(g, [...(groups.get(g) || []), def]);
  }
  const [front, setFront] = useState<string | null>(null);
  return (
    <DocklessContext.Provider value={!docks}>
      {Array.from(groups.entries()).map(([group, defs], i) => {
        const groupState = getFloatGroupState(layout, group);
        const keepRefAbove = refDisplay.mode === 'floating' && defs.some((d) => d.id === 'subView');
        const props = { group, defs, zIndex: keepRefAbove ? 55 : front === group ? 46 : 40 + i, onFocus: () => setFront(group) };
        return groupState.minimized
          ? <FloatingPillGroup key={group} {...props} groupState={groupState} />
          : <FloatingGroup key={group} {...props} />;
      })}
      <DockDragLayer />
      <PanelPopoutHost panels={floats ? popoutPanels : []} />
    </DocklessContext.Provider>
  );
};

/** Phone & non-desktop tablet layout: one panel at a time in a frosted slide-up or slide-out drawer. */
export function useSheetHeight(key: string, minimum = 0.28) {
  const [ratio, setRatio] = useState<number | null>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) return Math.max(minimum, clampSheetHeightRatio(Number(saved)));
    } catch { /* storage unavailable */ }
    return null;
  });
  const change = (value: number, done: boolean) => {
    const next = Math.max(minimum, clampSheetHeightRatio(value, done));
    setRatio(next);
    if (done) {
      try { localStorage.setItem(key, String(next)); } catch { /* session only */ }
    }
  };
  return { ratio, change };
}

export function SheetHeightHandle({ testId, ratio, change }: {
  testId: string; ratio: number; change: (value: number, done: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <button type="button" data-testid={testId} title={t.toolOptions.resizeSheet} aria-label={t.toolOptions.resizeSheet}
      className="flex h-6 w-full shrink-0 cursor-ns-resize items-center justify-center" style={{ touchAction: 'none' }}
      onClick={e => { if (e.detail === 0) change(nextSheetHeight(ratio), true); }}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        const vh = e.currentTarget.ownerDocument.defaultView?.innerHeight || window.innerHeight;
        const startY = e.clientY;
        let dragged = false;
        startDrag(e, (_, dy) => {
          dragged ||= Math.abs(dy) > 4;
          if (dragged) change(ratio - dy / vh, false);
        }, ev => {
          if (ev.type === 'pointercancel') change(ratio, false);
          else change(dragged ? ratio + (startY - ev.clientY) / vh : nextSheetHeight(ratio), true);
        });
      }}>
      <span className="h-1.5 w-14 rounded-full bg-neutral-400/70" />
    </button>
  );
}

export type MobilePanelDef = Omit<PanelDef, 'id'> & { id: PanelId | 'toolPicker' };

/** How far the drawer's title is pulled before the panel comes loose */
const PULL_OUT_PX = 44;

export const MobilePanelSheet: React.FC<{
  def: MobilePanelDef | null;
  placement?: 'bottom' | 'right';
  quickTabs?: Array<{ id: MobilePanelDef['id']; label: string; icon: React.ReactNode }>;
  onSelectTab?: (id: MobilePanelDef['id']) => void;
  canFloat?: boolean;
  /** Out of the drawer into a window of its own (`at`: where the finger let go) */
  onDetachFloat?: (id: PanelId, at?: { x: number; y: number }) => void;
  onMinimizePill?: (id: PanelId, at?: { x: number; y: number }) => void;
  onClose: () => void;
}> = ({ def, placement = 'bottom', quickTabs, onSelectTab, canFloat = false, onDetachFloat, onMinimizePill, onClose }) => {
  const { t } = useI18n();
  const [dragOffset, setDragOffset] = useState(0);
  const sheetHeight = useSheetHeight('atelier_dock_sheet_height', 0.30);
  const [sheetMode, setSheetMode] = useState<'drawer' | 'split' | 'fullscreen'>('drawer');
  const dragRef = useRef<{ pointerId: number; start: number } | null>(null);
  // Pulled out of the drawer (up, or away from the edge it sits on): follows the finger until it lets go
  const [pull, setPull] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!def) { setSheetMode('drawer'); return; }
    // 3D reference editing defaults to split-screen (half canvas, half 3D controls) for touch clarity
    setSheetMode(def.id === 'reference3d' ? 'split' : 'drawer');
  }, [def?.id]);

  if (!def) return null;
  const isRight = placement === 'right';
  const isSplit = sheetMode === 'split';
  const isFullscreen = sheetMode === 'fullscreen';
  const canPull = canFloat && def.id !== 'toolPicker' && Boolean(onDetachFloat);

  const onGripDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isFullscreen) return;
    if ((e.target as HTMLElement | null)?.closest?.('button')) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    dragRef.current = { pointerId: e.pointerId, start: isRight ? e.clientX : e.clientY };
    setDragOffset(0);
  };
  const onGripMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const delta = (isRight ? e.clientX : e.clientY) - drag.start;
    setDragOffset(Math.max(0, delta));
    setPull(canPull && delta < -PULL_OUT_PX ? { x: e.clientX, y: e.clientY } : null);
  };
  const onGripUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const delta = (isRight ? e.clientX : e.clientY) - drag.start;
    setDragOffset(0);
    setPull(null);
    if (delta > 68) onClose();
    else if (canPull && delta < -PULL_OUT_PX) {
      const at = { x: e.clientX, y: e.clientY };
      if (isAtSideEdge(at.x, window.innerWidth)) onMinimizePill?.(def.id as PanelId, { x: at.x < window.innerWidth / 2 ? 8 : window.innerWidth - 64, y: Math.max(56, at.y - 20) });
      else onDetachFloat?.(def.id as PanelId, at);
    }
  };

  const sheetClasses = isFullscreen
    ? 'atelier-popover pointer-events-auto relative flex h-full w-full min-h-0 flex-col rounded-none border-0 shadow-2xl'
    : isRight
      ? `atelier-popover pointer-events-auto relative flex h-full min-h-0 flex-col rounded-none border-l shadow-2xl ${isSplit ? 'w-1/2 min-w-[300px]' : 'w-[min(360px,88vw)]'}`
      : `atelier-popover pointer-events-auto relative flex min-h-0 flex-col rounded-b-none rounded-t-2xl border-t shadow-2xl ${isSplit ? 'h-[50dvh]' : 'max-h-[min(78dvh,100%)]'}`;

  return (
    <div
      data-mobile-panel={def.id}
      data-drawer-placement={placement}
      data-drawer-mode={sheetMode}
      className={`fixed inset-0 z-[60] flex ${isRight ? 'justify-end' : 'flex-col justify-end'} ${isSplit ? 'pointer-events-none' : ''}`}
      role="dialog"
      aria-label={def.title}
    >
      {!isSplit && !isFullscreen && <div className="absolute inset-0 bg-black/35 backdrop-blur-[1px]" onClick={onClose} />}
      <div
        className={sheetClasses}
        style={{
          ...(isFullscreen
            ? {
                paddingTop: 'env(safe-area-inset-top, 0px)',
                paddingBottom: 'env(safe-area-inset-bottom, 0px)',
              }
            : isRight
              ? {
                  paddingTop: 'env(safe-area-inset-top, 0px)',
                  paddingBottom: 'env(safe-area-inset-bottom, 0px)',
                  paddingRight: 'env(safe-area-inset-right, 0px)',
                  transform: dragOffset > 0 ? `translate3d(${dragOffset}px, 0, 0)` : undefined,
                }
              : {
                  paddingBottom: 'env(safe-area-inset-bottom, 0px)',
                  paddingLeft: 'env(safe-area-inset-left, 0px)',
                  paddingRight: 'env(safe-area-inset-right, 0px)',
                  height: ((sheetHeight.ratio ?? (isSplit ? 0.50 : 0.56)) * 100) + VH_UNIT,
                  transform: dragOffset > 0 ? `translate3d(0, ${dragOffset}px, 0)` : undefined,
                }),
          transition: dragOffset > 0 ? 'none' : 'transform 220ms cubic-bezier(.22, 1.32, .36, 1)',
        }}
      >
        {!isRight && !isFullscreen && <SheetHeightHandle testId="dock-sheet-handle"
          ratio={sheetHeight.ratio ?? (isSplit ? 0.50 : 0.56)} change={sheetHeight.change} />}
        <div
          style={{ touchAction: 'none' }}
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={() => { dragRef.current = null; setDragOffset(0); setPull(null); }}
        >
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-neutral-700/70 px-3 text-sm font-semibold text-neutral-100">
            <span className="shrink-0 text-indigo-400 [&>svg]:h-4 [&>svg]:w-4">{def.icon}</span>
            <span className="min-w-0 flex-1 truncate">{def.title}</span>
            <button
              type="button"
              data-testid="drawer-mode-split"
              aria-pressed={isSplit}
              onClick={() => setSheetMode((m) => (m === 'split' ? 'drawer' : 'split'))}
              title={isSplit ? t.workspaceModes.drawerRestore : t.workspaceModes.drawerSplit}
              aria-label={isSplit ? t.workspaceModes.drawerRestore : t.workspaceModes.drawerSplit}
              className={`atelier-icon-btn h-8 w-8 shrink-0 ${isSplit ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/70' : 'text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100'}`}
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="drawer-mode-fullscreen"
              aria-pressed={isFullscreen}
              onClick={() => setSheetMode((m) => (m === 'fullscreen' ? 'drawer' : 'fullscreen'))}
              title={isFullscreen ? t.workspaceModes.drawerRestore : t.workspaceModes.drawerFullscreen}
              aria-label={isFullscreen ? t.workspaceModes.drawerRestore : t.workspaceModes.drawerFullscreen}
              className={`atelier-icon-btn h-8 w-8 shrink-0 ${isFullscreen ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/70' : 'text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100'}`}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            {canFloat && def.id !== 'toolPicker' && onDetachFloat && (
              <button
                type="button"
                data-testid="drawer-detach-float"
                onClick={() => onDetachFloat(def.id as PanelId)}
                title={t.workspaceModes.drawerFloat}
                aria-label={t.workspaceModes.drawerFloat}
                className="atelier-icon-btn h-8 w-8 shrink-0 text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            )}
            {canFloat && def.id !== 'toolPicker' && onMinimizePill && (
              <button
                type="button"
                data-testid="drawer-minimize-pill"
                onClick={() => onMinimizePill(def.id as PanelId)}
                title={t.workspaceModes.drawerMinimizePill}
                aria-label={t.workspaceModes.drawerMinimizePill}
                className="atelier-icon-btn h-8 w-8 shrink-0 text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button type="button" onClick={onClose} aria-label={t.common.close} className="atelier-icon-btn h-8 w-8 shrink-0">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        {quickTabs && quickTabs.length > 0 && onSelectTab && (
          <div className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto border-b border-white/10 px-2 py-1.5">
            {quickTabs.map((tab) => {
              const active = tab.id === def.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSelectTab(tab.id)}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-indigo-500/25 text-white ring-1 ring-indigo-400/70'
                      : 'text-neutral-400 hover:bg-white/5 hover:text-neutral-200'
                  }`}
                >
                  <span className="[&>svg]:h-3.5 [&>svg]:w-3.5">{tab.icon}</span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{def.render()}</div>
      </div>
      {pull && (
        <div aria-hidden data-testid="drawer-pull-ghost"
          className="atelier-popover pointer-events-none fixed z-[70] flex -translate-x-1/2 -translate-y-full items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-2 text-xs font-medium text-neutral-100 shadow-xl"
          style={{ left: Math.max(96, Math.min(window.innerWidth - 96, pull.x)), top: Math.max(48, pull.y - 18) }}>
          <span className="text-indigo-400 [&>svg]:h-4 [&>svg]:w-4">{def.icon}</span>
          {isAtSideEdge(pull.x, window.innerWidth) ? t.workspaceModes.drawerMinimizePill : t.workspaceModes.drawerFloat}
        </div>
      )}
    </div>
  );
};
