import {
  DEFAULT_MOUSE_LIVE_TAPER,
  DEFAULT_TOUCH_LIVE_TAPER,
  normalizeDeviceLiveTaper,
  normalizeStrokeEndingStyle,
  type DeviceLiveTaperConfig,
  type StrokeEndingStyle,
} from '@atelier/shared';
import { QUICK_SHAPE_KINDS, quickShapeToleranceFor, type QuickShapeKind, type QuickShapeRecognizeOptions } from './quickShape';
export const STROKE_ENDING_STYLE_KEY = 'atelier_stroke_ending_style_v3';
export const MOUSE_LIVE_TAPER_KEY = 'atelier_mouse_live_taper_v3';
export const TOUCH_LIVE_TAPER_KEY = 'atelier_touch_live_taper_v3';
export const SHOW_BRUSH_CROSSHAIR_KEY = 'atelier_show_brush_crosshair';
export const TOUCH_SIMULATED_PRESSURE_KEY = 'atelier_touch_simulated_pressure';
export const MOUSE_SIMULATED_PRESSURE_KEY = 'atelier_mouse_simulated_pressure';
export const PRESSURE_TOUCH_AS_STYLUS_KEY = 'atelier_pressure_touch_as_stylus';
export const SIMULATED_PRESSURE_SETTINGS_KEY = 'atelier_simulated_pressure_settings';
export const DESKTOP_POPUP_PALETTE_ENABLED_KEY = 'atelier_desktop_popup_palette_enabled';
export const DESKTOP_POPUP_PALETTE_TRIGGER_KEY = 'atelier_desktop_popup_palette_trigger';
export const SPRING_TOOL_KEYS_KEY = 'atelier_spring_tool_keys';
export const QUICK_SHAPE_ENABLED_KEY = 'atelier_quick_shape_enabled';
export const QUICK_SHAPE_DELAY_MS_KEY = 'atelier_quick_shape_delay_ms';
export const QUICK_SHAPE_MIN_DELAY_MS = 180;
export const QUICK_SHAPE_MAX_DELAY_MS = 1500;
export const QUICK_SHAPE_DEFAULT_DELAY_MS = 450;

export type DesktopPopupPaletteTrigger = 'right-click' | 'pen-side-button' | 'shortcut-only';

export type SimulatedPressureCurvePreset = 'natural' | 'linear' | 'soft' | 'crisp' | 's-curve';

export interface SimulatedPressureSettings {
  intensity: number;
  leadInLength: number;
  leadOutLength: number;
  minPressure: number;
  maxPressure: number;
  smoothing: number;
  curvePreset: SimulatedPressureCurvePreset;
}

export const DEFAULT_SIMULATED_PRESSURE_SETTINGS: Readonly<SimulatedPressureSettings> = Object.freeze({
  intensity: 1,
  leadInLength: 26,
  leadOutLength: 28,
  minPressure: 0.5,
  maxPressure: 1,
  smoothing: 0.45,
  curvePreset: 'natural',
});

/** Range up to 1.8.6: brushes thin and fade with pressure at once, so quick lines were all but invisible */
const OLD_DEFAULT_RANGE = { minPressure: 0.24, maxPressure: 0.92 };
/** Lines begin at a fine point, however firm their quick parts are */
const ENTRY_PRESSURE = 0.24;

