/**
 * Phase 3.2: 自訂漸層映射預設集持久化與「從目前色票組載入色帶」工具
 */
import { buildGradientStopsFromColors, type GradientMapStop } from '@atelier/shared';
import { colorHistoryStore } from '../services/colorHistoryStore';

export const CUSTOM_GRADIENT_PRESETS_STORAGE_KEY = 'lumina_custom_gradient_presets_v1';
const MAX_CUSTOM_GRADIENT_PRESETS = 32;

export interface CustomGradientPreset {
  id: string;
  name: string;
  stops: GradientMapStop[];
  createdAt: number;
}

function sanitizeStops(raw: unknown): GradientMapStop[] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const stops: GradientMapStop[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const offset = Number(obj.offset);
    const color = typeof obj.color === 'string' ? obj.color.trim() : '';
    if (!Number.isFinite(offset) || !/^#[0-9a-f]{6}$/i.test(color)) continue;
    stops.push({
      offset: Math.max(0, Math.min(1, Math.round(offset * 1000) / 1000)),
      color: color.toLowerCase(),
    });
  }
  if (stops.length < 2) return null;
  return stops.sort((a, b) => a.offset - b.offset).slice(0, 16);
}

export function loadCustomGradientPresets(): CustomGradientPreset[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CustomGradientPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 40) : '';
      const stops = sanitizeStops(obj.stops);
      if (!id || !name || !stops) continue;
      out.push({
        id,
        name,
        stops,
        createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now(),
      });
      if (out.length >= MAX_CUSTOM_GRADIENT_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomGradientPreset(name: string, stops: GradientMapStop[]): CustomGradientPreset[] {
  const cleanName = name.trim().slice(0, 40);
  const cleanStops = sanitizeStops(stops);
  const existing = loadCustomGradientPresets();
  if (!cleanName || !cleanStops) return existing;

  const entry: CustomGradientPreset = {
    id: `cgp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    stops: cleanStops,
    createdAt: Date.now(),
  };
  const next = [entry, ...existing].slice(0, MAX_CUSTOM_GRADIENT_PRESETS);
  try {
    localStorage.setItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota error
  }
  return next;
}

/**
 * Takes some gradients out and puts others in with one write. Returns the new ones, or null (changing nothing)
 * when they would not all fit. Throws when the write fails.
 */
export function replaceCustomGradientPresets(
  removeIds: readonly string[], add: ReadonlyArray<{ name: string; stops: GradientMapStop[] }>,
): CustomGradientPreset[] | null {
  if (!removeIds.length && !add.length) return [];
  const stamp = Date.now();
  const created = add.flatMap(({ name, stops }, index): CustomGradientPreset[] => {
    const cleanName = name.trim().slice(0, 40);
    const cleanStops = sanitizeStops(stops);
    if (!cleanName || !cleanStops) return [];
    return [{
      id: `cgp_${stamp.toString(36)}_${index}${Math.random().toString(36).slice(2, 6)}`, name: cleanName, stops: cleanStops, createdAt: stamp,
    }];
  });
  const next = [...created, ...loadCustomGradientPresets().filter((preset) => !removeIds.includes(preset.id))];
  if (created.length && next.length > MAX_CUSTOM_GRADIENT_PRESETS) return null;
  localStorage.setItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY, JSON.stringify(next));
  return created;
}

export function deleteCustomGradientPreset(id: string): CustomGradientPreset[] {
  const next = loadCustomGradientPresets().filter((p) => p.id !== id);
  try {
    localStorage.setItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

/**
 * Reads the currently active swatch palette set from ColorWheelStudio / colorHistoryStore
 * and converts its colors (sorted by luminance) into GradientMapStop entries.
 */
export function buildGradientStopsFromActivePalette(): { stops: GradientMapStop[]; sourceName: string } | null {
  const state = colorHistoryStore.getState();
  const activeSet =
    state.pinnedSets.find((s) => s.id === state.activeSetId) ?? state.pinnedSets[0];
  const paletteColors = activeSet?.colors.map((c) => c.hex) ?? [];
  const sourceColors = paletteColors.length >= 2 ? paletteColors : state.history;
  if (sourceColors.length < 2) return null;
  return {
    stops: buildGradientStopsFromColors(sourceColors, { sortByLuminance: true }),
    sourceName: activeSet?.name || 'Palette',
  };
}
