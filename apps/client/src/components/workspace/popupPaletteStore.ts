import { useSyncExternalStore } from 'react';
import type { AtelierBrushPreset } from '@atelier/shared';
import type { SubToolId } from './toolCatalog';

export type PopupWheelActionId =
  | 'undo'
  | 'redo'
  | 'flipX'
  | 'ruler'
  | 'reference'
  | 'reference3d'
  | 'clearSelection'
  | 'clearLayer'
  | 'eyedropper'
  | 'eraserToggle'
  | 'fitView'
  | 'toggleMinimal'
  | 'mixPad';

export const POPUP_WHEEL_ACTION_IDS: readonly PopupWheelActionId[] = [
  'undo',
  'redo',
  'flipX',
  'ruler',
  'reference',
  'reference3d',
  'clearSelection',
  'clearLayer',
  'eyedropper',
  'eraserToggle',
  'fitView',
  'toggleMinimal',
  'mixPad',
];

export type PopupWheelSlot =
  | { kind: 'brush'; presetId: string }
  | { kind: 'subtool'; subToolId: SubToolId }
  | { kind: 'action'; actionId: PopupWheelActionId };

export type PopupWheelPresetGroupId = 'balanced' | 'sketch' | 'actions';

export interface PopupWheelConfig {
  version: 1;
  slots: PopupWheelSlot[];
  activeGroupId: PopupWheelPresetGroupId | 'custom';
}

export const POPUP_WHEEL_STORAGE_KEY = 'atelier_popup_wheel_v1';
export const POPUP_WHEEL_MIN_SLOTS = 6;
export const POPUP_WHEEL_MAX_SLOTS = 12;
export const POPUP_WHEEL_DEFAULT_SLOT_COUNT = 10;

const VALID_ACTION_SET = new Set<string>(POPUP_WHEEL_ACTION_IDS);

function isPopupWheelSlot(raw: unknown): raw is PopupWheelSlot {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'brush') return typeof obj.presetId === 'string' && obj.presetId.trim().length > 0;
  if (obj.kind === 'subtool') return typeof obj.subToolId === 'string' && obj.subToolId.trim().length > 0;
  if (obj.kind === 'action') return typeof obj.actionId === 'string' && VALID_ACTION_SET.has(obj.actionId);
  return false;
}

export function slotIdentityKey(slot: PopupWheelSlot): string {
  if (slot.kind === 'brush') return `brush:${slot.presetId}`;
  if (slot.kind === 'subtool') return `subtool:${slot.subToolId}`;
  return `action:${slot.actionId}`;
}

export function buildPresetGroupSlots(
  groupId: PopupWheelPresetGroupId,
  availableBrushIds: readonly string[],
): PopupWheelSlot[] {
  const brushSlots = (count: number): PopupWheelSlot[] =>
    availableBrushIds.slice(0, count).map((presetId) => ({ kind: 'brush' as const, presetId }));

  if (groupId === 'sketch') {
    const brushes = brushSlots(4);
    const extras: PopupWheelSlot[] = [
      { kind: 'subtool', subToolId: 'eraser_hard' },
      { kind: 'action', actionId: 'undo' },
      { kind: 'action', actionId: 'redo' },
      { kind: 'action', actionId: 'flipX' },
      { kind: 'action', actionId: 'ruler' },
      { kind: 'action', actionId: 'clearSelection' },
    ];
    return [...brushes, ...extras].slice(0, POPUP_WHEEL_MAX_SLOTS);
  }

  if (groupId === 'actions') {
    const brushes = brushSlots(2);
    const extras: PopupWheelSlot[] = [
      { kind: 'action', actionId: 'undo' },
      { kind: 'action', actionId: 'redo' },
      { kind: 'action', actionId: 'eyedropper' },
      { kind: 'action', actionId: 'eraserToggle' },
      { kind: 'action', actionId: 'flipX' },
      { kind: 'action', actionId: 'ruler' },
      { kind: 'action', actionId: 'reference' },
      { kind: 'action', actionId: 'clearSelection' },
    ];
    return [...brushes, ...extras].slice(0, POPUP_WHEEL_MAX_SLOTS);
  }

  // 'balanced': 6 distinct brushes + 4 high-frequency tools/actions (10 slots)
  const brushes = brushSlots(6);
  const extras: PopupWheelSlot[] = [
    { kind: 'subtool', subToolId: 'eraser_hard' },
    { kind: 'subtool', subToolId: 'lasso' },
    { kind: 'action', actionId: 'flipX' },
    { kind: 'action', actionId: 'undo' },
  ];
  // Pad up to at least POPUP_WHEEL_MIN_SLOTS if caller has fewer brushes
  const fillers: PopupWheelSlot[] = [
    { kind: 'action', actionId: 'redo' },
    { kind: 'action', actionId: 'eyedropper' },
    { kind: 'action', actionId: 'ruler' },
    { kind: 'action', actionId: 'reference' },
    { kind: 'action', actionId: 'clearSelection' },
    { kind: 'action', actionId: 'fitView' },
  ];
  const combined = [...brushes, ...extras];
  for (const filler of fillers) {
    if (combined.length >= POPUP_WHEEL_MIN_SLOTS) break;
    if (!combined.some((s) => slotIdentityKey(s) === slotIdentityKey(filler))) combined.push(filler);
  }
  return combined.slice(0, POPUP_WHEEL_MAX_SLOTS);
}