type PointerLike = {
  clientX: number;
  clientY: number;
  timeStamp: number;
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const smoothstep = (t: number) => t * t * (3 - 2 * t);

export function normalizeSimulatedPressureSettings(settings: Partial<SimulatedPressureSettings> = {}): SimulatedPressureSettings {
  const number = (key: Exclude<keyof SimulatedPressureSettings, 'curvePreset'>, low: number, high: number) => {
    const value = settings[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? clamp(value, low, high) : DEFAULT_SIMULATED_PRESSURE_SETTINGS[key];
  };
  const maxPressure = number('maxPressure', 0.15, 1);
  const preset = settings.curvePreset;
  return {
    intensity: number('intensity', 0, 1),
    leadInLength: number('leadInLength', 0, 120),
    leadOutLength: number('leadOutLength', 0, 120),
    minPressure: Math.min(number('minPressure', 0.05, 0.9), maxPressure - 0.05),
    maxPressure,
    smoothing: number('smoothing', 0, 1),
    curvePreset: preset === 'linear' || preset === 'soft' || preset === 'crisp' || preset === 's-curve' ? preset : 'natural',
  };
}

export function evaluateSimulatedPressureCurve(t: number, preset: SimulatedPressureCurvePreset): number {
  const speed = clamp(t, 0, 1);
  switch (preset) {
    case 'linear': return speed;
    case 'soft': return Math.pow(speed, 1.5);
    case 'crisp': return Math.pow(speed, 0.55);
    case 's-curve': return smoothstep(speed);
    default: return Math.pow(speed, 0.85);
  }
}

function readPreference(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    // Storage may be unavailable in restricted or headless contexts.
    return null;
  }
}

function writePreference(key: string, value: string) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or security restrictions.
  }
}

function readBooleanPreference(key: string, defaultValue: boolean): boolean {
  const raw = readPreference(key);
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return defaultValue;
}

function readSimulatedPressureSettings(): Readonly<SimulatedPressureSettings> {
  try {
    const saved = JSON.parse(readPreference(SIMULATED_PRESSURE_SETTINGS_KEY) ?? 'null');
    if (saved && typeof saved === 'object') {
      // All settings are saved together, so an untouched range still holds the old defaults
      if (saved.minPressure === OLD_DEFAULT_RANGE.minPressure && saved.maxPressure === OLD_DEFAULT_RANGE.maxPressure) {
        delete saved.minPressure;
        delete saved.maxPressure;
      }
      return Object.freeze(normalizeSimulatedPressureSettings(saved));
    }
  } catch {
    // A malformed saved setting falls back to the defaults.
  }
  return DEFAULT_SIMULATED_PRESSURE_SETTINGS;
}

function writeBooleanPreference(key: string, value: boolean) {
  writePreference(key, value ? '1' : '0');
}

function isDesktopPopupPaletteTrigger(value: unknown): value is DesktopPopupPaletteTrigger {
  return value === 'right-click' || value === 'pen-side-button' || value === 'shortcut-only';
}

function normalizeQuickShapeDelay(value: number) {
  return Number.isNaN(value)
    ? QUICK_SHAPE_DEFAULT_DELAY_MS
    : Math.round(clamp(value, QUICK_SHAPE_MIN_DELAY_MS, QUICK_SHAPE_MAX_DELAY_MS));
}

let showBrushCrosshair = readBooleanPreference(SHOW_BRUSH_CROSSHAIR_KEY, true);
let touchSimulatedPressure = readBooleanPreference(TOUCH_SIMULATED_PRESSURE_KEY, false);
let mouseSimulatedPressure = readBooleanPreference(MOUSE_SIMULATED_PRESSURE_KEY, false);
let pressureTouchAsStylus = readBooleanPreference(PRESSURE_TOUCH_AS_STYLUS_KEY, false);
let simulatedPressureSettings = readSimulatedPressureSettings();
let desktopPopupPaletteEnabled = readBooleanPreference(DESKTOP_POPUP_PALETTE_ENABLED_KEY, true);
const savedPopupPaletteTrigger = readPreference(DESKTOP_POPUP_PALETTE_TRIGGER_KEY);
let desktopPopupPaletteTrigger: DesktopPopupPaletteTrigger = isDesktopPopupPaletteTrigger(savedPopupPaletteTrigger)
  ? savedPopupPaletteTrigger
  : 'right-click';

