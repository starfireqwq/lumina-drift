/**
 * 遊戲手把 (gamepad) input: which shortcut action each button runs, a held "shift" button that
 * swaps to a second set, and what each stick does (a four-way menu, or turning it to resize the
 * brush). Reads the browser's Gamepad API "standard" layout, so it needs no native module.
 * A per-viewer setting (localStorage). `GamepadInterpreter` turns polled snapshots into actions
 * and is free of any DOM, so it can be tested on its own.
 */
import { useSyncExternalStore } from 'react';

/** W3C standard gamepad layout, buttons 0–15 */
export const GAMEPAD_BUTTONS = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right'] as const;
export type GamepadButton = (typeof GAMEPAD_BUTTONS)[number];
export const STICK_MODES = ['none', 'radial', 'brushSize'] as const;
export type StickMode = (typeof STICK_MODES)[number];
export const RADIAL_DIRECTIONS = ['up', 'right', 'down', 'left'] as const;
export type RadialDirection = (typeof RADIAL_DIRECTIONS)[number];
export type StickId = 'left' | 'right';

export type ButtonMap = Partial<Record<GamepadButton, string>>;
export interface StickConfig {
  mode: StickMode;
  radial: Partial<Record<RadialDirection, string>>;
}
export interface GamepadSettings {
  enabled: boolean;
  /** Held: buttons use `shifted` instead of `base`. null = no second set */
  shiftButton: GamepadButton | null;
  base: ButtonMap;
  shifted: ButtonMap;
  sticks: Record<StickId, StickConfig>;
}

export const DEFAULT_GAMEPAD_SETTINGS: GamepadSettings = {
  enabled: false,
  shiftButton: 'lb',
  base: {
    a: 'tool_brush', b: 'tool_eraser', x: 'action_undo', y: 'action_redo', rb: 'tool_eyedropper',
    lt: 'action_zoom_out', rt: 'action_zoom_in', back: 'action_reset_view', start: 'action_studio_popup_palette',
    up: 'action_layer_select_above', down: 'action_layer_select_below', left: 'action_view_rotate_left', right: 'action_view_rotate_right',
  },
  shifted: {
    a: 'action_layer_new_raster', b: 'action_layer_merge_down', x: 'action_selection_invert', y: 'action_clear_selection',
    rb: 'tool_transform', up: 'action_layer_move_up', down: 'action_layer_move_down', left: 'action_view_flip', right: 'action_color_toggle_transparent',
  },
  sticks: {
    left: { mode: 'radial', radial: { up: 'tool_lasso', right: 'tool_bucket', down: 'tool_select_rect', left: 'tool_transform' } },
    right: { mode: 'brushSize', radial: {} },
  },
};

/** Stick tilt that opens a menu / starts a turn, and the tilt below which it counts as released */
export const STICK_OPEN = 0.6;
export const STICK_RELEASE = 0.3;
/** Degrees of stick turn per brush-size step */
export const BRUSH_STEP_DEG = 30;

const ACTION_ID = /^[a-z0-9_:.-]{1,96}$/i;
const cleanMap = (raw: unknown, keys: readonly string[]): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of keys) {
    const v = Object.prototype.hasOwnProperty.call(raw, k) ? (raw as Record<string, unknown>)[k] : undefined;
    if (typeof v === 'string' && ACTION_ID.test(v)) out[k] = v;
  }
  return out;
};

function cleanStick(raw: unknown, fallback: StickConfig): StickConfig {
  if (!raw || typeof raw !== 'object') return { mode: fallback.mode, radial: { ...fallback.radial } };
  const r = raw as Partial<StickConfig>;
  return {
    mode: STICK_MODES.includes(r.mode as StickMode) ? r.mode as StickMode : fallback.mode,
    radial: r.radial === undefined ? { ...fallback.radial } : cleanMap(r.radial, RADIAL_DIRECTIONS),
  };
}

export function normalizeGamepadSettings(raw?: Partial<GamepadSettings> | null): GamepadSettings {
  const d = DEFAULT_GAMEPAD_SETTINGS;
  if (!raw || typeof raw !== 'object') return structuredCloneSettings(d);
  return {
    enabled: raw.enabled === true,
    shiftButton: raw.shiftButton === null ? null : GAMEPAD_BUTTONS.includes(raw.shiftButton as GamepadButton) ? raw.shiftButton as GamepadButton : d.shiftButton,
    base: raw.base === undefined ? { ...d.base } : cleanMap(raw.base, GAMEPAD_BUTTONS),
    shifted: raw.shifted === undefined ? { ...d.shifted } : cleanMap(raw.shifted, GAMEPAD_BUTTONS),
    sticks: {
      left: cleanStick(raw.sticks?.left, d.sticks.left),
      right: cleanStick(raw.sticks?.right, d.sticks.right),
    },
  };
}

function structuredCloneSettings(s: GamepadSettings): GamepadSettings {
  return {
    ...s,
    base: { ...s.base },
    shifted: { ...s.shifted },
    sticks: { left: { ...s.sticks.left, radial: { ...s.sticks.left.radial } }, right: { ...s.sticks.right, radial: { ...s.sticks.right.radial } } },
  };
}

/* ───────────────────────── interpreter ───────────────────────── */

