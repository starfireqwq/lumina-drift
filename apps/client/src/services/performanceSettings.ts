import {
  computeDefaultUndoMemoryBudgetBytes,
  detectConstrainedDevice,
  UNDO_BUDGET_MAX_MB,
  UNDO_BUDGET_MIN_MB,
  type DeviceMemoryTier,
} from '../engine/gpuProfile';

export type UndoMemoryBudgetMode = 'auto' | 'custom';

export interface PerformanceSettings {
  undoMemoryBudgetMode: UndoMemoryBudgetMode;
  undoMemoryBudgetMb: number;
  /** Over the canvas */
  showPerformanceStatusBar: boolean;
  /** Unfolded in the info panel */
  showPerformanceInInfo: boolean;
  /** Opt-in (default OFF): uses fast mipmap cache during rapid pan/zoom on 4K+ canvases, snapping back to 1:1 on release. Never reduces quality while drawing. */
  navigationDraftPreview: boolean;
  animateSelectionAnts: boolean;
}

export interface MemoryPressureEventDetail {
  level?: 'moderate' | 'critical';
  /** Fraction of undo/redo memory to release (0.1 - 1.0). Defaults to 0.5 (moderate) or 0.75 (critical). */
  ratio?: number;
  /** False: let go of caches only, every undo step stays */
  trimHistory?: boolean;
  source?: string;
}

export interface MemoryTelemetrySnapshot {
  gpuVramBytes: number;
  gpuVramBudgetBytes: number;
  gpuActiveTiles: number;
  gpuBudgetTiles: number;
  gpuColdTiles: number;
  /** Playback pictures and spare texture pages: made again when needed */
  cacheBytes: number;
  processBytes: number | null;
  systemFreeBytes: number | null;
  undoBytes: number;
  undoBudgetBytes: number;
  undoSteps: number;
  redoSteps: number;
  storageUsageBytes: number | null;
  storageQuotaBytes: number | null;
  storageLowSpace: boolean;
  updatedAt: number;
}

export const LUMINA_MEMORY_PRESSURE_EVENT = 'lumina-memory-pressure';
export const PERFORMANCE_STORAGE_KEY = 'atelier_performance_settings_v1';
export const UNDO_MEMORY_BUDGET_PRESETS_MB = [256, 512, 768, 1024, 1536, 2048] as const;

export const DEFAULT_PERFORMANCE_SETTINGS: PerformanceSettings = Object.freeze({
  undoMemoryBudgetMode: 'auto',
  undoMemoryBudgetMb: 768,
  showPerformanceStatusBar: false,
  showPerformanceInInfo: true,
  navigationDraftPreview: false,
  animateSelectionAnts: true,
});

const settingsListeners = new Set<() => void>();
let cachedRaw: string | null | undefined = undefined;
let cachedSettings: PerformanceSettings = DEFAULT_PERFORMANCE_SETTINGS;

export function clampUndoMemoryBudgetMb(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_PERFORMANCE_SETTINGS.undoMemoryBudgetMb;
  return Math.max(UNDO_BUDGET_MIN_MB, Math.min(UNDO_BUDGET_MAX_MB, Math.round(num)));
}

export function normalizePerformanceSettings(raw: unknown): PerformanceSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PERFORMANCE_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const undoMemoryBudgetMode: UndoMemoryBudgetMode =
    obj.undoMemoryBudgetMode === 'custom' ? 'custom' : 'auto';
  const undoMemoryBudgetMb = clampUndoMemoryBudgetMb(obj.undoMemoryBudgetMb);
  const showPerformanceStatusBar =
    typeof obj.showPerformanceStatusBar === 'boolean'
      ? obj.showPerformanceStatusBar
      : DEFAULT_PERFORMANCE_SETTINGS.showPerformanceStatusBar;
  const showPerformanceInInfo =
    typeof obj.showPerformanceInInfo === 'boolean'
      ? obj.showPerformanceInInfo
      : DEFAULT_PERFORMANCE_SETTINGS.showPerformanceInInfo;
  const navigationDraftPreview =
    typeof obj.navigationDraftPreview === 'boolean'
      ? obj.navigationDraftPreview
      : DEFAULT_PERFORMANCE_SETTINGS.navigationDraftPreview;
  const animateSelectionAnts = typeof obj.animateSelectionAnts === 'boolean'
    ? obj.animateSelectionAnts
    : DEFAULT_PERFORMANCE_SETTINGS.animateSelectionAnts;
  return { undoMemoryBudgetMode, undoMemoryBudgetMb, showPerformanceStatusBar, showPerformanceInInfo, navigationDraftPreview, animateSelectionAnts };
}

