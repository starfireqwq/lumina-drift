import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { VH_UNIT } from '../../utils/viewportUnits';
import { BALL_HEIGHT, BALL_WIDTH, claimBallSlot, placeBall, releaseBallSlot, shouldSnapWindowToBall, snapBallToEdge, type BallSide } from './toolWindowBall';
import { Minimize2, PanelBottom, PanelsTopLeft, PanelLeft, PanelRight, X } from 'lucide-react';
import { SheetHeightHandle, useSheetHeight, dragDockableTool, EDGE_HANDLES, Edge, resizeRect, startDrag } from './DockSystem';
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
  minimizeTestId?: string;
}

const KEY = (id: string) => `atelier_toolwin_${id}`;
let nextToolWindowZ = 60;
export const claimTopZ = () => {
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
const PHONE_MODE = 'atelier_toolwin_phone_mode';
const ballPositions = new WeakMap<Window, Map<string, { x: number; y: number }>>();

// Keep floating controls clear of display cutouts and the home indicator after rotation.
export function safeWindowPosition(x: number, y: number, width: number, height: number) {
  return {
    left: `max(env(safe-area-inset-left, 0px), min(${x}px, calc(100vw - ${width}px - env(safe-area-inset-right, 0px))))`,
    top: `max(env(safe-area-inset-top, 0px), min(${y}px, calc(100vh - ${height}px - env(safe-area-inset-bottom, 0px))))`,
  };
}

export function useWindowBall(id: string, view: Window, embedded: boolean) {
  const [ball, setBall] = useState<{ side: BallSide; y?: number } | null>(null);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const dragged = useRef(false);

  useLayoutEffect(() => {
    if (!ball || embedded) return;
    const slot = claimBallSlot(id);
    const positions = ballPositions.get(view) ?? new Map<string, { x: number; y: number }>();
    ballPositions.set(view, positions);
    const arrange = () => {
      positions.delete(id);
      const point = placeBall(slot, ball.side, view.innerWidth, view.innerHeight, ball.y, [...positions.values()]);
      positions.set(id, point);
      setPosition(point);
    };
    arrange();
    view.addEventListener('resize', arrange);
    return () => {
      view.removeEventListener('resize', arrange);
      positions.delete(id);
      releaseBallSlot(id);
    };
  }, [ball, embedded, id, view]);

  const dragBall = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    dragged.current = false;
    const origin = position;
    const sx = e.clientX, sy = e.clientY;
    startDrag(e, (dx, dy) => {
      dragged.current ||= Math.hypot(dx, dy) > 6;
      if (dragged.current) setPosition({
        x: Math.max(0, Math.min(view.innerWidth - BALL_WIDTH, origin.x + dx)),
        y: Math.max(0, Math.min(view.innerHeight - BALL_HEIGHT, origin.y + dy)),
      });
    }, ev => {
      if (ev.type === 'pointercancel') { dragged.current = true; setPosition(origin); return; }
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      dragged.current ||= Math.hypot(dx, dy) > 6;
      if (dragged.current) {
        const { side, y } = snapBallToEdge(origin.x + dx, origin.y + dy, view.innerWidth, view.innerHeight);
        setBall({ side, y });
      }
    });
  };
  return { ball, setBall, position, dragged, dragBall };
}

function clampPhoneRect(view: Window, r?: Rect): Rect {
  const vw = view.innerWidth, vh = view.innerHeight;
  const maxH = Math.min(vh * 0.52, vh - 96);
  const w = Math.min(vw - 16, Math.max(240, r?.w ?? Math.min(310, vw - 24)));
  const h = Math.min(maxH, Math.max(120, r?.h ?? Math.min(360, maxH)));
  return {
    w, h,
    x: Math.max(8, Math.min(vw - w - 8, r?.x ?? vw - w - 12)),
    y: Math.max(48, Math.min(vh - h - 12, r?.y ?? 64)),
  };
}

