import {
  CANVAS_UNITS,
  clampDpi,
  getPresetSeparationOptions,
  type CanvasUnit,
  type CmykPrintPresetId,
  type CmykSeparationOptions,
} from '@atelier/shared';
import type { ExportFormat } from './ExportEngine';
import {
  DEFAULT_EXPORT_PROTECTION,
  normalizeExportProtection,
  type ExportProtectionSettings,
} from './exportWatermark';
import type { ExportResampleMethod, ExportResizeMode } from './imageExportMetadata';
import type { ExportImageOptionsState } from '../components/ExportImageSettingsPanel';

export const EXPORT_PRESETS_STORAGE_KEY = 'atelier_export_presets_v1';
export const MAX_USER_EXPORT_PRESETS = 40;

export interface ExportPresetImageOptions {
  resizeMode: ExportResizeMode;
  scalePercent: number;
  widthValue: number;
  heightValue: number;
  unit: CanvasUnit;
  lockAspect: boolean;
  dpi: number;
  resample: ExportResampleMethod;
  quality: number;
  transparent: boolean;
}

export interface ExportPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  createdAt: number;
  updatedAt: number;
  format: ExportFormat;
  imageOpts: ExportPresetImageOptions;
  bakePaper: boolean;
  iccChoice: string;
  cmykOpts?: CmykSeparationOptions;
  protection: ExportProtectionSettings;
}

export interface ExportPresetDraft {
  id?: string;
  name: string;
  format: ExportFormat;
  imageOpts: Omit<ExportImageOptionsState, 'showPreview'> | ExportPresetImageOptions;
  bakePaper: boolean;
  iccChoice: string;
  cmykOpts?: CmykSeparationOptions;
  protection: ExportProtectionSettings;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VALID_EXPORT_FORMATS: ReadonlySet<ExportFormat> = new Set<ExportFormat>([
  'lumina',
  'psd',
  'cmyk_tiff',
  'cmyk_psd',
  'ora',
  'kra',
  'svg',
  'merged_png',
  'jpeg',
  'webp',
  'transparent_png',
  'bmp',
  'tga',
  'layers_zip',
]);

const VALID_UNITS: ReadonlySet<CanvasUnit> = new Set<CanvasUnit>(CANVAS_UNITS);

const VALID_CMYK_PRESETS: ReadonlySet<CmykPrintPresetId> = new Set<CmykPrintPresetId>([
  'japan-color-2001-coated',
  'fogra39',
  'us-web-coated-swop',
  'custom',
]);

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore private mode / SSR
  }
  return null;
}

export function sanitizePresetImageOptions(
  raw?: Partial<ExportPresetImageOptions> | null,
  format: ExportFormat = 'merged_png',
): ExportPresetImageOptions {
  const r = raw ?? {};
  const resizeMode: ExportResizeMode = r.resizeMode === 'dimensions' ? 'dimensions' : 'scale';
  const unit: CanvasUnit = typeof r.unit === 'string' && VALID_UNITS.has(r.unit as CanvasUnit)
    ? (r.unit as CanvasUnit)
    : 'px';
  const resample: ExportResampleMethod = r.resample === 'pixelated' ? 'pixelated' : 'smooth';
  const transparentDefault = format === 'transparent_png';
  return {
    resizeMode,
    scalePercent: clamp(Math.round(Number(r.scalePercent ?? 100)), 1, 400),
    widthValue: Math.max(1, Number(r.widthValue) || 1920),
    heightValue: Math.max(1, Number(r.heightValue) || 1080),
    unit,
    lockAspect: r.lockAspect !== false,
    dpi: clampDpi(Number(r.dpi ?? 300)),
    resample,
    quality: clamp(Math.round(Number(r.quality ?? 92)), 10, 100),
    transparent: typeof r.transparent === 'boolean' ? r.transparent : transparentDefault,
  };
}

function sanitizeCmykOpts(raw?: Partial<CmykSeparationOptions> | null): CmykSeparationOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const presetId: CmykPrintPresetId =
    typeof raw.presetId === 'string' && VALID_CMYK_PRESETS.has(raw.presetId as CmykPrintPresetId)
      ? (raw.presetId as CmykPrintPresetId)
      : 'japan-color-2001-coated';
  const base = presetId === 'custom'
    ? getPresetSeparationOptions('japan-color-2001-coated')
    : getPresetSeparationOptions(presetId);
  return {
    ...base,
    presetId,
    blackGeneration: raw.blackGeneration === 'ucr' ? 'ucr' : 'gcr',
    blackStrength: clamp(Number(raw.blackStrength ?? base.blackStrength), 0, 1),
    blackStart: clamp(Number(raw.blackStart ?? base.blackStart), 0, 0.9),
    tacLimit: clamp(Math.round(Number(raw.tacLimit ?? base.tacLimit)), 180, 400),
    enforceTacLimit: raw.enforceTacLimit !== false,
  };
}