const crosshairListeners = new Set<() => void>();
const touchPressureListeners = new Set<() => void>();
const mousePressureListeners = new Set<() => void>();
const pressureTouchAsStylusListeners = new Set<() => void>();
const simulatedPressureSettingsListeners = new Set<() => void>();
const desktopPopupPaletteEnabledListeners = new Set<() => void>();
const desktopPopupPaletteTriggerListeners = new Set<() => void>();
let quickShapeEnabled = readBooleanPreference(QUICK_SHAPE_ENABLED_KEY, true);
const savedQuickShapeDelay = readPreference(QUICK_SHAPE_DELAY_MS_KEY);
let quickShapeDelayMs = normalizeQuickShapeDelay(savedQuickShapeDelay?.trim() ? Number(savedQuickShapeDelay) : NaN);
const quickShapeEnabledListeners = new Set<() => void>();
const quickShapeDelayListeners = new Set<() => void>();

export const getQuickShapeEnabled = () => quickShapeEnabled;

export function setQuickShapeEnabled(next: boolean): void {
  const normalized = Boolean(next);
  if (normalized === quickShapeEnabled) return;
  quickShapeEnabled = normalized;
  writeBooleanPreference(QUICK_SHAPE_ENABLED_KEY, normalized);
  quickShapeEnabledListeners.forEach(listener => listener());
}

export function subscribeQuickShapeEnabled(listener: () => void): () => void {
  quickShapeEnabledListeners.add(listener);
  return () => { quickShapeEnabledListeners.delete(listener); };
}

export const getQuickShapeDelayMs = () => quickShapeDelayMs;

export function setQuickShapeDelayMs(next: number): void {
  const normalized = normalizeQuickShapeDelay(next);
  if (normalized === quickShapeDelayMs) return;
  quickShapeDelayMs = normalized;
  writePreference(QUICK_SHAPE_DELAY_MS_KEY, String(normalized));
  quickShapeDelayListeners.forEach(listener => listener());
}

export function subscribeQuickShapeDelayMs(listener: () => void): () => void {
  quickShapeDelayListeners.add(listener);
  return () => { quickShapeDelayListeners.delete(listener); };
}

/* ---------- 停筆變形: which shapes, how forgiving, and editing after the pen lifts ---------- */

export const QUICK_SHAPE_OPTIONS_KEY = 'atelier_quick_shape_options_v1';

export interface QuickShapeOptions {
  /** Kinds the recogniser and the candidate bar leave out */
  disabledKinds: QuickShapeKind[];
  /** 0 strict … 100 forgiving; 50 is the tuned default */
  sensitivity: number;
  /** Keep the shape editable (frame, nodes, candidate bar) after the pen lifts */
  editAfterLift: boolean;
}

export const DEFAULT_QUICK_SHAPE_OPTIONS: Readonly<QuickShapeOptions> = Object.freeze({
  disabledKinds: [], sensitivity: 50, editAfterLift: true,
});

export function normalizeQuickShapeOptions(value: unknown): QuickShapeOptions {
  const raw = value && typeof value === 'object' ? value as Partial<QuickShapeOptions> : {};
  const disabled = Array.isArray(raw.disabledKinds)
    ? raw.disabledKinds.filter((k): k is QuickShapeKind => (QUICK_SHAPE_KINDS as readonly string[]).includes(k as string))
    : [];
  const sensitivity = Number(raw.sensitivity);
  return {
    disabledKinds: [...new Set(disabled)],
    sensitivity: Number.isFinite(sensitivity) ? Math.round(clamp(sensitivity, 0, 100)) : DEFAULT_QUICK_SHAPE_OPTIONS.sensitivity,
    editAfterLift: typeof raw.editAfterLift === 'boolean' ? raw.editAfterLift : DEFAULT_QUICK_SHAPE_OPTIONS.editAfterLift,
  };
}

let quickShapeOptions: Readonly<QuickShapeOptions> = (() => {
  try {
    return Object.freeze(normalizeQuickShapeOptions(JSON.parse(readPreference(QUICK_SHAPE_OPTIONS_KEY) ?? 'null')));
  } catch {
    return DEFAULT_QUICK_SHAPE_OPTIONS;
  }
})();
const quickShapeOptionsListeners = new Set<() => void>();

