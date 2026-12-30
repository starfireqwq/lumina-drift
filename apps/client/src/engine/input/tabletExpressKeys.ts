import { useSyncExternalStore } from 'react';
import type { NativeStylusActionEvent } from './androidNativeBridge';

export interface ExpressKeyBinding {
  id: string;
  label: string;
  actionId: string;
  kind: 'key' | 'dial';
  deviceName?: string;
}

export interface ExpressKeySettings {
  enabled: boolean;
  bindings: ExpressKeyBinding[];
}

export interface HardwareKeySignal {
  id: string;
  kind: 'key' | 'dial';
  label: string;
  phase?: 'down' | 'up';
  keyCode?: number;
  scanCode?: number;
  mods?: number;
  axis?: string;
  delta?: number;
  deviceName?: string;
  external?: boolean;
  repeat?: number;
}

export const EXPRESS_KEYS_STORAGE_KEY = 'atelier_tablet_express_keys_v1';
export const HARDWARE_KEY_EVENT = 'lumina-hardware-key';

const DEFAULT_SETTINGS: ExpressKeySettings = {
  enabled: true,
  bindings: [],
};

const listeners = new Set<() => void>();
let captureActive = false;

function normalizeBinding(raw: unknown): ExpressKeyBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : id;
  const actionId = typeof obj.actionId === 'string' ? obj.actionId.trim() : '';
  const kind = obj.kind === 'dial' ? 'dial' : 'key';
  const deviceName = typeof obj.deviceName === 'string' && obj.deviceName.trim() ? obj.deviceName.trim() : undefined;
  return { id, label, actionId, kind, ...(deviceName ? { deviceName } : {}) };
}

function readSettings(): ExpressKeySettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(EXPRESS_KEYS_STORAGE_KEY) : null;
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ExpressKeySettings>;
    const bindings = Array.isArray(parsed?.bindings)
      ? parsed.bindings.map(normalizeBinding).filter((b): b is ExpressKeyBinding => b !== null)
      : [];
    return {
      enabled: typeof parsed?.enabled === 'boolean' ? parsed.enabled : true,
      bindings,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let cached: ExpressKeySettings = readSettings();

type AndroidExpressKeyBridge = {
  setExpressKeyConfig?: (cfg: { enabled?: boolean; capture?: boolean; mappedIds?: string[] }) => Promise<unknown>;
};

export function syncExpressKeysToAndroid() {
  try {
    const mobile = (globalThis as { atelierMobile?: AndroidExpressKeyBridge }).atelierMobile;
    if (!mobile?.setExpressKeyConfig) return;
    const mappedIds = cached.bindings.filter((b) => Boolean(b.actionId)).map((b) => b.id);
    void mobile.setExpressKeyConfig({
      enabled: cached.enabled,
      capture: captureActive,
      mappedIds,
    }).catch(() => {});
  } catch {
    // Ignore outside Android host.
  }
}

function commit(next: ExpressKeySettings) {
  cached = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(EXPRESS_KEYS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Storage unavailable.
  }
  syncExpressKeysToAndroid();
  listeners.forEach((fn) => fn());
}

export function getExpressKeySettings(): ExpressKeySettings {
  return cached;
}

export function subscribeExpressKeySettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useExpressKeySettings(): ExpressKeySettings {
  return useSyncExternalStore(subscribeExpressKeySettings, getExpressKeySettings, getExpressKeySettings);
}

export function saveExpressKeySettings(patch: Partial<ExpressKeySettings>): ExpressKeySettings {
  const next: ExpressKeySettings = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cached.enabled,
    bindings: patch.bindings !== undefined ? patch.bindings : cached.bindings,
  };
  commit(next);
  return next;
}

export function upsertExpressKeyBinding(binding: ExpressKeyBinding): ExpressKeySettings {
  const idx = cached.bindings.findIndex((b) => b.id === binding.id);
  const nextBindings = idx >= 0
    ? cached.bindings.map((b, i) => (i === idx ? { ...b, ...binding } : b))
    : [...cached.bindings, binding];
  return saveExpressKeySettings({ bindings: nextBindings });
}

export function updateExpressKeyAction(id: string, actionId: string): ExpressKeySettings {
  const nextBindings = cached.bindings.map((b) => (b.id === id ? { ...b, actionId } : b));
  return saveExpressKeySettings({ bindings: nextBindings });
}

export function removeExpressKeyBinding(id: string): ExpressKeySettings {
  return saveExpressKeySettings({ bindings: cached.bindings.filter((b) => b.id !== id) });
}

export function resetExpressKeyBindings(): ExpressKeySettings {
  return saveExpressKeySettings({ bindings: [] });
}

export function isExpressKeyCaptureActive(): boolean {
  return captureActive;
}

export function setExpressKeyCaptureActive(active: boolean) {
  const normalized = Boolean(active);
  if (normalized === captureActive) return;
  captureActive = normalized;
  syncExpressKeysToAndroid();
}

