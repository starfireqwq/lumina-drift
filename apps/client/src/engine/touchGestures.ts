export type TouchLongPressAction = 'radial' | 'eyedropper' | 'layerPick';
/** 'ignore' is the pre-v1.6 stylus-only switch; it now migrates to palmRejectionMode 'stylus-only'. */
export type TouchSingleFingerMode = 'draw' | 'pan' | 'ignore';
/**
 * off: every finger may paint. smart: a finger is ignored for painting within 650 ms of stylus
 * hover / contact, and large contacts (> 38 px) are treated as a resting palm once a stylus has been
 * used. stylus-only: single fingers never paint. Multi-finger gestures always keep working.
 */
export type PalmRejectionMode = 'off' | 'smart' | 'stylus-only';

/** What a quick tap with several fingers does (觸控手勢自訂) */
export type TouchTapAction =
  | 'none' | 'undo' | 'redo' | 'fullscreen' | 'fitView' | 'deselect'
  | 'layerAbove' | 'layerBelow' | 'eraser' | 'eyedropper' | 'grayscale';
export const TOUCH_TAP_ACTIONS: readonly TouchTapAction[] = [
  'none', 'undo', 'redo', 'fullscreen', 'fitView', 'deselect', 'layerAbove', 'layerBelow', 'eraser', 'eyedropper', 'grayscale',
];
export type TouchTapFingers = 'two' | 'three' | 'four' | 'five';
export const TOUCH_TAP_FINGERS: readonly TouchTapFingers[] = ['two', 'three', 'four', 'five'];
export type TouchTapActions = Record<TouchTapFingers, TouchTapAction>;
export const DEFAULT_TOUCH_TAP_ACTIONS: TouchTapActions = { two: 'undo', three: 'redo', four: 'fullscreen', five: 'none' };

export interface TouchGestureSettings {
  quickPinchToFit: boolean;
  fourFingerTapFullscreen: boolean;
  rapidUndoRedoHold: boolean;
  longPressAction: TouchLongPressAction;
  longPressDelayMs: number;
  threeFingerSwipeCopyPaste: boolean;
  threeFingerScrubClear: boolean;
  singleFingerMode: TouchSingleFingerMode;
  palmRejectionMode: PalmRejectionMode;
  /** 2–5 finger taps; fourFingerTapFullscreen mirrors tapActions.four === 'fullscreen' for older code */
  tapActions: TouchTapActions;
}

export const TOUCH_GESTURES_KEY = 'atelier_touch_gestures_v1';
export const MIN_LONG_PRESS_DELAY_MS = 250;
export const MAX_LONG_PRESS_DELAY_MS = 1000;
export const RAPID_UNDO_HOLD_DELAY_MS = 450;
export const RAPID_UNDO_REPEAT_MS = 140;

export const DEFAULT_TOUCH_GESTURE_SETTINGS: TouchGestureSettings = {
  quickPinchToFit: true,
  fourFingerTapFullscreen: true,
  rapidUndoRedoHold: true,
  longPressAction: 'radial',
  longPressDelayMs: 450,
  threeFingerSwipeCopyPaste: true,
  threeFingerScrubClear: true,
  singleFingerMode: 'draw',
  palmRejectionMode: 'smart',
  tapActions: { ...DEFAULT_TOUCH_TAP_ACTIONS },
};

const isTapAction = (v: unknown): v is TouchTapAction => TOUCH_TAP_ACTIONS.includes(v as TouchTapAction);

function normalizeTapActions(raw: unknown, fourFingerFullscreen: unknown): TouchTapActions {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<TouchTapFingers, unknown>>;
  const out = { ...DEFAULT_TOUCH_TAP_ACTIONS };
  // settings from before per-finger actions: only the four-finger switch existed
  if (!raw && fourFingerFullscreen === false) out.four = 'none';
  for (const key of TOUCH_TAP_FINGERS) if (isTapAction(src[key])) out[key] = src[key] as TouchTapAction;
  return out;
}