export const getQuickShapeOptions = () => quickShapeOptions;

export function setQuickShapeOptions(patch: Partial<QuickShapeOptions>): void {
  const next = normalizeQuickShapeOptions({ ...quickShapeOptions, ...patch });
  if (JSON.stringify(next) === JSON.stringify(quickShapeOptions)) return;
  quickShapeOptions = Object.freeze(next);
  writePreference(QUICK_SHAPE_OPTIONS_KEY, JSON.stringify(next));
  quickShapeOptionsListeners.forEach(listener => listener());
}

export function subscribeQuickShapeOptions(listener: () => void): () => void {
  quickShapeOptionsListeners.add(listener);
  return () => { quickShapeOptionsListeners.delete(listener); };
}

/** The recogniser options the current settings ask for */
export function quickShapeRecognizeOptions(): QuickShapeRecognizeOptions {
  const { disabledKinds, sensitivity } = quickShapeOptions;
  return {
    tolerance: quickShapeToleranceFor(sensitivity),
    enabled: disabledKinds.length ? new Set(QUICK_SHAPE_KINDS.filter(k => !disabledKinds.includes(k))) : undefined,
  };
}

export const getShowBrushCrosshair = () => showBrushCrosshair;

export function setShowBrushCrosshair(next: boolean) {
  const normalized = Boolean(next);
  if (normalized === showBrushCrosshair) return;
  showBrushCrosshair = normalized;
  writeBooleanPreference(SHOW_BRUSH_CROSSHAIR_KEY, normalized);
  crosshairListeners.forEach((listener) => listener());
}

/** The pointer shown on the canvas where the crosshair would be (some painters prefer an arrow) */
export type CanvasCursorStyle = 'crosshair' | 'arrow' | 'dot' | 'circle';
export const CANVAS_CURSOR_STYLES: readonly CanvasCursorStyle[] = ['crosshair', 'arrow', 'dot', 'circle'];
export const CANVAS_CURSOR_STYLE_KEY = 'atelier_canvas_cursor_style_v1';
const readCursorStyle = (): CanvasCursorStyle => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CANVAS_CURSOR_STYLE_KEY) : null;
    return CANVAS_CURSOR_STYLES.includes(raw as CanvasCursorStyle) ? raw as CanvasCursorStyle : 'crosshair';
  } catch {
    return 'crosshair';
  }
};
let canvasCursorStyle: CanvasCursorStyle = readCursorStyle();
export const getCanvasCursorStyle = () => canvasCursorStyle;
export function setCanvasCursorStyle(next: CanvasCursorStyle) {
  if (!CANVAS_CURSOR_STYLES.includes(next) || next === canvasCursorStyle) return;
  canvasCursorStyle = next;
  try { localStorage.setItem(CANVAS_CURSOR_STYLE_KEY, next); } catch { /* storage blocked: this session only */ }
  crosshairListeners.forEach((listener) => listener());
}

const svgCursor = (svg: string, hot: number, fallback: string) =>
  `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") ${hot} ${hot}, ${fallback}`;
/** CSS cursor for a style; null = keep the class (crosshair) */
export function canvasCursorCss(style: CanvasCursorStyle): string | null {
  switch (style) {
    case 'arrow': return 'default';
    case 'dot': return svgCursor('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><circle cx="4.5" cy="4.5" r="3" fill="#fff"/><circle cx="4.5" cy="4.5" r="1.8" fill="#000"/></svg>', 4, 'crosshair');
    case 'circle': return svgCursor('<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"><circle cx="7.5" cy="7.5" r="5.5" fill="none" stroke="#fff" stroke-width="3"/><circle cx="7.5" cy="7.5" r="5.5" fill="none" stroke="#000" stroke-width="1.2"/></svg>', 7, 'crosshair');
    default: return null;
  }
}

export const subscribeShowBrushCrosshair = (listener: () => void) => {
  crosshairListeners.add(listener);
  return () => {
    crosshairListeners.delete(listener);
  };
};