export function normalizePopupWheelConfig(
  raw: unknown,
  fallbackBrushIds: readonly string[] = [],
): PopupWheelConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawSlots = Array.isArray(obj.slots) ? obj.slots.filter(isPopupWheelSlot) : [];
  const slots = rawSlots.slice(0, POPUP_WHEEL_MAX_SLOTS);
  const activeGroupId: PopupWheelConfig['activeGroupId'] =
    obj.activeGroupId === 'balanced' || obj.activeGroupId === 'sketch' || obj.activeGroupId === 'actions'
      ? obj.activeGroupId
      : slots.length >= POPUP_WHEEL_MIN_SLOTS
        ? 'custom'
        : 'balanced';

  if (slots.length < POPUP_WHEEL_MIN_SLOTS) {
    const defaults = buildPresetGroupSlots('balanced', fallbackBrushIds);
    const merged = [...slots];
    for (const candidate of defaults) {
      if (merged.length >= POPUP_WHEEL_MIN_SLOTS) break;
      if (!merged.some((s) => slotIdentityKey(s) === slotIdentityKey(candidate))) merged.push(candidate);
    }
    return { version: 1, slots: merged.slice(0, POPUP_WHEEL_MAX_SLOTS), activeGroupId };
  }

  return { version: 1, slots, activeGroupId };
}

/**
 * Produces a concise readable badge label for brush slots on the radial wheel
 * so painters can tell brushes apart at a glance without hovering.
 */
export function shortBrushBadgeLabel(fullName: string): string {
  const cleaned = fullName
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*（[^）]*）\s*/g, ' ')
    .replace(/^(經典|標準|預設|常用)\s*/u, '')
    .trim();
  const base = cleaned || fullName.trim();
  if (!base) return '筆刷';
  // Detect CJK presence
  const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u.test(base);
  if (hasCjk) {
    const compact = base.replace(/\s+/g, '');
    return compact.length <= 4 ? compact : compact.slice(0, 4);
  }
  const words = base.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words[0].length <= 6) {
    return words[0];
  }
  return base.length <= 7 ? base : base.slice(0, 6);
}

export type BrushVisualArchetype =
  | 'ink'
  | 'pencil'
  | 'airbrush'
  | 'oil'
  | 'watercolor'
  | 'scatter'
  | 'flat'
  | 'eraser'
  | 'round';

export function classifyBrushArchetype(preset: Pick<AtelierBrushPreset, 'name' | 'category' | 'properties'>): BrushVisualArchetype {
  const p = preset.properties;
  if (p.isEraser) return 'eraser';
  const type = (p.brushType || '').toLowerCase();
  const hint = `${preset.name} ${preset.category ?? ''}`.toLowerCase();
  if (type === 'airbrush' || (p.hardness <= 0.35 && (p.flow ?? 1) <= 0.55)) return 'airbrush';
  if (type === 'pencil' || /鉛筆|铅笔|pencil|charcoal|炭筆/.test(hint)) return 'pencil';
  if (p.wetEdges || type === 'watercolor' || /水彩|watercolor/.test(hint)) return 'watercolor';
  if ((p.scatter ?? 0) >= 0.25 || /噴|噴灑|粒子|星|花|spray|scatter/.test(hint)) return 'scatter';
  if ((p.colorMixing ?? 0) >= 0.28 || /油畫|厚塗|impasto|oil|blend|塗抹/.test(hint)) return 'oil';
  if ((p.roundness ?? 1) <= 0.65 || /平頭|平筆|方筆|flat|calligraphy|書法/.test(hint)) return 'flat';
  if (type === 'pen' || /g筆|g-pen|鋼筆|線稿|ink|pen/.test(hint)) return 'ink';
  return 'round';
}

