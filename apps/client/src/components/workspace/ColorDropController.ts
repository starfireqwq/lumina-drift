import { screenToClient } from './panelPopout';

/**
 * v1.6.0 Phase 2.3 — ColorDrop: drag the current color from the color ball onto the canvas.
 *
 * - Release over the canvas: fills the region under the finger with the bucket tolerance.
 * - Hold still for more than 350 ms without releasing: live fill preview plus a threshold bar
 *   (0–100%) at the top; sliding left / right changes the tolerance, the fill point stays where
 *   the finger rested. Releasing commits one undo step and syncs the room like the paint bucket.
 * - A tap without movement stays a normal tap (opens the color sheet / picker).
 *
 * The controller holds no DOM or PixiJS state: the workspace provides a {@link ColorDropHost}.
 */

export const COLOR_DROP_HOLD_MS = 350;
/** Movement allowed while holding still for the threshold mode. */
export const COLOR_DROP_HOLD_SLOP_PX = 8;
/** Movement from the color ball before a press becomes a drag (below it the press is a tap). */
export const COLOR_DROP_DRAG_START_PX = 6;
/** Horizontal travel for the whole 0–100% threshold range. */
export const COLOR_DROP_THRESHOLD_TRACK_PX = 240;
/** Bucket tolerance uses an RGBA distance of 0–255. */
export const MAX_FILL_TOLERANCE = 255;

export const percentToTolerance = (percent: number): number =>
  Math.round(Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0)) / 100 * MAX_FILL_TOLERANCE);

export const toleranceToPercent = (tolerance: number): number =>
  Math.round(Math.max(0, Math.min(MAX_FILL_TOLERANCE, Number.isFinite(tolerance) ? tolerance : 0)) / MAX_FILL_TOLERANCE * 100);

/** Threshold after sliding `dx` pixels from where threshold mode started. */
export function thresholdFromDrag(startPercent: number, dx: number, trackPx = COLOR_DROP_THRESHOLD_TRACK_PX): number {
  const next = startPercent + (dx / Math.max(1, trackPx)) * 100;
  return Math.round(Math.max(0, Math.min(100, next)));
}

export type ColorDropPhase = 'idle' | 'armed' | 'dragging' | 'threshold';

export interface ColorDropState {
  phase: ColorDropPhase;
  color: string;
  /** Pointer position (client px) */
  x: number;
  y: number;
  /** Fill point (client px): follows the pointer while dragging, fixed in threshold mode */
  dropX: number;
  dropY: number;
  overCanvas: boolean;
  thresholdPercent: number;
  pointerId: number | null;
}

export interface ColorDropHost {
  isOverCanvas(clientX: number, clientY: number): boolean;
  /** Live preview of the region a fill at this point and tolerance would cover (local only). */
  preview(clientX: number, clientY: number, tolerance: number, color: string): void;
  clearPreview(committing?: boolean): void;
  /** Fill for real: one undo step, synced to the room. */
  commit(clientX: number, clientY: number, tolerance: number, color: string): void;
}

export type ColorDropResult = 'tap' | 'committed' | 'canceled';

/** A dropped colour whose fill area is still being worked out (shown as a ripple at the drop point) */
export interface ColorDropPendingFill {
  id: number;
  x: number;
  y: number;
  color: string;
}

interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

const IDLE: ColorDropState = Object.freeze({
  phase: 'idle', color: '#000000', x: 0, y: 0, dropX: 0, dropY: 0, overCanvas: false, thresholdPercent: 0, pointerId: null,
}) as ColorDropState;

export class ColorDropController {
  private state: ColorDropState = IDLE;
  private readonly listeners = new Set<() => void>();
  private startX = 0;
  private startY = 0;
  private restX = 0;
  private restY = 0;
  private holdTimer: unknown = null;
  private thresholdStartX = 0;
  private thresholdStartPercent = 0;
  private readonly timers: Timers;

  constructor(
    private readonly host: ColorDropHost,
    private readonly options: { holdMs?: number; trackPx?: () => number; timers?: Timers } = {},
  ) {
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
  }