export const getTouchSimulatedPressure = () => touchSimulatedPressure;

export function setTouchSimulatedPressure(next: boolean) {
  const normalized = Boolean(next);
  if (normalized === touchSimulatedPressure) return;
  touchSimulatedPressure = normalized;
  writeBooleanPreference(TOUCH_SIMULATED_PRESSURE_KEY, normalized);
  touchPressureListeners.forEach((listener) => listener());
}

export const subscribeTouchSimulatedPressure = (listener: () => void) => {
  touchPressureListeners.add(listener);
  return () => {
    touchPressureListeners.delete(listener);
  };
};

export const getMouseSimulatedPressure = () => mouseSimulatedPressure;

export function setMouseSimulatedPressure(next: boolean) {
  const normalized = Boolean(next);
  if (normalized === mouseSimulatedPressure) return;
  mouseSimulatedPressure = normalized;
  writeBooleanPreference(MOUSE_SIMULATED_PRESSURE_KEY, normalized);
  mousePressureListeners.forEach(listener => listener());
}

export function subscribeMouseSimulatedPressure(listener: () => void) {
  mousePressureListeners.add(listener);
  return () => { mousePressureListeners.delete(listener); };
}

type AndroidInputBridge = {
  setInputPreferences?: (prefs: { pressureTouchToStylus?: boolean }) => Promise<unknown>;
};

function syncAndroidPressureTouchPref(enabled: boolean) {
  try {
    const mobile = (globalThis as { atelierMobile?: AndroidInputBridge }).atelierMobile;
    void mobile?.setInputPreferences?.({ pressureTouchToStylus: enabled })?.catch?.(() => {});
  } catch {
    // Ignore when bridge is absent.
  }
}

export const getPressureTouchAsStylus = () => pressureTouchAsStylus;

export function setPressureTouchAsStylus(next: boolean) {
  const normalized = Boolean(next);
  if (normalized === pressureTouchAsStylus) return;
  pressureTouchAsStylus = normalized;
  writeBooleanPreference(PRESSURE_TOUCH_AS_STYLUS_KEY, normalized);
  syncAndroidPressureTouchPref(normalized);
  pressureTouchAsStylusListeners.forEach(listener => listener());
}

export function subscribePressureTouchAsStylus(listener: () => void) {
  pressureTouchAsStylusListeners.add(listener);
  return () => { pressureTouchAsStylusListeners.delete(listener); };
}

export const getSimulatedPressureSettings = () => simulatedPressureSettings;

export function updateSimulatedPressureSettings(patch: Partial<SimulatedPressureSettings>) {
  const next = normalizeSimulatedPressureSettings({ ...simulatedPressureSettings, ...patch });
  const serialized = JSON.stringify(next);
  if (serialized === JSON.stringify(simulatedPressureSettings)) return;
  simulatedPressureSettings = Object.freeze(next);
  writePreference(SIMULATED_PRESSURE_SETTINGS_KEY, serialized);
  simulatedPressureSettingsListeners.forEach(listener => listener());
}

export function resetSimulatedPressureSettings() {
  updateSimulatedPressureSettings(DEFAULT_SIMULATED_PRESSURE_SETTINGS);
}

export function subscribeSimulatedPressureSettings(listener: () => void) {
  simulatedPressureSettingsListeners.add(listener);
  return () => { simulatedPressureSettingsListeners.delete(listener); };
}

export function getDesktopPopupPaletteEnabled(): boolean {
  return desktopPopupPaletteEnabled;
}

export function setDesktopPopupPaletteEnabled(next: boolean): void {
  const normalized = Boolean(next);
  if (normalized === desktopPopupPaletteEnabled) return;
  desktopPopupPaletteEnabled = normalized;
  writeBooleanPreference(DESKTOP_POPUP_PALETTE_ENABLED_KEY, normalized);
  desktopPopupPaletteEnabledListeners.forEach((listener) => listener());
}