export const ToolWindow: React.FC<ToolWindowProps> = ({
  id, title, icon, onClose, children, footer, actions, initial, minW = 260, minH = 160, closeOnEsc = true, bodyClassName = 'p-3',
  dockPanel, embedded = false, fitViewport = false, autoPlace = true, dataAttributes, minimizeTestId,
}) => {
  const phone = usePhoneLayout();
  const { t } = useI18n();
  const view = usePanelWindow();
  const inPanelWindow = view !== window;
  const titleId = useId();
  const [zIndex, setZIndex] = useState<number>(() => claimTopZ());
  const [rect, setRect] = useState<Rect>(() => clampTo(loadRect(id, initial, view), minW, minH, true, fitViewport, view));
  const [floating, setFloating] = useState(() => {
    try { return localStorage.getItem(PHONE_MODE) === 'float'; } catch { return false; }
  });
  const sheet = phone && !floating;
  const sheetHeight = useSheetHeight('atelier_toolwin_sheet_height');
  const [phoneRect, setPhoneRect] = useState(() => clampPhoneRect(view));
  const displayRect = phone ? phoneRect : rect;
  const [guide, setGuide] = useState<BallSide | null>(null);
  const { ball, setBall, position, dragged, dragBall } = useWindowBall(id, view, embedded);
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
    if (!closeOnEsc || ball) return;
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
  }, [closeOnEsc, view, inPanelWindow, ball]);

  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    setRect(clampTo(loadRect(id, initial, view), minW, minH, true, fitViewport, view));
  }, [id, initial, minW, minH, fitViewport, view]);

  useEffect(() => {
    const onResize = () => {
      setPhoneRect(r => clampPhoneRect(view, r));
      setRect(r => clampTo(r, minW, minH, true, fitViewport, view));
    };
    onResize();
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
    if (inPanelWindow || phone) return;
    try { localStorage.setItem(KEY(id), JSON.stringify({ ...rectRef.current, uiScale: getUiScale() })); } catch { /* ignore */ }
  };

  const applyRect = (next: Rect) => {
    if (phone) setPhoneRect(clampPhoneRect(view, next));
    else {
      rectRef.current = clampTo(next, minW, minH, false, fitViewport, view);
      setRect(rectRef.current);
    }
  };

  const move = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || sheet || embedded) return;
    const start = displayRect;
    const sx = e.clientX;
    let movingDock = false;
    const label = dockPanel === 'celStudio' ? t.dock.panelNames.celStudio : dockPanel === 'align' ? t.align.title : dockPanel === 'onion' ? t.animation.refWindowTitle : t.filters.title;
    const edgeAt = (x: number) => {
      const dx = x - sx;
      const side = shouldSnapWindowToBall({ ...start, x: start.x + dx }, view.innerWidth, x);
      return (side === 'left' && dx < -6) || (side === 'right' && dx > 6) ? side : null;
    };
    const preferBall = (x: number) => dockPanel === 'celStudio' && (x <= 20 || x >= view.innerWidth - 20) && !!edgeAt(x);
    startDrag(e, (dx, dy, ev) => {
      applyRect({ ...start, x: start.x + dx, y: start.y + dy });
      let docking = false;
      if (dockPanel && !phone && !inPanelWindow && (movingDock || Math.hypot(dx, dy) >= 6)) {
        movingDock = true;
        docking = dragDockableTool(dockPanel, label, ev, boxRef.current, false, preferBall(ev.clientX));
      }
      setGuide(docking ? null : edgeAt(ev.clientX));
    }, ev => {
      setGuide(null);
      const docked = dockPanel && movingDock && dragDockableTool(dockPanel, label, ev, boxRef.current, true, preferBall(ev.clientX));
      const side = edgeAt(ev.clientX);
      if (ev.type === 'pointercancel' || (!docked && side)) {
        applyRect(start);
        if (ev.type !== 'pointercancel' && side) setBall({ side });
      } else save();
    });
  };

  const resize = (edge: Edge) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    // A content-sized window gets its measured height the moment it is first resized
    const start = { ...displayRect, h: displayRect.h || boxRef.current?.offsetHeight || Math.round(minH * getUiScale()) };
    startDrag(e, (dx, dy) => {
      const next = resizeRect(start, edge, dx, dy);
      applyRect(next);
    }, save);
  };

  const header = (
    <div onPointerDown={move} onDoubleClick={() => { if (!phone && !embedded) { setRect(freePlace(clampTo(loadRect('__none__', initial, view), minW, minH, false, fitViewport, view))); if (!inPanelWindow) { try { localStorage.removeItem(KEY(id)); } catch { /* ignore */ } } } }}
      style={{ touchAction: 'none' }}
      className={`flex h-9 shrink-0 items-center gap-2 border-b border-neutral-700/70 bg-neutral-800/60 pl-3 pr-1 ${sheet || embedded ? '' : 'cursor-grab active:cursor-grabbing'}`}>
      {icon && <span className="shrink-0 text-indigo-400 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
      <h2 id={titleId} className="min-w-0 flex-1 truncate text-xs font-semibold text-neutral-100">{title}</h2>
      <div className="flex shrink-0 items-center" onDoubleClick={e => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
        {actions}
        {!embedded && phone && (
          <button type="button" data-testid={`toolwin-float-toggle-${id}`}
            className="atelier-icon-btn h-8 w-8" aria-label={sheet ? t.toolOptions.floatWindow : t.toolOptions.sheetWindow}
            title={sheet ? t.toolOptions.floatWindow : t.toolOptions.sheetWindow}
            onClick={() => {
              setFloating(sheet);
              try { localStorage.setItem(PHONE_MODE, sheet ? 'float' : 'sheet'); } catch { /* session only */ }
            }}>
            {sheet ? <PanelsTopLeft className="h-4 w-4" /> : <PanelBottom className="h-4 w-4" />}
          </button>
        )}
        {!embedded && (
          <button type="button" data-testid={minimizeTestId ?? `toolwin-minimize-${id}`} title={t.toolOptions.minimizeBall}
            aria-label={t.toolOptions.minimizeBall} className="atelier-icon-btn h-8 w-8"
            onClick={() => setBall({ side: !sheet && displayRect.x + displayRect.w / 2 < view.innerWidth / 2 ? 'left' : 'right' })}>
            <Minimize2 className="h-4 w-4" />
          </button>
        )}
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

  const { x, y, w, h } = displayRect;
  const windowEl = (
    <>
      <section ref={boxRef} role="dialog" aria-labelledby={titleId} data-tool-window={id} {...dataAttributes}
        onPointerDownCapture={bringToFront}
        style={{ zIndex, display: ball ? 'none' : undefined, ...(sheet ? {
          height: `${(sheetHeight.ratio ?? 0.56) * 100}${VH_UNIT}`,
        } : {
          ...(phone ? safeWindowPosition(x, y, w, h) : { left: x, top: y }), width: w, height: h || undefined,
          maxHeight: phone ? `min(52${VH_UNIT}, calc(100${VH_UNIT} - 96px))`
            : fitViewport ? `calc(100${VH_UNIT} - ${y + 8}px)` : h ? undefined : `max(12rem, calc(100${VH_UNIT} - ${y + 12}px))`,
        }) }}
        className={sheet
          ? 'atelier-popover atelier-menu-in fixed inset-x-0 bottom-0 flex flex-col overflow-hidden rounded-b-none pb-[env(safe-area-inset-bottom)]'
          : 'atelier-popover atelier-window atelier-menu-in fixed flex select-none flex-col'}>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
          {sheet && <SheetHeightHandle testId={`toolwin-sheet-handle-${id}`}
            ratio={sheetHeight.ratio ?? 0.56} change={sheetHeight.change} />}
          {body}
        </div>
        {!sheet && EDGE_HANDLES.map(handle => (
          <div key={handle.edge} onPointerDown={resize(handle.edge)} aria-hidden
            style={{ touchAction: 'none', cursor: handle.cursor }} className={`absolute z-10 ${handle.className}`} />
        ))}
      </section>
      {guide && (
        <div role="status" className="pointer-events-none fixed inset-y-0 flex items-center bg-indigo-400/30 px-2 text-xs font-semibold text-white shadow-[0_0_24px_#818cf8]"
          style={{ [guide]: 0, zIndex: zIndex + 1, writingMode: 'vertical-rl' }}>
          {t.toolOptions.releaseToBall}
        </div>
      )}
      {ball && (
        <button type="button" data-testid={`toolwin-ball-${id}`} data-tool-window-ball={id}
          title={t.toolOptions.restoreBall} aria-labelledby={`${titleId}-restore ${titleId}`}
          className="atelier-original-chip fixed flex cursor-grab select-none items-center gap-1 overflow-hidden rounded-full border border-indigo-300/60 bg-indigo-950/80 px-2 text-xs text-white shadow-[0_0_12px_#818cf866] backdrop-blur-md hover:bg-indigo-800 active:cursor-grabbing [&_svg]:h-4 [&_svg]:w-4"
          style={{ zIndex, ...safeWindowPosition(position.x, position.y, BALL_WIDTH, BALL_HEIGHT), width: BALL_WIDTH, height: BALL_HEIGHT, touchAction: 'none' }}
          onPointerDown={dragBall} onClick={e => {
            if (!dragged.current || e.detail === 0) { setBall(null); bringToFront(); }
          }}>
          <span id={`${titleId}-restore`} className="sr-only">{t.toolOptions.restoreBall}</span>
          <span className="shrink-0 text-indigo-200">{icon}</span>
          <span className="truncate">{typeof title === 'string' ? title : boxRef.current?.querySelector('h2')?.textContent || id}</span>
        </button>
      )}
    </>
  );
  return view?.document?.body ? createPortal(windowEl, view.document.body) : windowEl;
};