const MODIFIER_ONLY_KEYS = new Set([
  'Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock',
]);

export function signalFromKeyboardEvent(ev: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'repeat'>): HardwareKeySignal | null {
  if (!ev.key || MODIFIER_ONLY_KEYS.has(ev.key)) return null;
  const mods: string[] = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Meta');
  const code = ev.code || ev.key;
  const keyDisplay = ev.key === ' ' ? 'Space' : ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
  const label = mods.length ? `${mods.join('+')}+${keyDisplay}` : keyDisplay;
  const id = `web:${mods.join('+')}${mods.length ? '+' : ''}${code}`;
  return {
    id,
    kind: 'key',
    label,
    repeat: ev.repeat ? 1 : 0,
  };
}

const PEN_BUTTONS = ['primary', 'secondary', 'tertiary', 'tail', 'spotlight'] as const;
export type PenButtonLabels = Record<(typeof PEN_BUTTONS)[number] | 'doubleTap', string>;

/** What the pen's buttons do until the person picks something else */
const PEN_DEFAULTS: Record<string, string> = {
  'pen:primary:double': 'tool_eraser',
  'pen:secondary': 'action_undo',
  'pen:tertiary': '',
  'pen:tail': 'tool_eraser',
};

/** A press of a button on the pen itself, as the same kind of signal a tablet's side key sends */
export function signalFromStylusAction(ev: Pick<NativeStylusActionEvent, 'button' | 'phase' | 'keyCode'>, labels: PenButtonLabels): HardwareKeySignal | null {
  if (!PEN_BUTTONS.includes(ev.button)) return null;
  const twice = ev.phase === 'double_tap';
  return {
    id: `pen:${ev.button}${twice ? ':double' : ''}`,
    kind: 'key',
    label: twice ? `${labels[ev.button]} · ${labels.doubleTap}` : labels[ev.button],
    keyCode: ev.keyCode,
    ...(ev.phase === 'double_tap' ? {} : { phase: ev.phase }),
  };
}

/** Lists a pen button in the settings the first time it is pressed, with its usual action */
export function rememberPenButton(sig: HardwareKeySignal) {
  if (sig.phase === 'up' || !sig.id.startsWith('pen:') || cached.bindings.some((b) => b.id === sig.id)) return;
  upsertExpressKeyBinding({ id: sig.id, label: sig.label, kind: sig.kind, actionId: PEN_DEFAULTS[sig.id] ?? '' });
}

export function signalFromWheelEvent(ev: Pick<WheelEvent, 'deltaX' | 'deltaY'>): HardwareKeySignal | null {
  const useX = Math.abs(ev.deltaX) > Math.abs(ev.deltaY);
  const delta = useX ? ev.deltaX : ev.deltaY;
  if (Math.abs(delta) < 0.01) return null;
  const axis = useX ? 'hscroll' : 'vscroll';
  const dir = delta > 0 ? '+' : '-';
  return {
    id: `dial:${axis}:${dir}`,
    kind: 'dial',
    label: `Dial ${axis.toUpperCase()} ${dir}`,
    axis,
    delta,
  };
}

export function findExpressKeyBinding(settings: ExpressKeySettings, signalId: string): ExpressKeyBinding | undefined {
  if (!settings.enabled || !signalId) return undefined;
  return settings.bindings.find((b) => b.id === signalId && Boolean(b.actionId));
}

const heldPenActions = new Map<string, string>();

export function setHeldPenAction(signalId: string, actionId?: string) {
  if (!signalId.startsWith('pen:')) return;
  if (actionId) heldPenActions.set(signalId, actionId);
  else heldPenActions.delete(signalId);
}

export function getHeldPenAction(): string | undefined {
  let actionId: string | undefined;
  for (const action of heldPenActions.values()) actionId = action;
  return actionId;
}

export function getPenPointerAction(event: Pick<PointerEvent, 'pointerType' | 'button' | 'buttons'>): string | undefined {
  if (event.pointerType !== 'pen') return undefined;
  const held = getHeldPenAction();
  if (held) return held;
  if (isExpressKeyCaptureActive() || !cached.enabled) return undefined;

  // Auxiliary barrel buttons can share the middle-button bit in Pointer Events.
  if (event.button === 5 || (event.buttons & 32) !== 0) {
    const tail = findExpressKeyBinding(cached, 'pen:tail');
    if (tail) return tail.actionId;
  }
  if (event.button === 2 || (event.buttons & 2) !== 0) {
    const primary = findExpressKeyBinding(cached, 'pen:primary');
    if (primary) return primary.actionId;
  }
  if ((event.buttons & 4) !== 0) {
    return (findExpressKeyBinding(cached, 'pen:secondary') ?? findExpressKeyBinding(cached, 'pen:tertiary'))?.actionId;
  }
  return undefined;
}