const clampDelay = (ms: unknown): number => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return DEFAULT_TOUCH_GESTURE_SETTINGS.longPressDelayMs;
  return Math.max(MIN_LONG_PRESS_DELAY_MS, Math.min(MAX_LONG_PRESS_DELAY_MS, Math.round(ms)));
};

const isLongPressAction = (v: unknown): v is TouchLongPressAction => v === 'radial' || v === 'eyedropper' || v === 'layerPick';
const isSingleFingerMode = (v: unknown): v is TouchSingleFingerMode => v === 'draw' || v === 'pan' || v === 'ignore';
const isPalmRejectionMode = (v: unknown): v is PalmRejectionMode => v === 'off' || v === 'smart' || v === 'stylus-only';

export function normalizeTouchGestureSettings(raw: Partial<TouchGestureSettings> | null | undefined): TouchGestureSettings {
  const s = raw ?? {};
  const tapActions = normalizeTapActions(s.tapActions, s.fourFingerTapFullscreen);
  // Pre-v1.6 "stylus only" lived in singleFingerMode: 'ignore'. It becomes palmRejectionMode
  // 'stylus-only' (single fingers still never paint) and the finger mode returns to 'draw'.
  const legacyStylusOnly = s.singleFingerMode === 'ignore';
  return {
    quickPinchToFit: typeof s.quickPinchToFit === 'boolean' ? s.quickPinchToFit : DEFAULT_TOUCH_GESTURE_SETTINGS.quickPinchToFit,
    fourFingerTapFullscreen: tapActions.four === 'fullscreen',
    tapActions,
    rapidUndoRedoHold: typeof s.rapidUndoRedoHold === 'boolean' ? s.rapidUndoRedoHold : DEFAULT_TOUCH_GESTURE_SETTINGS.rapidUndoRedoHold,
    longPressAction: isLongPressAction(s.longPressAction) ? s.longPressAction : DEFAULT_TOUCH_GESTURE_SETTINGS.longPressAction,
    longPressDelayMs: clampDelay(s.longPressDelayMs),
    threeFingerSwipeCopyPaste: typeof s.threeFingerSwipeCopyPaste === 'boolean' ? s.threeFingerSwipeCopyPaste : DEFAULT_TOUCH_GESTURE_SETTINGS.threeFingerSwipeCopyPaste,
    threeFingerScrubClear: typeof s.threeFingerScrubClear === 'boolean' ? s.threeFingerScrubClear : DEFAULT_TOUCH_GESTURE_SETTINGS.threeFingerScrubClear,
    singleFingerMode: legacyStylusOnly
      ? 'draw'
      : isSingleFingerMode(s.singleFingerMode) ? s.singleFingerMode : DEFAULT_TOUCH_GESTURE_SETTINGS.singleFingerMode,
    palmRejectionMode: legacyStylusOnly
      ? 'stylus-only'
      : isPalmRejectionMode(s.palmRejectionMode) ? s.palmRejectionMode : DEFAULT_TOUCH_GESTURE_SETTINGS.palmRejectionMode,
  };
}

// ---------- Smart palm rejection (v1.6.0 Phase 2.2) ----------

/** Stylus hover / contact keeps single-finger painting disabled for this long. */
export const PALM_STYLUS_WINDOW_MS = 650;
/** Touch contacts wider or taller than this (CSS px) are a resting palm or the side of the hand. */
export const PALM_LARGE_CONTACT_PX = 72;

export type PalmDecision = 'allow' | 'stylus-recent' | 'large-contact' | 'stylus-only';

export interface PalmPointerSample {
  pointerType: string;
  timeStamp: number;
  width?: number;
  height?: number;
  buttons?: number;
}

/**
 * Decides whether a single-finger touch may start painting. Pen events (hover, down, move, up)
 * feed `noteStylus`; touches are checked with `decide`. Callers keep multi-finger gestures on the
 * normal path: a 'stylus-recent' finger still counts toward 2/3/4-finger taps and pinches, while a
 * 'large-contact' palm should not join gestures at all.
 */
