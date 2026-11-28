export interface AutoSaveSettings {
  enabled: boolean;
  intervalMinutes: number;
  /** Empty string means use the platform default autosave directory. */
  directory: string;
}

export const AUTOSAVE_STORAGE_KEY = 'atelier_autosave_settings_v1';
export const AUTOSAVE_MIN_MINUTES = 1;
export const AUTOSAVE_MAX_MINUTES = 120;
export const AUTOSAVE_PRESET_MINUTES = [1, 3, 5, 10, 15, 30, 60] as const;

export const DEFAULT_AUTOSAVE_SETTINGS: AutoSaveSettings = Object.freeze({
  enabled: true,
  intervalMinutes: 5,
  directory: '',
});

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined = undefined;
let cachedSnapshot: AutoSaveSettings = DEFAULT_AUTOSAVE_SETTINGS;

export function clampAutoSaveMinutes(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_AUTOSAVE_SETTINGS.intervalMinutes;
  return Math.max(AUTOSAVE_MIN_MINUTES, Math.min(AUTOSAVE_MAX_MINUTES, Math.round(num)));
}

export function normalizeAutoSaveSettings(raw: unknown): AutoSaveSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUTOSAVE_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AUTOSAVE_SETTINGS.enabled;
  const intervalMinutes = clampAutoSaveMinutes(obj.intervalMinutes);
  const directory = typeof obj.directory === 'string' ? obj.directory.trim() : '';
  return { enabled, intervalMinutes, directory };
}

function readStorageRaw(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(AUTOSAVE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getAutoSaveSettings(): AutoSaveSettings {
  const raw = readStorageRaw();
  if (raw === cachedRaw) return cachedSnapshot;
  cachedRaw = raw;
  if (!raw) {
    cachedSnapshot = DEFAULT_AUTOSAVE_SETTINGS;
    return cachedSnapshot;
  }
  try {
    cachedSnapshot = normalizeAutoSaveSettings(JSON.parse(raw));
  } catch {
    cachedSnapshot = DEFAULT_AUTOSAVE_SETTINGS;
  }
  return cachedSnapshot;
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

export function setAutoSaveSettings(patch: Partial<AutoSaveSettings>): AutoSaveSettings {
  const next = normalizeAutoSaveSettings({ ...getAutoSaveSettings(), ...patch });
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedSnapshot = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTOSAVE_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage quota / private-mode write errors
  }
  notifyListeners();
  return next;
}

export function resetAutoSaveSettings(): AutoSaveSettings {
  return setAutoSaveSettings(DEFAULT_AUTOSAVE_SETTINGS);
}

export function subscribeAutoSaveSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Generates a safe flat `.lumina` filename for automatic recovery backups in the autosave folder.
 */
export function buildAutoSaveFilename(canvasTitle: string, canvasId: string): string {
  const baseTitle = (canvasTitle || 'artwork')
    .replace(/\.(lumina|psd|kra)$/i, '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 64) || 'artwork';
  const safeId = (canvasId || 'canvas')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(-12) || 'canvas';
  return `${baseTitle}_${safeId}.autosave.lumina`;
}