function readStoredConfig(): PopupWheelConfig | null {
  try {
    const raw = globalThis.localStorage?.getItem(POPUP_WHEEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { slots?: unknown }).slots)) return null;
    return normalizePopupWheelConfig(parsed);
  } catch {
    return null;
  }
}

let storedConfig: PopupWheelConfig | null = readStoredConfig();
let serializedConfig = JSON.stringify(storedConfig);
const listeners = new Set<() => void>();

function commitConfig(next: PopupWheelConfig | null): void {
  const serialized = JSON.stringify(next);
  if (serialized === serializedConfig) return;
  storedConfig = next;
  serializedConfig = serialized;
  try {
    if (next === null) globalThis.localStorage?.removeItem(POPUP_WHEEL_STORAGE_KEY);
    else globalThis.localStorage?.setItem(POPUP_WHEEL_STORAGE_KEY, serialized);
  } catch {
    // Keep session state even if localStorage is unavailable
  }
  for (const listener of listeners) listener();
}

export function getPopupWheelConfig(): PopupWheelConfig | null {
  return storedConfig;
}

export function resolvePopupWheelSlots(
  config: PopupWheelConfig | null,
  availableBrushIds: readonly string[],
): PopupWheelSlot[] {
  if (!config) return buildPresetGroupSlots('balanced', availableBrushIds);
  const availableSet = new Set(availableBrushIds);
  // Replace deleted brush IDs gracefully with an available brush instead of leaving dead slots
  const usedBrushes = new Set<string>();
  const resolved: PopupWheelSlot[] = [];
  for (const slot of config.slots) {
    if (slot.kind === 'brush') {
      if (availableSet.has(slot.presetId)) {
        usedBrushes.add(slot.presetId);
        resolved.push(slot);
      } else {
        const replacement = availableBrushIds.find((id) => !usedBrushes.has(id));
        if (replacement) {
          usedBrushes.add(replacement);
          resolved.push({ kind: 'brush', presetId: replacement });
        }
      }
    } else {
      resolved.push(slot);
    }
  }
  return resolved.slice(0, POPUP_WHEEL_MAX_SLOTS);
}

export function subscribePopupWheelConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function usePopupWheelConfig(): PopupWheelConfig | null {
  return useSyncExternalStore(subscribePopupWheelConfig, getPopupWheelConfig, getPopupWheelConfig);
}

function ensureEditable(availableBrushIds: readonly string[]): PopupWheelConfig {
  return storedConfig
    ? { ...storedConfig, slots: [...storedConfig.slots] }
    : { version: 1, slots: buildPresetGroupSlots('balanced', availableBrushIds), activeGroupId: 'balanced' };
}

export const popupWheelActions = {
  setSlot(index: number, slot: PopupWheelSlot, availableBrushIds: readonly string[]): void {
    const base = ensureEditable(availableBrushIds);
    if (index < 0 || index >= base.slots.length) return;
    const slots = [...base.slots];
    slots[index] = slot;
    commitConfig({ version: 1, slots, activeGroupId: 'custom' });
  },
  addSlot(slot: PopupWheelSlot, availableBrushIds: readonly string[]): boolean {
    const base = ensureEditable(availableBrushIds);
    if (base.slots.length >= POPUP_WHEEL_MAX_SLOTS) return false;
    commitConfig({ version: 1, slots: [...base.slots, slot], activeGroupId: 'custom' });
    return true;
  },
  removeSlot(index: number, availableBrushIds: readonly string[]): boolean {
    const base = ensureEditable(availableBrushIds);
    if (base.slots.length <= POPUP_WHEEL_MIN_SLOTS || index < 0 || index >= base.slots.length) return false;
    const slots = base.slots.filter((_, i) => i !== index);
    commitConfig({ version: 1, slots, activeGroupId: 'custom' });
    return true;
  },
  moveSlot(index: number, dir: -1 | 1, availableBrushIds: readonly string[]): boolean {
    const base = ensureEditable(availableBrushIds);
    const target = index + dir;
    if (index < 0 || index >= base.slots.length || target < 0 || target >= base.slots.length) return false;
    const slots = [...base.slots];
    const tmp = slots[index];
    slots[index] = slots[target];
    slots[target] = tmp;
    commitConfig({ version: 1, slots, activeGroupId: 'custom' });
    return true;
  },
  applyGroup(groupId: PopupWheelPresetGroupId, availableBrushIds: readonly string[]): void {
    commitConfig({
      version: 1,
      slots: buildPresetGroupSlots(groupId, availableBrushIds),
      activeGroupId: groupId,
    });
  },
  reset(): void {
    commitConfig(null);
  },
};