export function subscribeDesktopPopupPaletteEnabled(listener: () => void): () => void {
  desktopPopupPaletteEnabledListeners.add(listener);
  return () => {
    desktopPopupPaletteEnabledListeners.delete(listener);
  };
}

// Hold a tool shortcut: the tool stays only while the key is down (on by default)
let springToolKeys = readBooleanPreference(SPRING_TOOL_KEYS_KEY, true);
const springToolKeysListeners = new Set<() => void>();

export function getSpringToolKeysEnabled(): boolean {
  return springToolKeys;
}

export function setSpringToolKeysEnabled(next: boolean): void {
  const normalized = Boolean(next);
  if (normalized === springToolKeys) return;
  springToolKeys = normalized;
  writeBooleanPreference(SPRING_TOOL_KEYS_KEY, normalized);
  springToolKeysListeners.forEach((listener) => listener());
}

export function subscribeSpringToolKeysEnabled(listener: () => void): () => void {
  springToolKeysListeners.add(listener);
  return () => {
    springToolKeysListeners.delete(listener);
  };
}

export function getDesktopPopupPaletteTrigger(): DesktopPopupPaletteTrigger {
  return desktopPopupPaletteTrigger;
}

export function setDesktopPopupPaletteTrigger(next: DesktopPopupPaletteTrigger): void {
  if (!isDesktopPopupPaletteTrigger(next) || next === desktopPopupPaletteTrigger) return;
  desktopPopupPaletteTrigger = next;
  writePreference(DESKTOP_POPUP_PALETTE_TRIGGER_KEY, next);
  desktopPopupPaletteTriggerListeners.forEach((listener) => listener());
}

export function subscribeDesktopPopupPaletteTrigger(listener: () => void): () => void {
  desktopPopupPaletteTriggerListeners.add(listener);
  return () => {
    desktopPopupPaletteTriggerListeners.delete(listener);
  };
}

export function shouldOpenDesktopPopupOnContextMenu(
  enabled: boolean,
  trigger: DesktopPopupPaletteTrigger,
  pointerType: string,
  hasRightButton: boolean,
): boolean {
  if (!enabled || pointerType === 'touch' || trigger === 'shortcut-only') return false;
  if (trigger === 'pen-side-button') return pointerType === 'pen' && hasRightButton;
  return pointerType === 'pen' ? hasRightButton : true;
}

/** Estimates pressure for touch and mouse strokes from travel distance and movement speed. */
export class TouchPressureSimulator {
  private static readonly SLOW_SPEED = 0.14; // px/ms
  private static readonly FAST_SPEED = 3; // px/ms

  private readonly settings: Readonly<SimulatedPressureSettings>;
  private readonly speedTau: number;
  private readonly pressureTau: number;
  private lastX: number;
  private lastY: number;
  private lastTime: number;
  private totalDistance = 0;
  private smoothedSpeed = 0.45;
  private currentPressure: number;
  private shapedByPath = false;

  constructor(initial: PointerLike, settings?: Partial<SimulatedPressureSettings>) {
    this.settings = settings ? normalizeSimulatedPressureSettings(settings) : getSimulatedPressureSettings();
    this.speedTau = 4 + this.settings.smoothing * 66;
    this.pressureTau = 4 + this.settings.smoothing * 52;
    this.lastX = initial.clientX;
    this.lastY = initial.clientY;
    this.lastTime = initial.timeStamp;
    this.currentPressure = this.settings.leadInLength > 0 ? this.entryPressure : this.velocityPressure(this.smoothedSpeed);
  }

  /**
   * The stroke engine points both ends along the drawn line, so the pressure only follows the speed. Pointing them
   * through the pressure went wrong on quick lines: the smoothed line lags behind the pressure, which left a round
   * head at the start and a long thin thread at the end.
   */
  shapeEndsByPath(): void {
    this.shapedByPath = true;
    if (this.totalDistance === 0) this.currentPressure = this.velocityPressure(this.smoothedSpeed);
  }