export class SmartPalmRejector {
  private lastStylusAt = Number.NEGATIVE_INFINITY;
  private stylusContact = false;
  private stylusUsed = false;
  private rejected = { stylusRecent: 0, largeContact: 0, stylusOnly: 0 };

  noteStylus(sample: Pick<PalmPointerSample, 'timeStamp' | 'buttons'>, phase: 'hover' | 'down' | 'move' | 'up' = 'move'): void {
    this.stylusUsed = true;
    if (Number.isFinite(sample.timeStamp)) this.lastStylusAt = Math.max(this.lastStylusAt, sample.timeStamp);
    if (phase === 'down') this.stylusContact = true;
    else if (phase === 'up') this.stylusContact = false;
    else if (phase === 'move' && sample.buttons !== undefined) this.stylusContact = (sample.buttons & 1) !== 0;
  }

  endContact(): void { this.stylusContact = false; }

  get hasSeenStylus(): boolean {
    return this.stylusUsed;
  }

  get stats(): Readonly<{ stylusRecent: number; largeContact: number; stylusOnly: number }> {
    return this.rejected;
  }

  /** Contact area (CSS px) larger than the palm threshold. */
  static isLargeContact(sample: Pick<PalmPointerSample, 'width' | 'height'>): boolean {
    const width = Number(sample.width) || 0;
    const height = Number(sample.height) || 0;
    return width > PALM_LARGE_CONTACT_PX || height > PALM_LARGE_CONTACT_PX;
  }

  decide(sample: PalmPointerSample, mode: PalmRejectionMode, now = sample.timeStamp): PalmDecision {
    if (sample.pointerType !== 'touch' || mode === 'off') return 'allow';
    if (mode === 'stylus-only') {
      this.rejected.stylusOnly++;
      return 'stylus-only';
    }
    // A pen resting on the glass blocks fingers; a lost pen-up stops counting after 2 s of silence.
    const sinceStylus = now - this.lastStylusAt;
    if ((this.stylusContact && sinceStylus <= 2000) || sinceStylus <= PALM_STYLUS_WINDOW_MS) {
      this.rejected.stylusRecent++;
      return 'stylus-recent';
    }
    if (this.stylusUsed && SmartPalmRejector.isLargeContact(sample)) {
      this.rejected.largeContact++;
      return 'large-contact';
    }
    return 'allow';
  }

  /** Only very large contacts are excluded from the gesture count. Recent pen activity alone never excludes a finger. */
  isPalm(sample: PalmPointerSample, mode: PalmRejectionMode): boolean {
    const palm = sample.pointerType === 'touch' && mode !== 'off' && (mode === 'stylus-only' || this.stylusUsed) && SmartPalmRejector.isLargeContact(sample);
    if (palm) this.rejected.largeContact++;
    return palm;
  }

  reset(): void {
    this.lastStylusAt = Number.NEGATIVE_INFINITY;
    this.stylusContact = false;
    this.stylusUsed = false;
    this.rejected = { stylusRecent: 0, largeContact: 0, stylusOnly: 0 };
  }
}

/** One rejector per page: stylus activity anywhere on the canvas arms it for every finger. */
export const palmRejector = new SmartPalmRejector();

function readStoredSettings(): TouchGestureSettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TOUCH_GESTURES_KEY) : null;
    if (!raw) return { ...DEFAULT_TOUCH_GESTURE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<TouchGestureSettings>;
    return normalizeTouchGestureSettings(parsed);
  } catch {
    return { ...DEFAULT_TOUCH_GESTURE_SETTINGS };
  }
}

function writeStoredSettings(settings: TouchGestureSettings) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TOUCH_GESTURES_KEY, JSON.stringify(settings));
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

let currentSettings: TouchGestureSettings = readStoredSettings();
const settingsListeners = new Set<() => void>();

export const getTouchGestureSettings = (): TouchGestureSettings => currentSettings;