  getState = (): ColorDropState => this.state;

  private fills: readonly ColorDropPendingFill[] = [];
  private fillSeq = 0;
  getPendingFills = (): readonly ColorDropPendingFill[] => this.fills;

  /** Shows a ripple while a fill or preview is being prepared, until its first frame or cancellation. */
  beginFill(x: number, y: number, color: string): () => void {
    const id = ++this.fillSeq;
    this.fills = [...this.fills, { id, x, y, color }];
    this.listeners.forEach((listener) => listener());
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.fills = this.fills.filter((f) => f.id !== id);
      this.listeners.forEach((listener) => listener());
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get active(): boolean {
    return this.state.phase === 'dragging' || this.state.phase === 'threshold';
  }

  private setState(patch: Partial<ColorDropState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private clearHold() {
    if (this.holdTimer !== null) this.timers.clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private armHold() {
    this.clearHold();
    this.restX = this.state.x;
    this.restY = this.state.y;
    if (!this.state.overCanvas) return;
    this.holdTimer = this.timers.setTimeout(() => {
      this.holdTimer = null;
      if (this.state.phase !== 'dragging' || !this.state.overCanvas) return;
      this.thresholdStartX = this.state.x;
      this.thresholdStartPercent = this.state.thresholdPercent;
      this.setState({ phase: 'threshold', dropX: this.state.x, dropY: this.state.y });
      this.host.preview(this.state.dropX, this.state.dropY, percentToTolerance(this.state.thresholdPercent), this.state.color);
    }, this.options.holdMs ?? COLOR_DROP_HOLD_MS);
  }

  /** Press on the color ball. `initialPercent` usually mirrors the bucket tolerance. */
  arm(pointerId: number, clientX: number, clientY: number, color: string, initialPercent: number): void {
    if (this.state.phase === 'threshold') this.host.clearPreview();
    this.reset();
    this.startX = clientX;
    this.startY = clientY;
    this.setState({
      phase: 'armed', color, x: clientX, y: clientY, dropX: clientX, dropY: clientY, overCanvas: false,
      thresholdPercent: Math.round(Math.max(0, Math.min(100, initialPercent))), pointerId,
    });
  }

  move(pointerId: number, clientX: number, clientY: number): void {
    const s = this.state;
    if (s.phase === 'idle' || s.pointerId !== pointerId) return;
    if (s.phase === 'armed') {
      if (Math.hypot(clientX - this.startX, clientY - this.startY) < COLOR_DROP_DRAG_START_PX) return;
      const overCanvas = this.host.isOverCanvas(clientX, clientY);
      this.setState({ phase: 'dragging', x: clientX, y: clientY, dropX: clientX, dropY: clientY, overCanvas });
      this.armHold();
      return;
    }
    if (s.phase === 'dragging') {
      const overCanvas = this.host.isOverCanvas(clientX, clientY);
      const movedFromRest = Math.hypot(clientX - this.restX, clientY - this.restY) > COLOR_DROP_HOLD_SLOP_PX;
      const enteredCanvas = overCanvas !== s.overCanvas;
      this.setState({ x: clientX, y: clientY, dropX: clientX, dropY: clientY, overCanvas });
      if (movedFromRest || enteredCanvas) this.armHold();
      return;
    }
    // Threshold mode: horizontal travel changes the tolerance, the fill point stays put.
    const trackPx = this.options.trackPx?.() ?? COLOR_DROP_THRESHOLD_TRACK_PX;
    const percent = thresholdFromDrag(this.thresholdStartPercent, clientX - this.thresholdStartX, trackPx);
    const changed = percent !== s.thresholdPercent;
    this.setState({ x: clientX, y: clientY, thresholdPercent: percent });
    if (changed) this.host.preview(s.dropX, s.dropY, percentToTolerance(percent), s.color);
  }

  release(pointerId: number, clientX: number, clientY: number): ColorDropResult {
    const s = this.state;
    if (s.phase === 'idle' || s.pointerId !== pointerId) return 'canceled';
    if (s.phase === 'armed') {
      this.reset();
      return 'tap';
    }
    if (s.phase === 'dragging') this.move(pointerId, clientX, clientY);
    const now = this.state;
    const tolerance = percentToTolerance(now.thresholdPercent);
    const commit = now.phase === 'threshold' || now.overCanvas;
    this.host.clearPreview(commit);
    if (commit) this.host.commit(now.dropX, now.dropY, tolerance, now.color);
    this.reset();
    return commit ? 'committed' : 'canceled';
  }

  cancel(): void {
    if (this.state.phase === 'threshold') this.host.clearPreview();
    this.reset();
  }

  private reset() {
    this.clearHold();
    if (this.state !== IDLE) {
      this.state = IDLE;
      this.listeners.forEach((listener) => listener());
    }
  }
}

// ---------- Workspace registration and source helper ----------

let activeController: ColorDropController | null = null;
let activeToleranceReader: (() => number) | null = null;
const registryListeners = new Set<() => void>();

/** CanvasWorkspace registers its controller (and the live bucket tolerance) while it is mounted. */
export function registerColorDropController(controller: ColorDropController | null, readTolerance?: () => number): () => void {
  activeController = controller;
  activeToleranceReader = readTolerance ?? null;
  registryListeners.forEach((listener) => listener());
  return () => {
    if (activeController === controller) {
      activeController = null;
      activeToleranceReader = null;
      registryListeners.forEach((listener) => listener());
    }
  };
}

export const getColorDropController = (): ColorDropController | null => activeController;

export function subscribeColorDropRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/**
 * Starts ColorDrop from a pointerdown on a color ball. Returns false when no canvas is mounted
 * (the caller keeps its normal click behaviour). `onTap` runs for a press released without moving.
 */
export function startColorDrop(event: PointerEvent, color: string, options: { onTap?: () => void; source?: Element | null } = {}): boolean {
  const controller = activeController;
  if (!controller || typeof window === 'undefined') return false;
  if (event.pointerType === 'mouse' && event.button !== 0) return false;
  // 獨立視窗: a colour ball in a panel window drags onto the canvas too. Its pointer events keep going
  // to that window (the press started there), so they are followed there and placed in the app window
  // by their screen position.
  const sourceView = (options.source as Element | null | undefined)?.ownerDocument?.defaultView as (Window & typeof globalThis) | null | undefined;
  const fromPanelWindow = Boolean(sourceView && sourceView !== window);
  const win = fromPanelWindow ? sourceView! : window;
  const toApp = (e: PointerEvent) => (fromPanelWindow ? screenToClient(e.screenX, e.screenY) : { x: e.clientX, y: e.clientY });
  const pointerId = event.pointerId;
  const initialPercent = toleranceToPercent(activeToleranceReader?.() ?? 32);
  const at = toApp(event);
  controller.arm(pointerId, at.x, at.y, color, initialPercent);
  try {
    (options.source as Element & { setPointerCapture?: (id: number) => void } | null)?.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic events cannot be captured; window listeners still track the drag.
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (controller.active) e.preventDefault();
    const p = toApp(e);
    controller.move(pointerId, p.x, p.y);
  };
  const finish = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    win.removeEventListener('pointermove', onMove, true);
    win.removeEventListener('pointerup', finish, true);
    win.removeEventListener('pointercancel', finish, true);
    if (e.type === 'pointercancel') {
      controller.cancel();
      return;
    }
    const p = toApp(e);
    const result = controller.release(pointerId, p.x, p.y);
    if (result === 'tap') {
      options.onTap?.();
      return;
    }
    // Dropped on the canvas from a panel window: the app window takes the focus back for the next stroke
    if (fromPanelWindow && result === 'committed') window.focus();
    // A drag ends with a click on the captured color ball: it must not open the color sheet.
    const swallow = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
      win.removeEventListener('click', swallow, true);
    };
    win.addEventListener('click', swallow, true);
    setTimeout(() => win.removeEventListener('click', swallow, true), 400);
  };
  win.addEventListener('pointermove', onMove, true);
  win.addEventListener('pointerup', finish, true);
  win.addEventListener('pointercancel', finish, true);
  return true;
}