function readStorageRaw(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(PERFORMANCE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getPerformanceSettings(): PerformanceSettings {
  const raw = readStorageRaw();
  if (raw === cachedRaw) return cachedSettings;
  cachedRaw = raw;
  if (!raw) {
    cachedSettings = DEFAULT_PERFORMANCE_SETTINGS;
    return cachedSettings;
  }
  try {
    cachedSettings = normalizePerformanceSettings(JSON.parse(raw));
  } catch {
    cachedSettings = DEFAULT_PERFORMANCE_SETTINGS;
  }
  return cachedSettings;
}

export function setPerformanceSettings(patch: Partial<PerformanceSettings>): PerformanceSettings {
  const next = normalizePerformanceSettings({ ...getPerformanceSettings(), ...patch });
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedSettings = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PERFORMANCE_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage quota or private-mode write errors
  }
  for (const listener of settingsListeners) listener();
  return next;
}

export function subscribePerformanceSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function resolveUndoMemoryBudgetBytes(
  settings: PerformanceSettings = getPerformanceSettings(),
  profile: { memoryTier: DeviceMemoryTier } = detectConstrainedDevice(),
): number {
  if (settings.undoMemoryBudgetMode === 'custom') {
    return clampUndoMemoryBudgetMb(settings.undoMemoryBudgetMb) * 1024 * 1024;
  }
  return computeDefaultUndoMemoryBudgetBytes(profile);
}

const DEFAULT_TELEMETRY: MemoryTelemetrySnapshot = Object.freeze({
  gpuVramBytes: 0,
  gpuVramBudgetBytes: 0,
  gpuActiveTiles: 0,
  gpuBudgetTiles: 0,
  gpuColdTiles: 0,
  cacheBytes: 0,
  processBytes: null,
  systemFreeBytes: null,
  undoBytes: 0,
  undoBudgetBytes: computeDefaultUndoMemoryBudgetBytes(),
  undoSteps: 0,
  redoSteps: 0,
  storageUsageBytes: null,
  storageQuotaBytes: null,
  storageLowSpace: false,
  updatedAt: 0,
});

const telemetryListeners = new Set<() => void>();
let telemetrySnapshot: MemoryTelemetrySnapshot = DEFAULT_TELEMETRY;

export function getMemoryTelemetrySnapshot(): MemoryTelemetrySnapshot {
  return telemetrySnapshot;
}

export function publishMemoryTelemetry(patch: Partial<MemoryTelemetrySnapshot>): MemoryTelemetrySnapshot {
  const next: MemoryTelemetrySnapshot = {
    ...telemetrySnapshot,
    ...patch,
    updatedAt: patch.updatedAt ?? Date.now(),
  };
  const same =
    next.gpuVramBytes === telemetrySnapshot.gpuVramBytes &&
    next.gpuVramBudgetBytes === telemetrySnapshot.gpuVramBudgetBytes &&
    next.gpuActiveTiles === telemetrySnapshot.gpuActiveTiles &&
    next.gpuBudgetTiles === telemetrySnapshot.gpuBudgetTiles &&
    next.gpuColdTiles === telemetrySnapshot.gpuColdTiles &&
    next.cacheBytes === telemetrySnapshot.cacheBytes &&
    next.processBytes === telemetrySnapshot.processBytes &&
    next.systemFreeBytes === telemetrySnapshot.systemFreeBytes &&
    next.undoBytes === telemetrySnapshot.undoBytes &&
    next.undoBudgetBytes === telemetrySnapshot.undoBudgetBytes &&
    next.undoSteps === telemetrySnapshot.undoSteps &&
    next.redoSteps === telemetrySnapshot.redoSteps &&
    next.storageUsageBytes === telemetrySnapshot.storageUsageBytes &&
    next.storageQuotaBytes === telemetrySnapshot.storageQuotaBytes &&
    next.storageLowSpace === telemetrySnapshot.storageLowSpace;
  if (same) return telemetrySnapshot;
  telemetrySnapshot = next;
  for (const listener of telemetryListeners) listener();
  return telemetrySnapshot;
}

export function subscribeMemoryTelemetry(listener: () => void): () => void {
  telemetryListeners.add(listener);
  return () => {
    telemetryListeners.delete(listener);
  };
}

export function dispatchMemoryPressure(detail: MemoryPressureEventDetail = {}): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent<MemoryPressureEventDetail>(LUMINA_MEMORY_PRESSURE_EVENT, { detail }));
}

export function formatMegabytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  return `${mb.toFixed(2)} MB`;
}