export function updateTouchGestureSettings(patch: Partial<TouchGestureSettings>): TouchGestureSettings {
  const next = normalizeTouchGestureSettings({ ...currentSettings, ...patch });
  const changed = (Object.keys(next) as Array<keyof TouchGestureSettings>).some((k) => JSON.stringify(next[k]) !== JSON.stringify(currentSettings[k]));
  if (!changed) return currentSettings;
  currentSettings = next;
  writeStoredSettings(next);
  settingsListeners.forEach((listener) => listener());
  return currentSettings;
}

export function resetTouchGestureSettings(): TouchGestureSettings {
  currentSettings = { ...DEFAULT_TOUCH_GESTURE_SETTINGS };
  writeStoredSettings(currentSettings);
  settingsListeners.forEach((listener) => listener());
  return currentSettings;
}

export function subscribeTouchGestureSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

// ---------- Canvas Fullscreen (4-finger tap UI chrome toggle) ----------
let canvasFullscreen = false;
const fullscreenListeners = new Set<() => void>();

export const getCanvasFullscreen = (): boolean => canvasFullscreen;

export function setCanvasFullscreen(next: boolean): boolean {
  const normalized = Boolean(next);
  if (normalized === canvasFullscreen) return canvasFullscreen;
  canvasFullscreen = normalized;
  fullscreenListeners.forEach((listener) => listener());
  return canvasFullscreen;
}

export function toggleCanvasFullscreen(): boolean {
  return setCanvasFullscreen(!canvasFullscreen);
}

export function subscribeCanvasFullscreen(listener: () => void): () => void {
  fullscreenListeners.add(listener);
  return () => {
    fullscreenListeners.delete(listener);
  };
}

// ---------- Pure Gesture Detection Helpers ----------

export interface Point2D {
  x: number;
  y: number;
}

export interface PinchSample {
  dist: number;
  time: number;
}

/**
 * Tracks a two-finger pinch gesture to detect a quick inward pinch-to-fit.
 * Uses recent and overall pinch speeds to account for uneven PointerEvent sampling.
 */
export class QuickPinchTracker {
  private readonly startDist: number;
  private readonly startTime: number;
  private readonly samples: PinchSample[] = [];
  private minDist: number;
  private maxDist: number;

  static readonly WINDOW_MS = 90;
  // An everyday zoom out closes a third of the spread in about 0.3 s; a snap closes half in under 0.25 s
  static readonly MAX_DURATION_MS = 260;
  static readonly MIN_START_DIST = 90;
  static readonly MAX_END_RATIO = 0.55;
  static readonly MIN_TRAVEL_PX = 64;
  static readonly SPEED_THRESHOLD = -2.2; // normalized spread per second

  constructor(initialDist: number, now: number) {
    this.startDist = Math.max(1, initialDist);
    this.startTime = now;
    this.minDist = this.startDist;
    this.maxDist = this.startDist;
    this.samples.push({ dist: this.startDist, time: now });
  }

  record(dist: number, now: number): void {
    const safeDist = Math.max(0, dist);
    if (safeDist < this.minDist) this.minDist = safeDist;
    if (safeDist > this.maxDist) this.maxDist = safeDist;
    this.samples.push({ dist: safeDist, time: now });
    const cutoff = now - QuickPinchTracker.WINDOW_MS * 2;
    while (this.samples.length > 4 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }
  }

