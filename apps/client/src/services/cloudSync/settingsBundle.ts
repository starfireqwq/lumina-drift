import type { AtelierBrushPreset } from '@atelier/shared';
import { MAX_SYNC_FILE_BYTES } from './types.ts';

export const SYNCABLE_PREF_KEYS = Object.freeze([
  'atelier_surface_style', 'atelier_glass_opacity', 'atelier_lumina_glow_settings',
  'atelier_language', 'atelier_theme', 'atelier_custom_theme', 'atelier_theme_anim', 'atelier_motion_mode', 'atelier_ui_scale',
  'atelier_ui_font_scale', 'atelier_ui_font_preset',
  'atelier_lasso_stabilizer_v1', 'atelier_lasso_stabilizer_config_v3', 'atelier_stylus_pressure_curve',
  'atelier_global_pressure_smoothing', 'atelier_simulated_pressure_settings', 'atelier_custom_shortcuts',
  'atelier_touch_floating_bars_v1', 'atelier_touch_float_panels_v1', 'atelier_touch_gestures_v1',
  'atelier_touch_tool_order_v1', 'atelier_touch_simple_mode_v1', 'atelier_color_history_v1',
  'atelier_color_wheel_layout_v1', 'atelier_popup_wheel_v1', 'atelier_swatches_v1',
]);

const sensitive = /token|auth|password|secret|session|credential|cookie|webdav|cloud[-_]?sync/i;

export function isSafePreferenceKey(key: string): boolean {
  return !sensitive.test(key) && SYNCABLE_PREF_KEYS.includes(key);
}

export interface SettingsBundleData {
  version: 1;
  deviceId: string;
  exportedAt: number;
  brushes: AtelierBrushPreset[];
  prefs: Record<string, string>;
}

function safePreferences(storage: Record<string, string>) {
  const prefs: Record<string, string> = {};
  for (const key of SYNCABLE_PREF_KEYS) {
    if (!isSafePreferenceKey(key) || !Object.prototype.hasOwnProperty.call(storage, key)) continue;
    const value = storage[key];
    if (typeof value !== 'string') continue;
    // Structured preferences can themselves contain untrusted keys.
    if (/^\s*[\[{]/.test(value)) {
      try {
        JSON.parse(value, (name, item) => {
          if (sensitive.test(name) || dangerousKey(name)) throw new Error('Unsafe preference');
          return item;
        });
      } catch { continue; }
    }
    prefs[key] = value;
  }
  return prefs;
}

function dangerousKey(key: string) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function selectNewBrushes(
  brushes: AtelierBrushPreset[],
  existing: readonly AtelierBrushPreset[],
  builtIns: ReadonlySet<string>,
): AtelierBrushPreset[] {
  const ids = new Set(existing.map(brush => brush.id));
  return brushes.filter(brush => {
    if (!brush || typeof brush.id !== 'string' || !brush.id.trim() || dangerousKey(brush.id)
      || ids.has(brush.id) || builtIns.has(brush.id)
      || typeof brush.name !== 'string' || !brush.name.trim() || !brush.properties
      || typeof brush.properties !== 'object' || Array.isArray(brush.properties)
      || !Number.isFinite(brush.properties.size) || typeof brush.properties.color !== 'string'
      || (brush.tipUrls !== undefined && !validUrls(brush.tipUrls))
      || (brush.properties.tipUrls !== undefined && !validUrls(brush.properties.tipUrls))
      || (brush.tags !== undefined && (!Array.isArray(brush.tags) || brush.tags.some(tag => typeof tag !== 'string')))) {
      return false;
    }
    ids.add(brush.id);
    return true;
  });
}

function validUrls(value: unknown) {
  return Array.isArray(value) && value.every(url => typeof url === 'string');
}

function cleanBrushes(brushes: AtelierBrushPreset[]) {
  return selectNewBrushes(brushes, [], new Set());
}

export function buildSettingsBundlePayload(input: {
  brushes: AtelierBrushPreset[];
  storage: Record<string, string>;
  deviceId: string;
}): SettingsBundleData {
  return {
    version: 1, deviceId: input.deviceId, exportedAt: Date.now(),
    brushes: cleanBrushes(input.brushes), prefs: safePreferences(input.storage),
  };
}

export function parseSettingsBundleBytes(bytes: Uint8Array): SettingsBundleData {
  if (bytes.length > MAX_SYNC_FILE_BYTES) throw new Error('Settings bundle too large');
  const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    (key, value) => dangerousKey(key) ? undefined : value);
  if (bundle?.version !== 1 || typeof bundle.deviceId !== 'string' || !Number.isFinite(bundle.exportedAt)
    || !Array.isArray(bundle.brushes) || !bundle.prefs || typeof bundle.prefs !== 'object' || Array.isArray(bundle.prefs)) {
    throw new Error('Invalid settings bundle');
  }
  return {
    version: 1, deviceId: bundle.deviceId, exportedAt: bundle.exportedAt,
    brushes: cleanBrushes(bundle.brushes), prefs: safePreferences(bundle.prefs),
  };
}

async function brushServices() {
  const [library, shared] = await Promise.all([import('../brushLibrary.ts'), import('@atelier/shared')]);
  const builtIns = new Set(shared.DEFAULT_COMMUNITY_PRESETS.map(brush => brush.id));
  return { ...library, builtIns };
}

export async function exportCurrentSettingsBundle(deviceId: string): Promise<Uint8Array> {
  const { getBrushLibrary, updateBrushLibrary, wholeBrushes, builtIns } = await brushServices();
  // Wait for IndexedDB initialization and queued edits before reading the synchronous snapshot.
  await updateBrushLibrary(library => library);
  const brushes = await wholeBrushes(getBrushLibrary().brushes.filter(brush => !builtIns.has(brush.id)));
  const storage: Record<string, string> = {};
  for (const key of SYNCABLE_PREF_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) storage[key] = value;
  }
  const payload = buildSettingsBundlePayload({ brushes, storage, deviceId });
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (bytes.length > MAX_SYNC_FILE_BYTES) throw new Error('Settings bundle too large');
  return bytes;
}

export async function importSettingsBundleBytes(bytes: Uint8Array): Promise<{
  importedBrushes: number;
  appliedPrefs: number;
}> {
  const { brushes, prefs } = parseSettingsBundleBytes(bytes);
  let importedBrushes = 0;
  if (brushes.length) {
    const { updateBrushLibrary, brushGroup, builtIns } = await brushServices();
    await updateBrushLibrary(library => {
      const additions = selectNewBrushes(brushes, library.brushes, builtIns);
      importedBrushes = additions.length;
      if (!importedBrushes) return library;
      return {
        brushes: [...library.brushes, ...additions],
        groups: [...new Set([...library.groups, ...additions.map(brushGroup)])],
      };
    });
  }
  let appliedPrefs = 0;
  for (const [key, value] of Object.entries(prefs)) {
    localStorage.setItem(key, value);
    appliedPrefs++;
  }
  return { importedBrushes, appliedPrefs };
}
