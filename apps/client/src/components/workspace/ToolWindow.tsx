import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { VH_UNIT } from '../../utils/viewportUnits';
import { PanelLeft, PanelRight, X } from 'lucide-react';
import { dragDockableTool, EDGE_HANDLES, Edge, resizeRect, startDrag } from './DockSystem';
import { dockActions, type ToolDockPanelId, usePhoneLayout } from './dockStore';
import { useI18n } from '../../context/I18nContext';
import { POPOUT_HEADER_PX, usePanelWindow } from './panelPopout';
import { getUiScale, onUiRescale } from '../../theme/uiScale';
import { placeOnPage } from './windowPlacement';

interface Rect { x: number; y: number; w: number; h: number }
interface StoredRect extends Rect { uiScale?: number }

interface ToolWindowProps {
  /** Remembers where the user left this window (localStorage atelier_toolwin_<id>) */
  id: string;
  title: React.ReactNode;
  icon?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Small buttons in the title bar, left of ✕ */
  actions?: React.ReactNode;
  /** First-time rect; x < 0 = that far from the right edge. h = 0: as tall as the content */
  initial: Rect;
  minW?: number;
  minH?: number;
  /** Esc closes it (default true) */
  closeOnEsc?: boolean;
  bodyClassName?: string;
  dockPanel?: ToolDockPanelId;
  embedded?: boolean;
  fitViewport?: boolean;
  /** Until the user moves it, it opens where it covers the least (default true); false = always at `initial` */
  autoPlace?: boolean;
  dataAttributes?: Record<`data-${string}`, string>;
}

const KEY = (id: string) => `atelier_toolwin_${id}`;
let nextToolWindowZ = 60;
const claimTopZ = () => {
  nextToolWindowZ = nextToolWindowZ >= 78 ? 61 : nextToolWindowZ + 1;
  return nextToolWindowZ;
};

/** The user has moved or resized this window before */
const hasSavedRect = (id: string) => {
  try { return localStorage.getItem(KEY(id)) !== null; } catch { return false; }
};

const loadRect = (id: string, initial: Rect, view: Window = window): Rect => {
  const ui = getUiScale();
  // In a panel window (opened from the layers panel in its own window) it starts at the top left of
  // that window; where it was left in the app is kept for the app
  if (view !== window) return { x: 8, y: POPOUT_HEADER_PX + 4, w: Math.round(initial.w * ui), h: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY(id)) || 'null') as StoredRect | null;
    if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) {
      const savedScale = Number.isFinite(saved.uiScale) && saved.uiScale! > 0 ? saved.uiScale! : 1;
      const factor = ui / savedScale;
      return {
        x: saved.x,
        y: saved.y,
        w: Math.round(saved.w * factor),
        h: saved.h ? Math.round(saved.h * factor) : 0,
      };
    }
  } catch { /* ignore */ }
  const w = Math.round(initial.w * ui);
  const h = initial.h ? Math.round(initial.h * ui) : 0;
  const x = initial.x < 0 ? window.innerWidth + Math.round(initial.x * ui) - w : Math.round(initial.x * ui);
  return { x, y: Math.round(initial.y * ui), w, h };
};

const popoutContentTop = (view: Window): number => {
  let bottom = 0;
  try {
    bottom = view.document.querySelector('[data-popout-dock]')?.parentElement?.getBoundingClientRect().bottom ?? 0;
  } catch {
    // window closing
  }
  return Math.round((bottom > 0 ? bottom : POPOUT_HEADER_PX + 28) + 4);
};

const clampTo = (r: Rect, minW: number, minH: number, keepInside = false, fitViewport = false, view: Window = window): Rect => {
  const ui = getUiScale();
  const vw = view.innerWidth;
  const vh = view.innerHeight;
  // In a panel window it stays below the title bar and the panel's own strip with the dock-back
  // button: below the title bar alone, its corner resize handle covered that button.
  const topBar = view === window ? Math.round(48 * ui) : popoutContentTop(view);
  const minWScaled = Math.min(Math.round(minW * ui), vw - 16);
  const minHScaled = Math.min(Math.round(minH * ui), Math.max(80, vh - topBar - 8));
  const w = Math.max(minWScaled, Math.min(r.w, vw - 16));
  const h = r.h ? Math.max(minHScaled, Math.min(r.h, vh - topBar - 8)) : 0;
  const minX = keepInside || fitViewport ? 8 : 8 - w + 96;
  const maxX = keepInside || fitViewport ? Math.max(8, vw - w - 8) : vw - 96;
  const maxY = fitViewport ? vh - (h || minHScaled) - 8 : vh - 44;
  return { x: Math.max(minX, Math.min(maxX, r.x)), y: Math.max(topBar, Math.min(maxY, r.y)), w, h };
};