export interface GamepadSnapshot {
  /** Pressed state of buttons 0–15 (standard layout) */
  buttons: readonly boolean[];
  /** Axes: left x, left y, right x, right y (−1…1, y down) */
  axes: readonly number[];
}

export interface RadialState { stick: StickId; direction: RadialDirection | null }
export interface GamepadFrame {
  /** Shortcut action ids to run now, in order */
  actions: string[];
  /** Brush-size steps from turning a stick: + larger, − smaller */
  brushSteps: number;
  /** Open four-way menus, for the overlay */
  radial: RadialState[];
  /** A stick is being turned for brush size */
  resizing: boolean;
  shiftHeld: boolean;
}

export function radialDirection(x: number, y: number): RadialDirection {
  return Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up');
}

interface StickTrack { open: boolean; direction: RadialDirection | null; lastAngle: number | null; turn: number }

export class GamepadInterpreter {
  private prev: boolean[] = [];
  private sticks: Record<StickId, StickTrack> = {
    left: { open: false, direction: null, lastAngle: null, turn: 0 },
    right: { open: false, direction: null, lastAngle: null, turn: 0 },
  };

  constructor(private settings: GamepadSettings) {}

  setSettings(settings: GamepadSettings) {
    this.settings = settings;
  }

  reset() {
    this.prev = [];
    for (const id of ['left', 'right'] as const) this.sticks[id] = { open: false, direction: null, lastAngle: null, turn: 0 };
  }

  update(snap: GamepadSnapshot): GamepadFrame {
    const s = this.settings;
    const frame: GamepadFrame = { actions: [], brushSteps: 0, radial: [], resizing: false, shiftHeld: false };
    const shiftIndex = s.shiftButton ? GAMEPAD_BUTTONS.indexOf(s.shiftButton) : -1;
    frame.shiftHeld = shiftIndex >= 0 && Boolean(snap.buttons[shiftIndex]);
    GAMEPAD_BUTTONS.forEach((name, i) => {
      const down = Boolean(snap.buttons[i]);
      if (down && !this.prev[i] && i !== shiftIndex) {
        const id = (frame.shiftHeld ? s.shifted[name] : s.base[name]);
        if (id) frame.actions.push(id);
      }
      this.prev[i] = down;
    });
    (['left', 'right'] as const).forEach((stick, n) => {
      const cfg = s.sticks[stick];
      const x = Number(snap.axes[n * 2]) || 0;
      const y = Number(snap.axes[n * 2 + 1]) || 0;
      const mag = Math.hypot(x, y);
      const track = this.sticks[stick];
      if (cfg.mode === 'radial') {
        if (mag >= STICK_OPEN) {
          track.open = true;
          track.direction = radialDirection(x, y);
        } else if (track.open && mag < STICK_RELEASE) {
          const id = track.direction ? cfg.radial[track.direction] : undefined;
          if (id) frame.actions.push(id);
          track.open = false;
          track.direction = null;
        }
        if (track.open) frame.radial.push({ stick, direction: track.direction });
      } else if (cfg.mode === 'brushSize') {
        if (mag >= STICK_OPEN) {
          // atan2 on a y-down stick: the angle grows clockwise
          const angle = (Math.atan2(y, x) * 180) / Math.PI;
          if (track.lastAngle !== null) {
            let delta = angle - track.lastAngle;
            if (delta > 180) delta -= 360;
            if (delta < -180) delta += 360;
            track.turn += delta;
            while (track.turn >= BRUSH_STEP_DEG) { frame.brushSteps++; track.turn -= BRUSH_STEP_DEG; }
            while (track.turn <= -BRUSH_STEP_DEG) { frame.brushSteps--; track.turn += BRUSH_STEP_DEG; }
          }
          track.lastAngle = angle;
          frame.resizing = true;
        } else if (mag < STICK_RELEASE) {
          track.lastAngle = null;
          track.turn = 0;
        }
      }
    });
    return frame;
  }
}

/* ───────────────────────── per-viewer setting ───────────────────────── */

export const GAMEPAD_STORE_KEY = 'atelier_gamepad_v1';
const listeners = new Set<() => void>();
let cached: GamepadSettings | null = null;

export function getGamepadSettings(): GamepadSettings {
  if (!cached) {
    try {
      cached = normalizeGamepadSettings(JSON.parse(globalThis.localStorage?.getItem(GAMEPAD_STORE_KEY) || 'null'));
    } catch {
      cached = normalizeGamepadSettings(null);
    }
  }
  return cached;
}

export function saveGamepadSettings(next: Partial<GamepadSettings>): GamepadSettings {
  const value = normalizeGamepadSettings({ ...getGamepadSettings(), ...next });
  cached = value;
  try {
    globalThis.localStorage?.setItem(GAMEPAD_STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: kept for this session
  }
  for (const listener of [...listeners]) listener();
  return value;
}

export function resetGamepadMapping(): GamepadSettings {
  const d = normalizeGamepadSettings(null);
  return saveGamepadSettings({ ...d, enabled: getGamepadSettings().enabled });
}

export function subscribeGamepadSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGamepadSettings(): GamepadSettings {
  return useSyncExternalStore(subscribeGamepadSettings, getGamepadSettings, () => DEFAULT_GAMEPAD_SETTINGS);
}