export function sanitizeExportPreset(raw: unknown): ExportPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 64) : '';
  if (!id || !name) return null;
  const format: ExportFormat =
    typeof r.format === 'string' && VALID_EXPORT_FORMATS.has(r.format as ExportFormat)
      ? (r.format as ExportFormat)
      : 'merged_png';
  const now = Date.now();
  const createdAt = Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : now;
  const updatedAt = Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : createdAt;
  const iccChoice = typeof r.iccChoice === 'string' && r.iccChoice.trim() ? r.iccChoice.trim() : 'srgb';
  return {
    id,
    name,
    builtIn: Boolean(r.builtIn),
    createdAt,
    updatedAt,
    format,
    imageOpts: sanitizePresetImageOptions(r.imageOpts as Partial<ExportPresetImageOptions> | undefined, format),
    bakePaper: r.bakePaper !== false,
    iccChoice,
    cmykOpts: sanitizeCmykOpts(r.cmykOpts as Partial<CmykSeparationOptions> | undefined),
    protection: normalizeExportProtection(r.protection as Partial<ExportProtectionSettings> | undefined),
  };
}

export const BUILTIN_EXPORT_PRESETS: readonly ExportPreset[] = Object.freeze([
  {
    id: 'builtin-web-png',
    name: 'Web PNG (100%, sRGB)',
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
    format: 'merged_png',
    imageOpts: {
      resizeMode: 'scale',
      scalePercent: 100,
      widthValue: 1920,
      heightValue: 1080,
      unit: 'px',
      lockAspect: true,
      dpi: 72,
      resample: 'smooth',
      quality: 92,
      transparent: false,
    },
    bakePaper: true,
    iccChoice: 'srgb',
    protection: { ...DEFAULT_EXPORT_PROTECTION },
  },
  {
    id: 'builtin-transparent-png',
    name: 'Transparent PNG (Alpha)',
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
    format: 'transparent_png',
    imageOpts: {
      resizeMode: 'scale',
      scalePercent: 100,
      widthValue: 1920,
      heightValue: 1080,
      unit: 'px',
      lockAspect: true,
      dpi: 300,
      resample: 'smooth',
      quality: 92,
      transparent: true,
    },
    bakePaper: false,
    iccChoice: 'srgb',
    protection: { ...DEFAULT_EXPORT_PROTECTION },
  },
  {
    id: 'builtin-print-300-png',
    name: 'Print Master PNG (300 PPI)',
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
    format: 'merged_png',
    imageOpts: {
      resizeMode: 'scale',
      scalePercent: 100,
      widthValue: 1920,
      heightValue: 1080,
      unit: 'px',
      lockAspect: true,
      dpi: 300,
      resample: 'smooth',
      quality: 100,
      transparent: false,
    },
    bakePaper: true,
    iccChoice: 'srgb',
    protection: { ...DEFAULT_EXPORT_PROTECTION },
  },
  {
    id: 'builtin-social-webp',
    name: 'Social Preview WebP (85%)',
    builtIn: true,
    createdAt: 0,
    updatedAt: 0,
    format: 'webp',
    imageOpts: {
      resizeMode: 'scale',
      scalePercent: 50,
      widthValue: 1280,
      heightValue: 720,
      unit: 'px',
      lockAspect: true,
      dpi: 72,
      resample: 'smooth',
      quality: 85,
      transparent: false,
    },
    bakePaper: true,
    iccChoice: 'srgb',
    protection: { ...DEFAULT_EXPORT_PROTECTION },
  },
]);