  /**
   * Evaluates on finger release whether this pinch was a deliberate quick inward snap.
   * Returns true if the fingers closed rapidly inward without zooming outward first.
   */
  shouldFitOnRelease(now: number): boolean {
    if (this.startDist < QuickPinchTracker.MIN_START_DIST) return false;
    const totalDuration = now - this.startTime;
    if (totalDuration <= 0 || totalDuration > QuickPinchTracker.MAX_DURATION_MS) return false;
    // Reject gestures that expanded noticeably before closing (user was zooming in then adjusting).
    if (this.maxDist > this.startDist * 1.18) return false;
    const last = this.samples[this.samples.length - 1];
    if (!last) return false;
    const ratio = last.dist / this.startDist;
    if (ratio > QuickPinchTracker.MAX_END_RATIO || this.startDist - last.dist < QuickPinchTracker.MIN_TRAVEL_PX) return false;

    // Pick a reference sample ~40-90ms before the final sample to measure closing speed.
    let ref = this.samples[0];
    for (let i = this.samples.length - 2; i >= 0; i--) {
      if (last.time - this.samples[i].time >= 28) {
        ref = this.samples[i];
        break;
      }
    }
    const dtSec = Math.max(0.016, (last.time - ref.time) / 1000);
    const recentSpeed = ((last.dist - ref.dist) / this.startDist) / dtSec;
    const avgSpeed = ((last.dist - this.startDist) / this.startDist) / Math.max(0.03, totalDuration / 1000);
    // Fast all the way, and still closing as the fingers lift
    return avgSpeed <= QuickPinchTracker.SPEED_THRESHOLD && recentSpeed <= QuickPinchTracker.SPEED_THRESHOLD * 0.5;
  }
}

export interface ThreeFingerSwipeResult {
  triggered: boolean;
  centroid: Point2D;
}

/**
 * Detects a 3-finger swipe down gesture to open the Copy & Paste menu.
 * Requires all 3 active fingers to move decisively downward (`>= 42px` each, average `>= 68px`,
 * and clearly vertical rather than horizontal scrub).
 */
export function detectThreeFingerSwipeDown(
  starts: ReadonlyMap<number, Point2D>,
  currents: ReadonlyMap<number, Point2D>,
): ThreeFingerSwipeResult {
  if (currents.size !== 3) {
    return { triggered: false, centroid: { x: 0, y: 0 } };
  }
  let sumDx = 0;
  let sumDy = 0;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const [id, cur] of currents.entries()) {
    const start = starts.get(id);
    if (!start) return { triggered: false, centroid: { x: 0, y: 0 } };
    const dx = cur.x - start.x;
    const dy = cur.y - start.y;
    if (dy < 42) return { triggered: false, centroid: { x: 0, y: 0 } };
    sumDx += dx;
    sumDy += dy;
    sumX += cur.x;
    sumY += cur.y;
    count++;
  }
  if (count !== 3) return { triggered: false, centroid: { x: 0, y: 0 } };
  const avgDx = sumDx / 3;
  const avgDy = sumDy / 3;
  const triggered = avgDy >= 68 && avgDy > Math.abs(avgDx) * 1.45;
  return {
    triggered,
    centroid: { x: sumX / 3, y: sumY / 3 },
  };
}

const SCRUB_MIN_SEGMENT_PX = 32;
const SCRUB_MAX_DURATION_MS = 1400;

type ScrubTrace = {
  pointerIds: number[];
  startTime: number;
  startY: number;
  last: Point2D;
  horizontalTravel: number;
  verticalTravel: number;
  direction: -1 | 0 | 1;
  extremeX: number;
  reversals: number;
};

export class ThreeFingerScrubDetector {
  private trace: ScrubTrace | null = null;
  private triggered = false;

  reset(): void {
    this.trace = null;
    this.triggered = false;
  }

  record(currents: ReadonlyMap<number, Point2D>, now: number): boolean {
    if (this.triggered) return true;
    if (currents.size !== 3 || !Number.isFinite(now)) {
      this.trace = null;
      return false;
    }