/**
 * A tool window over the canvas (curves, filters, rulers, colour wheel…): one look with the docked panels,
 * drag the title bar to move it, resize from any edge or corner, and it reopens where it was left.
 * Not modal: the canvas stays usable. On a phone it is a bottom sheet.
 */
export const ToolWindow: React.FC<ToolWindowProps> = ({
  id, title, icon, onClose, children, footer, actions, initial, minW = 260, minH = 160, closeOnEsc = true, bodyClassName = 'p-3',
  dockPanel, embedded = false, fitViewport = false, autoPlace = true, dataAttributes,
}) => {
  const phone = usePhoneLayout();
  const { t } = useI18n();
  const view = usePanelWindow();
  const inPanelWindow = view !== window;
  const titleId = useId();
  const [zIndex, setZIndex] = useState<number>(() => claimTopZ());
  const [rect, setRect] = useState<Rect>(() => clampTo(loadRect(id, initial, view), minW, minH, true, fitViewport, view));
  const previousView = useRef(view);
  const bringToFront = () => setZIndex(claimTopZ());
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const boxRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /** The window's usual place, or a better one when that covers the drawing */
  const freePlace = (usual: Rect): Rect => {
    if (!autoPlace || phone || embedded || inPanelWindow) return usual;
    const height = usual.h || Math.max(boxRef.current?.offsetHeight ?? 0, Math.round(minH * getUiScale()));
    return clampTo({ ...usual, ...placeOnPage({ w: usual.w, h: height }, usual, Math.round(48 * getUiScale()), boxRef.current) }, minW, minH, true, fitViewport, view);
  };
  useLayoutEffect(() => {
    if (!hasSavedRect(id)) setRect(freePlace);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it opens
  }, []);

  useEffect(() => {
    if (!closeOnEsc) return;
    const onKey = (e: KeyboardEvent) => {
      // A live dialog or open dropdown menu above this window handles its own Esc (ignore closing animations)
      if (e.key !== 'Escape') return;
      const blockers = view.document.querySelectorAll('[aria-modal="true"], [role="menu"]');
      for (const el of blockers) {
        if (!el.closest('[data-phase="closing"], .pointer-events-none')) return;
      }
      // In a panel window Esc stays with this window instead of also going on to the canvas
      if (inPanelWindow) e.stopPropagation();
      onCloseRef.current();
    };
    view.addEventListener('keydown', onKey, inPanelWindow);
    return () => view.removeEventListener('keydown', onKey, inPanelWindow);
  }, [closeOnEsc, view, inPanelWindow]);

  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    setRect(clampTo(loadRect(id, initial, view), minW, minH, true, fitViewport, view));
  }, [id, initial, minW, minH, fitViewport, view]);

  useEffect(() => {
    const onResize = () => setRect((r) => clampTo(r, minW, minH, true, fitViewport, view));
    view.addEventListener('resize', onResize);
    return () => view.removeEventListener('resize', onResize);
  }, [minW, minH, fitViewport, view]);

  useEffect(() => {
    const unsub = onUiRescale((factor) => {
      setRect((r) => clampTo({
        ...r,
        w: Math.round(r.w * factor),
        h: r.h ? Math.round(r.h * factor) : 0,
      }, minW, minH, true, fitViewport, view));
    });
    return () => { unsub(); };
  }, [minW, minH, fitViewport, view]);

  const save = () => {
    if (inPanelWindow) return;
    try { localStorage.setItem(KEY(id), JSON.stringify({ ...rectRef.current, uiScale: getUiScale() })); } catch { /* ignore */ }
  };

  const move = (e: React.PointerEvent) => {
    if (e.button !== 0 || phone || embedded) return;
    const start = rectRef.current;
    let movingDock = false;
    const label = dockPanel === 'align' ? t.align.title : dockPanel === 'onion' ? t.animation.refWindowTitle : t.filters.title;
    startDrag(e, (dx, dy, ev) => {
      setRect(clampTo({ ...start, x: start.x + dx, y: start.y + dy }, minW, minH, false, fitViewport, view));
      if (dockPanel && !inPanelWindow && (movingDock || Math.hypot(dx, dy) >= 6)) {
        movingDock = true;
        dragDockableTool(dockPanel, label, ev, boxRef.current, false);
      }
    }, (ev) => {
      save();
      if (dockPanel && movingDock) dragDockableTool(dockPanel, label, ev, boxRef.current, true);
    });
  };

  const resize = (edge: Edge) => (e: React.PointerEvent) => {
    // A content-sized window gets its measured height the moment it is first resized
    const start = { ...rectRef.current, h: rectRef.current.h || boxRef.current?.offsetHeight || Math.round(minH * getUiScale()) };
    startDrag(e, (dx, dy) => {
      const next = resizeRect(start, edge, dx, dy);
      setRect(clampTo(next, minW, minH, false, fitViewport, view));
    }, save);
  };

  const header = (
    <div onPointerDown={move} onDoubleClick={() => { if (!phone && !embedded) { setRect(freePlace(clampTo(loadRect('__none__', initial, view), minW, minH, false, fitViewport, view))); if (!inPanelWindow) { try { localStorage.removeItem(KEY(id)); } catch { /* ignore */ } } } }}
      style={{ touchAction: 'none' }}
      className={`flex h-9 shrink-0 items-center gap-2 border-b border-neutral-700/70 bg-neutral-800/60 pl-3 pr-1 ${phone || embedded ? '' : 'cursor-grab active:cursor-grabbing'}`}>
      {icon && <span className="shrink-0 text-indigo-400 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
      <h2 id={titleId} className="min-w-0 flex-1 truncate text-xs font-semibold text-neutral-100">{title}</h2>
      <div className="flex shrink-0 items-center" onPointerDown={(e) => e.stopPropagation()}>
        {actions}
        {dockPanel && !phone && !embedded && !inPanelWindow && (
          <>
            <button type="button" onClick={() => dockActions.moveTo(dockPanel, 'left')} aria-label={t.toolOptions.dockToolLeft}
              title={t.toolOptions.dockToolLeft} className="atelier-icon-btn h-7 w-7"><PanelLeft className="h-4 w-4" /></button>
            <button type="button" onClick={() => dockActions.moveTo(dockPanel, 'right')} aria-label={t.toolOptions.dockToolRight}
              title={t.toolOptions.dockToolRight} className="atelier-icon-btn h-7 w-7"><PanelRight className="h-4 w-4" /></button>
          </>
        )}
        {!embedded && <button type="button" onClick={onClose} aria-label={t.common.close} className="atelier-icon-btn h-7 w-7"><X className="h-4 w-4" /></button>}
      </div>
    </div>
  );

  const body = (
    <>
      {header}
      <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain text-xs ${bodyClassName}`}>{children}</div>
      {footer && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-neutral-800 bg-neutral-950/40 px-3 py-2">{footer}</div>}
    </>
  );

  if (embedded) {
    return (
      <section aria-labelledby={titleId} data-tool-window={id} {...dataAttributes}
        className={`flex min-w-0 flex-col ${fitViewport ? 'max-h-full overflow-hidden' : ''}`}>
        {body}
      </section>
    );
  }

  if (phone) {
    const phoneEl = (
      <section role="dialog" aria-labelledby={titleId} data-tool-window={id} {...dataAttributes}
        onPointerDown={bringToFront}
        style={{ zIndex }}
        className="atelier-popover atelier-menu-in fixed inset-x-0 bottom-0 flex max-h-[72dvh] flex-col overflow-hidden rounded-b-none pb-[env(safe-area-inset-bottom)]">
        {body}
      </section>
    );
    return view?.document?.body ? createPortal(phoneEl, view.document.body) : phoneEl;
  }

  const desktopEl = (
    <section
      ref={boxRef}
      role="dialog"
      aria-labelledby={titleId}
      data-tool-window={id}
      {...dataAttributes}
      onPointerDown={bringToFront}
      style={{ zIndex, left: rect.x, top: rect.y, width: rect.w, height: rect.h || undefined,
        maxHeight: fitViewport ? `calc(100${VH_UNIT} - ${rect.y + 8}px)` : rect.h ? undefined : `max(12rem, calc(100${VH_UNIT} - ${rect.y + 12}px))` }}
      className="atelier-popover atelier-window atelier-menu-in fixed flex select-none flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">{body}</div>
      {EDGE_HANDLES.map((h) => (
        <div key={h.edge} onPointerDown={resize(h.edge)} aria-hidden
          style={{ touchAction: 'none', cursor: h.cursor }} className={`absolute z-10 ${h.className}`} />
      ))}
    </section>
  );
  return view?.document?.body ? createPortal(desktopEl, view.document.body) : desktopEl;
};