export function loadUserExportPresets(storage: StorageLike | null = getDefaultStorage()): ExportPreset[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(EXPORT_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.presets)
        ? parsed.presets
        : [];
    const seen = new Set<string>();
    const out: ExportPreset[] = [];
    for (const item of list) {
      const clean = sanitizeExportPreset(item);
      if (!clean || clean.builtIn || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push({ ...clean, builtIn: false });
      if (out.length >= MAX_USER_EXPORT_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveUserExportPresets(
  presets: readonly ExportPreset[],
  storage: StorageLike | null = getDefaultStorage(),
): ExportPreset[] {
  const clean: ExportPreset[] = [];
  const seen = new Set<string>();
  for (const item of presets) {
    const sanitized = sanitizeExportPreset(item);
    if (!sanitized || sanitized.builtIn || seen.has(sanitized.id)) continue;
    seen.add(sanitized.id);
    clean.push({ ...sanitized, builtIn: false });
    if (clean.length >= MAX_USER_EXPORT_PRESETS) break;
  }
  if (storage) {
    try {
      storage.setItem(
        EXPORT_PRESETS_STORAGE_KEY,
        JSON.stringify({ version: 1, presets: clean }),
      );
    } catch {
      // ignore storage quota errors
    }
  }
  return clean;
}

export function listAllExportPresets(storage: StorageLike | null = getDefaultStorage()): ExportPreset[] {
  return [...BUILTIN_EXPORT_PRESETS, ...loadUserExportPresets(storage)];
}

export function generateExportPresetId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `exp_${crypto.randomUUID().slice(0, 12)}`;
    }
  } catch {
    // ignore
  }
  return `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createExportPreset(draft: ExportPresetDraft, now = Date.now()): ExportPreset {
  const cleanName = draft.name.trim().slice(0, 64) || 'Preset';
  return {
    id: draft.id && !draft.id.startsWith('builtin-') ? draft.id : generateExportPresetId(),
    name: cleanName,
    builtIn: false,
    createdAt: now,
    updatedAt: now,
    format: VALID_EXPORT_FORMATS.has(draft.format) ? draft.format : 'merged_png',
    imageOpts: sanitizePresetImageOptions(draft.imageOpts, draft.format),
    bakePaper: Boolean(draft.bakePaper),
    iccChoice: draft.iccChoice || 'srgb',
    cmykOpts: draft.cmykOpts ? sanitizeCmykOpts(draft.cmykOpts) : undefined,
    protection: normalizeExportProtection(draft.protection),
  };
}

/**
 * Inserts or updates a user export preset. If another user preset shares the same
 * trimmed name (case-insensitive) or id, updates it in place while preserving createdAt.
 */
export function upsertExportPreset(
  existingUserPresets: readonly ExportPreset[],
  draft: ExportPresetDraft,
  now = Date.now(),
): { presets: ExportPreset[]; saved: ExportPreset } {
  const cleanName = draft.name.trim().slice(0, 64);
  if (!cleanName) {
    throw new Error('Preset name cannot be empty');
  }
  const lower = cleanName.toLowerCase();
  const matchIndex = existingUserPresets.findIndex(
    (p) => !p.builtIn && ((draft.id && p.id === draft.id) || p.name.trim().toLowerCase() === lower),
  );
  if (matchIndex >= 0) {
    const prev = existingUserPresets[matchIndex];
    const updated: ExportPreset = {
      ...createExportPreset({ ...draft, id: prev.id, name: cleanName }, now),
      createdAt: prev.createdAt,
      updatedAt: now,
    };
    const next = existingUserPresets.slice();
    next[matchIndex] = updated;
    return { presets: next, saved: updated };
  }
  const created = createExportPreset({ ...draft, name: cleanName }, now);
  const next = [created, ...existingUserPresets].slice(0, MAX_USER_EXPORT_PRESETS);
  return { presets: next, saved: created };
}

export function deleteExportPreset(
  existingUserPresets: readonly ExportPreset[],
  presetId: string,
): ExportPreset[] {
  return existingUserPresets.filter((p) => p.id !== presetId && !p.builtIn);
}

/**
 * Converts a saved preset's image options into live ExportImageOptionsState for a given canvas.
 * When resizeMode === 'scale', width/height reflect the target canvas dimensions rather than
 * stale numbers saved from another canvas.
 */
export function applyPresetToImageOptions(
  preset: ExportPreset,
  canvasWidth: number,
  canvasHeight: number,
  canvasDpi: number,
  currentShowPreview = false,
): ExportImageOptionsState {
  const safeW = Math.max(1, Math.round(canvasWidth));
  const safeH = Math.max(1, Math.round(canvasHeight));
  const opts = sanitizePresetImageOptions(preset.imageOpts, preset.format);
  if (opts.resizeMode === 'scale') {
    return {
      ...opts,
      widthValue: safeW,
      heightValue: safeH,
      unit: 'px',
      dpi: opts.dpi || clampDpi(canvasDpi || 300),
      showPreview: currentShowPreview,
    };
  }
  return {
    ...opts,
    showPreview: currentShowPreview,
  };
}