    let sumX = 0;
    let sumY = 0;
    for (const { x, y } of currents.values()) {
      sumX += x;
      sumY += y;
    }
    const centroid = { x: sumX / 3, y: sumY / 3 };
    if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y)) {
      this.trace = null;
      return false;
    }

    const trace = this.trace;
    if (!trace || !trace.pointerIds.every(id => currents.has(id)) || now < trace.startTime) {
      this.trace = {
        pointerIds: [...currents.keys()],
        startTime: now,
        startY: centroid.y,
        last: centroid,
        horizontalTravel: 0,
        verticalTravel: 0,
        direction: 0,
        extremeX: centroid.x,
        reversals: 0,
      };
      return false;
    }
    if (now - trace.startTime > SCRUB_MAX_DURATION_MS) return false;

    trace.horizontalTravel += Math.abs(centroid.x - trace.last.x);
    trace.verticalTravel += Math.abs(centroid.y - trace.last.y);
    trace.last = centroid;

    // Confirm each new direction only after moving a full segment from the last extreme.
    const fromExtreme = centroid.x - trace.extremeX;
    if (trace.direction !== 0 && fromExtreme * trace.direction > 0) {
      trace.extremeX = centroid.x;
    } else if (Math.abs(fromExtreme) >= SCRUB_MIN_SEGMENT_PX) {
      if (trace.direction !== 0) trace.reversals++;
      trace.direction = fromExtreme > 0 ? 1 : -1;
      trace.extremeX = centroid.x;
    }

    this.triggered = trace.reversals >= 2
      && trace.horizontalTravel >= 110
      && trace.horizontalTravel >= Math.max(90, trace.verticalTravel * 1.6)
      && Math.abs(centroid.y - trace.startY) < 90;
    return this.triggered;
  }
}

export type MultiFingerTapAction = 'undo' | 'redo' | 'fullscreen' | null;

const FINGER_KEYS: Record<number, TouchTapFingers> = { 2: 'two', 3: 'three', 4: 'four', 5: 'five' };

/** How many fingers made a clean tap (2–5), or null when it was a pinch, swipe, hold or too slow */
export function multiFingerTapCount(params: {
  maxPointers: number;
  hasMoved: boolean;
  durationMs: number;
  cancelled: boolean;
  rapidTriggered: boolean;
  swipeTriggered: boolean;
  quickPinchTriggered: boolean;
}): TouchTapFingers | null {
  const { maxPointers, hasMoved, durationMs, cancelled, rapidTriggered, swipeTriggered, quickPinchTriggered } = params;
  if (cancelled || hasMoved || rapidTriggered || swipeTriggered || quickPinchTriggered) return null;
  if (durationMs >= (maxPointers >= 4 ? 550 : 500)) return null;
  return FINGER_KEYS[Math.min(5, maxPointers)] ?? null;
}

/** The action set for a tap of that many fingers */
export function touchTapAction(fingers: TouchTapFingers | null, settings: Pick<TouchGestureSettings, 'tapActions'>): TouchTapAction {
  return fingers ? settings.tapActions[fingers] : 'none';
}

export function classifyMultiFingerTap(params: {
  maxPointers: number;
  hasMoved: boolean;
  durationMs: number;
  cancelled: boolean;
  rapidTriggered: boolean;
  swipeTriggered: boolean;
  quickPinchTriggered: boolean;
  fourFingerFullscreenEnabled: boolean;
}): MultiFingerTapAction {
  const {
    maxPointers,
    hasMoved,
    durationMs,
    cancelled,
    rapidTriggered,
    swipeTriggered,
    quickPinchTriggered,
    fourFingerFullscreenEnabled,
  } = params;
  if (cancelled || hasMoved || rapidTriggered || swipeTriggered || quickPinchTriggered) return null;
  const maxDuration = maxPointers >= 4 ? 550 : 500;
  if (durationMs >= maxDuration) return null;
  if (maxPointers === 2) return 'undo';
  if (maxPointers === 3) return 'redo';
  if (maxPointers >= 4 && fourFingerFullscreenEnabled) return 'fullscreen';
  return null;
}

/**
 * Computes screen coordinates for the floating Eyedropper Loupe lifted above the finger
 * so the user's fingertip never covers the sampled color ring.
 */
export function computeLoupePosition(
  clientX: number,
  clientY: number,
  viewportW: number,
  viewportH: number,
  liftPx = 64,
  radiusPx = 46,
): Point2D {
  const pad = radiusPx + 10;
  const x = Math.max(pad, Math.min(Math.max(pad, viewportW - pad), clientX));
  const preferredY = clientY - liftPx;
  const y = preferredY < pad
    ? Math.min(Math.max(pad, viewportH - pad), clientY + liftPx)
    : Math.min(Math.max(pad, viewportH - pad), preferredY);
  return { x, y };
}