  get leadInLength(): number { return this.settings.leadInLength; }
  /** Quick lines run out longer: 1 for a slow line up to 1.8 for a flick */
  get leadOutStretch(): number { return 1 + 0.8 * clamp(this.smoothedSpeed / TouchPressureSimulator.FAST_SPEED, 0, 1); }
  get leadOutLength(): number { return this.settings.leadOutLength; }
  get minPressure(): number { return this.settings.minPressure; }
  get maxPressure(): number { return this.settings.maxPressure; }
  private get entryPressure(): number { return Math.min(this.minPressure, ENTRY_PRESSURE); }

  get distance(): number {
    return this.totalDistance;
  }

  get pressure(): number {
    return this.currentPressure;
  }

  private velocityPressure(speed: number): number {
    const t = clamp(
      (speed - TouchPressureSimulator.SLOW_SPEED) /
        (TouchPressureSimulator.FAST_SPEED - TouchPressureSimulator.SLOW_SPEED),
      0,
      1,
    );
    return this.maxPressure - (this.maxPressure - this.minPressure) * this.settings.intensity *
      evaluateSimulatedPressureCurve(t, this.settings.curvePreset);
  }

  sample(point: PointerLike, isRelease = false): number {
    if (isRelease) return this.release(point);
    const dx = point.clientX - this.lastX;
    const dy = point.clientY - this.lastY;
    const dist = Math.hypot(dx, dy);
    const rawDt = point.timeStamp - this.lastTime;
    const dt = rawDt > 0 ? Math.min(rawDt, 120) : 0;

    if (dist < 0.05 && dt === 0) {
      return this.currentPressure;
    }

    this.lastX = point.clientX;
    this.lastY = point.clientY;
    if (rawDt > 0) this.lastTime = point.timeStamp;
    this.totalDistance += dist;

    if (dist >= 0.05) {
      const effectiveDt = Math.max(dt, 4);
      const instantSpeed = dist / effectiveDt;
      const speedAlpha = 1 - Math.exp(-effectiveDt / this.speedTau);
      this.smoothedSpeed += (instantSpeed - this.smoothedSpeed) * speedAlpha;
    }

    const leadInLength = this.shapedByPath ? 0 : this.settings.leadInLength;
    const smoothLead = leadInLength > 0 ? smoothstep(clamp(this.totalDistance / leadInLength, 0, 1)) : 1;
    const speedTarget = this.velocityPressure(this.smoothedSpeed);
    const targetPressure = this.entryPressure + (speedTarget - this.entryPressure) * smoothLead;

    const pressureAlpha = 1 - Math.exp(-Math.max(dt, 8) / this.pressureTau);
    this.currentPressure = clamp(
      this.currentPressure + (targetPressure - this.currentPressure) * pressureAlpha,
      this.entryPressure,
      this.maxPressure,
    );
    return this.currentPressure;
  }

  release(point?: PointerLike): number {
    if (point) {
      const dx = point.clientX - this.lastX;
      const dy = point.clientY - this.lastY;
      const dist = Math.hypot(dx, dy);
      const dt = Math.max(4, Math.min(120, point.timeStamp - this.lastTime));
      if (dist >= 0.5) {
        this.totalDistance += dist;
        const instantSpeed = dist / dt;
        this.smoothedSpeed = this.smoothedSpeed * 0.5 + instantSpeed * 0.5;
      }
      this.lastX = point.clientX;
      this.lastY = point.clientY;
      if (point.timeStamp > this.lastTime) this.lastTime = point.timeStamp;
    }

    if (this.totalDistance < 4) {
      this.currentPressure = clamp(this.minPressure + (this.maxPressure - this.minPressure) * 0.56,
        this.minPressure, this.maxPressure);
      return this.currentPressure;
    }

    if (this.leadOutLength > 0 && !this.shapedByPath) {
      const fastFactor = clamp(this.smoothedSpeed / TouchPressureSimulator.FAST_SPEED, 0, 1);
      const tailLimit = Math.max(0.05, Math.min(this.minPressure, 0.22 - fastFactor * 0.13));
      this.currentPressure = clamp(this.currentPressure * 0.52, Math.min(0.08, tailLimit), tailLimit);
    } else {
      this.currentPressure = clamp(this.currentPressure, this.minPressure, this.maxPressure);
    }
    return this.currentPressure;
  }
}

export function applySimulatedReleaseTaper<T extends { x: number; y: number; pressure: number }>(
  points: T[], leadOutDistance: number, endPressure: number,
): T[] {
  if (!(leadOutDistance > 0) || points.length < 2) return points;
  const tapered = points.slice();
  let distance = 0;
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    if (i < points.length - 1) distance += Math.hypot(points[i + 1].x - point.x, points[i + 1].y - point.y);
    if (distance >= leadOutDistance) break;
    if (point.pressure <= endPressure) continue;
    const blend = smoothstep(1 - distance / leadOutDistance);
    tapered[i] = { ...point, pressure: endPressure + (point.pressure - endPressure) * (1 - blend) };
  }
  return tapered;
}

// ---------------------------------------------------------------------------
// Brush Pipeline v3 — Device Ending Style & Mouse / Touch Live Auto-Taper
// ---------------------------------------------------------------------------

const v3TaperListeners = new Set<() => void>();
const notifyV3TaperListeners = () => {
  v3TaperListeners.forEach((l) => l());
};

export function subscribeBrushPipelineV3Prefs(listener: () => void): () => void {
  v3TaperListeners.add(listener);
  return () => { v3TaperListeners.delete(listener); };
}

export function getGlobalStrokeEndingStyle(): StrokeEndingStyle {
  try {
    return normalizeStrokeEndingStyle(globalThis.localStorage?.getItem(STROKE_ENDING_STYLE_KEY), 'natural');
  } catch {
    return 'natural';
  }
}

export function setGlobalStrokeEndingStyle(style: StrokeEndingStyle): void {
  const next = normalizeStrokeEndingStyle(style, 'natural');
  try {
    globalThis.localStorage?.setItem(STROKE_ENDING_STYLE_KEY, next);
  } catch { /* ignore */ }
  notifyV3TaperListeners();
}

export function getMouseLiveTaper(): DeviceLiveTaperConfig {
  try {
    const raw = globalThis.localStorage?.getItem(MOUSE_LIVE_TAPER_KEY);
    return raw ? normalizeDeviceLiveTaper(JSON.parse(raw), 'mouse') : { ...DEFAULT_MOUSE_LIVE_TAPER };
  } catch {
    return { ...DEFAULT_MOUSE_LIVE_TAPER };
  }
}

export function setMouseLiveTaper(patch: Partial<DeviceLiveTaperConfig>): DeviceLiveTaperConfig {
  const next = normalizeDeviceLiveTaper({ ...getMouseLiveTaper(), ...patch }, 'mouse');
  try {
    globalThis.localStorage?.setItem(MOUSE_LIVE_TAPER_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
  notifyV3TaperListeners();
  return next;
}

export function getTouchLiveTaper(): DeviceLiveTaperConfig {
  try {
    const raw = globalThis.localStorage?.getItem(TOUCH_LIVE_TAPER_KEY);
    return raw ? normalizeDeviceLiveTaper(JSON.parse(raw), 'touch') : { ...DEFAULT_TOUCH_LIVE_TAPER };
  } catch {
    return { ...DEFAULT_TOUCH_LIVE_TAPER };
  }
}

export function setTouchLiveTaper(patch: Partial<DeviceLiveTaperConfig>): DeviceLiveTaperConfig {
  const next = normalizeDeviceLiveTaper({ ...getTouchLiveTaper(), ...patch }, 'touch');
  try {
    globalThis.localStorage?.setItem(TOUCH_LIVE_TAPER_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
  notifyV3TaperListeners();
  return next;
}
