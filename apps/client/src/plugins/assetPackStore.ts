/**
 * v1.9.0 M8 — Community Asset Pack Store (社群整合資源包一鍵安裝與乾淨卸載)
 *
 * Supports installing verified JSON bundles combining:
 *  - Brush presets (`brushes`) -> persisted in `brushLibrary`
 *  - Color palettes (`palettes`) -> persisted in `colorHistoryStore`
 *  - Gradient presets (`gradients`) -> persisted in `gradientPresetStore`
 *  - Seamless paper textures (`paperTextures`) -> persisted in `lumina_pack_paper_textures_v1` & applicable to canvas
 *
 * Every installed asset ID is tracked under `lumina_installed_asset_packs_v1` so uninstalling
 * a pack cleanly removes every brush, palette, gradient, and paper texture it added.
 */
import { MAX_BRUSH_SIZE, type AtelierBrushPreset, type GradientMapStop, type PaperTextureBlendMode, type PaperTextureKind } from '@atelier/shared';
import { updateBrushLibrary } from '../services/brushLibrary';
import { colorHistoryStore } from '../services/colorHistoryStore';
import {
  CUSTOM_GRADIENT_PRESETS_STORAGE_KEY,
  replaceCustomGradientPresets,
} from '../utils/gradientPresetStore';
import { PAPER_TEXTURE_KIND_LIST, PAPER_TEXTURE_SIZE, paperTextureRgba } from '../engine/paperTexture';

export const ASSET_PACK_STORAGE_KEY = 'lumina_installed_asset_packs_v1';
export const PACK_PAPER_TEXTURES_STORAGE_KEY = 'lumina_pack_paper_textures_v1';
export const MAX_ASSET_PACK_BYTES = 512 * 1024;
export const MAX_INSTALLED_ASSET_PACKS = 24;

export interface AssetPackBrushSpec {
  id: string;
  name: string;
  category?: string;
  size: number;
  opacity: number;
  hardness: number;
  spacing?: number;
  flow?: number;
  smoothing?: number;
  pressureSize?: boolean;
  pressureOpacity?: boolean;
  textureId?: string;
  textureStrength?: number;
}

export interface AssetPackPaletteSpec {
  id: string;
  name: string;
  colors: Array<{ hex: string; name?: string } | string>;
}

export interface AssetPackGradientSpec {
  id: string;
  name: string;
  stops: GradientMapStop[];
}

export interface AssetPackPaperTextureSpec {
  id: string;
  name: string;
  kind: PaperTextureKind;
  strength: number;
  scale: number;
  blendMode: PaperTextureBlendMode;
}

export interface CommunityAssetPackManifest {
  format: 'lumina-asset-pack';
  schemaVersion: 1;
  id: string;
  name: string;
  i18nName?: Record<string, string>;
  description: string;
  i18nDescription?: Record<string, string>;
  author: string;
  version: string;
  tags?: string[];
  brushes: AssetPackBrushSpec[];
  palettes: AssetPackPaletteSpec[];
  gradients: AssetPackGradientSpec[];
  paperTextures: AssetPackPaperTextureSpec[];
}

export interface InstalledAssetPackRecord {
  manifest: CommunityAssetPackManifest;
  sha256: string;
  installedAt: number;
  installedBrushIds: string[];
  installedPaletteIds: string[];
  installedGradientIds: string[];
  installedPaperTextureIds: string[];
}

const listeners = new Set<() => void>();
let cachedRecords: InstalledAssetPackRecord[] | null = null;

function notify() {
  cachedRecords = null;
  for (const l of listeners) l();
}

export function subscribeAssetPacks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;

function safeStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Strictly validates and normalizes an untrusted JSON asset pack before consent preview & install.
 */
export function parseAssetPack(raw: unknown): CommunityAssetPackManifest {
  if (!raw || typeof raw !== 'object') throw new Error('Asset pack must be a JSON object.');
  const r = raw as Record<string, unknown>;
  if (r.format !== 'lumina-asset-pack') {
    throw new Error('Asset pack format must be "lumina-asset-pack".');
  }
  const id = safeStr(r.id, 64);
  if (!ID_RE.test(id)) throw new Error('Invalid asset pack id.');
  const name = safeStr(r.name, 80);
  if (!name) throw new Error('Asset pack requires a name.');
  const version = safeStr(r.version, 30);
  if (!version) throw new Error('Asset pack requires a version.');
  const author = safeStr(r.author, 60) || 'Community';
  const description = safeStr(r.description, 320);

  const brushes: AssetPackBrushSpec[] = [];
  if (Array.isArray(r.brushes)) {
    for (const item of r.brushes.slice(0, 32)) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      const bid = safeStr(b.id, 64);
      const bname = safeStr(b.name, 60);
      if (!bid || !bname) continue;
      brushes.push({
        id: bid,
        name: bname,
        category: safeStr(b.category, 40) || name,
        size: clampNum(b.size, 18, 1, MAX_BRUSH_SIZE),
        opacity: clampNum(b.opacity, 1, 0.05, 1),
        hardness: clampNum(b.hardness, 0.85, 0, 1),
        spacing: clampNum(b.spacing, 0.12, 0.02, 2),
        flow: clampNum(b.flow, 1, 0.05, 1),
        smoothing: clampNum(b.smoothing, 0.35, 0, 1),
        pressureSize: typeof b.pressureSize === 'boolean' ? b.pressureSize : true,
        pressureOpacity: typeof b.pressureOpacity === 'boolean' ? b.pressureOpacity : undefined,
        textureId: typeof b.textureId === 'string' ? b.textureId.slice(0, 40) : undefined,
        textureStrength: typeof b.textureStrength === 'number' ? clampNum(b.textureStrength, 0.4, 0, 1) : undefined,
      });
    }
  }

  const palettes: AssetPackPaletteSpec[] = [];
  if (Array.isArray(r.palettes)) {
    for (const item of r.palettes.slice(0, 16)) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const pid = safeStr(p.id, 64);
      const pname = safeStr(p.name, 60);
      if (!pid || !pname || !Array.isArray(p.colors)) continue;
      const colors: Array<{ hex: string; name?: string }> = [];
      for (const c of p.colors.slice(0, 64)) {
        if (typeof c === 'string' && HEX_RE.test(c.trim())) {
          colors.push({ hex: c.trim().toLowerCase() });
        } else if (c && typeof c === 'object') {
          const co = c as Record<string, unknown>;
          const hx = typeof co.hex === 'string' ? co.hex.trim().toLowerCase() : '';
          if (HEX_RE.test(hx)) {
            const cname = safeStr(co.name, 32);
            colors.push(cname ? { hex: hx, name: cname } : { hex: hx });
          }
        }
      }
      if (colors.length > 0) palettes.push({ id: pid, name: pname, colors });
    }
  }

  const gradients: AssetPackGradientSpec[] = [];
  if (Array.isArray(r.gradients)) {
    for (const item of r.gradients.slice(0, 16)) {
      if (!item || typeof item !== 'object') continue;
      const g = item as Record<string, unknown>;
      const gid = safeStr(g.id, 64);
      const gname = safeStr(g.name, 40);
      if (!gid || !gname || !Array.isArray(g.stops)) continue;
      const stops: GradientMapStop[] = [];
      for (const s of g.stops.slice(0, 16)) {
        if (!s || typeof s !== 'object') continue;
        const so = s as Record<string, unknown>;
        const colorHex = typeof so.color === 'string' ? so.color.trim().toLowerCase() : '';
        if (!HEX_RE.test(colorHex)) continue;
        stops.push({
          offset: clampNum(so.offset, 0, 0, 1),
          color: colorHex,
        });
      }
      if (stops.length >= 2) {
        gradients.push({ id: gid, name: gname, stops: stops.sort((a, b) => a.offset - b.offset) });
      }
    }
  }

  const validKinds = new Set<string>(PAPER_TEXTURE_KIND_LIST);
  const validBlends = new Set<PaperTextureBlendMode>(['multiply', 'overlay', 'soft-light']);
  const paperTextures: AssetPackPaperTextureSpec[] = [];
  if (Array.isArray(r.paperTextures)) {
    for (const item of r.paperTextures.slice(0, 16)) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const tid = safeStr(t.id, 64);
      const tname = safeStr(t.name, 60);
      const kind = typeof t.kind === 'string' && validKinds.has(t.kind) ? (t.kind as PaperTextureKind) : 'coldPress';
      const blendMode =
        typeof t.blendMode === 'string' && validBlends.has(t.blendMode as PaperTextureBlendMode)
          ? (t.blendMode as PaperTextureBlendMode)
          : 'multiply';
      if (!tid || !tname) continue;
      paperTextures.push({
        id: tid,
        name: tname,
        kind,
        strength: clampNum(t.strength, 0.35, 0.05, 1),
        scale: clampNum(t.scale, 1, 0.25, 4),
        blendMode,
      });
    }
  }

  if (brushes.length === 0 && palettes.length === 0 && gradients.length === 0 && paperTextures.length === 0) {
    throw new Error('Asset pack must include at least one brush, palette, gradient, or paper texture.');
  }

  return {
    format: 'lumina-asset-pack',
    schemaVersion: 1,
    id,
    name,
    i18nName: r.i18nName && typeof r.i18nName === 'object' ? (r.i18nName as Record<string, string>) : undefined,
    description,
    i18nDescription: r.i18nDescription && typeof r.i18nDescription === 'object' ? (r.i18nDescription as Record<string, string>) : undefined,
    author,
    version,
    tags: Array.isArray(r.tags) ? r.tags.filter((x): x is string => typeof x === 'string').slice(0, 12) : undefined,
    brushes,
    palettes,
    gradients,
    paperTextures,
  };
}

export function getInstalledAssetPacks(): InstalledAssetPackRecord[] {
  if (cachedRecords) return cachedRecords;
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ASSET_PACK_STORAGE_KEY);
    if (!raw) {
      cachedRecords = [];
      return cachedRecords;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedRecords = [];
      return cachedRecords;
    }
    cachedRecords = parsed.filter((item): item is InstalledAssetPackRecord => Boolean(item && typeof item === 'object' && item.manifest?.id));
    return cachedRecords;
  } catch {
    cachedRecords = [];
    return cachedRecords;
  }
}

function writeInstalledAssetPacks(records: InstalledAssetPackRecord[]): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(ASSET_PACK_STORAGE_KEY, JSON.stringify(records));
  }
  notify();
}

export interface StoredPackPaperTexture extends AssetPackPaperTextureSpec {
  packId: string;
  storageId: string;
}

export function getPackPaperTextures(): StoredPackPaperTexture[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PACK_PAPER_TEXTURES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredPackPaperTexture[]) : [];
  } catch {
    return [];
  }
}

function writePackPaperTextures(items: StoredPackPaperTexture[]): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PACK_PAPER_TEXTURES_STORAGE_KEY, JSON.stringify(items));
  }
}

/** A paper as a picture the brush can use as its grain; null outside a browser */
function paperPicture(kind: PaperTextureKind): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PAPER_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(paperTextureRgba(kind)), PAPER_TEXTURE_SIZE, PAPER_TEXTURE_SIZE), 0, 0);
  return canvas.toDataURL('image/png');
}

/** `textureId` names one of the pack's own papers or a built-in kind; a strength alone uses the usual grain */
function brushGrain(pack: CommunityAssetPackManifest, spec: AssetPackBrushSpec) {
  const paper = pack.paperTextures.find((p) => p.id === spec.textureId);
  const kind = paper?.kind ?? PAPER_TEXTURE_KIND_LIST.find((k) => k === spec.textureId);
  const density = spec.textureStrength ?? (kind ? paper?.strength ?? 0.4 : 0);
  if (density <= 0) return null;
  return { density, scale: paper?.scale ?? 1, picture: kind ? paperPicture(kind) : null };
}

export function toAtelierBrushPreset(pack: CommunityAssetPackManifest, spec: AssetPackBrushSpec): AtelierBrushPreset {
  const fullId = `pack_${pack.id}__${spec.id}`;
  const minSize = spec.pressureSize === false ? spec.size : Math.max(1, Math.round(spec.size * 0.15));
  const grain = brushGrain(pack, spec);
  return {
    id: fullId,
    name: spec.name,
    category: spec.category || pack.name,
    author: pack.author,
    version: pack.version,
    description: pack.description,
    createdAt: Date.now(),
    properties: {
      size: spec.size,
      minSize,
      color: '#111827',
      opacity: spec.opacity,
      flow: spec.flow ?? 1,
      hardness: spec.hardness,
      spacing: spec.spacing ?? 0.12,
      isEraser: false,
      stabilizerLevel: Math.round((spec.smoothing ?? 0.35) * 10),
      scatter: 0,
      ...(spec.pressureOpacity === undefined ? {} : { dynamics: { opacity: { pressure: spec.pressureOpacity, min: 0 } } }),
      ...(grain ? { textureDensity: grain.density, textureScale: grain.scale } : {}),
    },
    ...(grain?.picture ? { textureDataUrl: grain.picture } : {}),
  };
}

export type AssetPackFailure = 'tooManyPacks' | 'gradientsFull' | 'storage';

/** Why a pack could not be changed; everything is as it was before */
export class AssetPackError extends Error {
  readonly code: AssetPackFailure;
  constructor(code: AssetPackFailure, cause?: unknown) {
    super(cause instanceof Error ? cause.message : code, { cause });
    this.name = 'AssetPackError';
    this.code = code;
  }
}

/**
 * Swaps everything `old` put in for what `next` brings (either may be missing). Each library changes in one
 * write; when one of them fails the ones already changed go back, so a pack is never left half installed.
 */
async function swapAssetPack(
  packId: string, old: InstalledAssetPackRecord | undefined, next: CommunityAssetPackManifest | null, sha256: string,
): Promise<InstalledAssetPackRecord | null> {
  const oldBrushIds = new Set(old?.installedBrushIds);
  const brushes = next?.brushes.map((spec) => toAtelierBrushPreset(next, spec)) ?? [];
  const brushGroups = next?.brushes.map((spec) => spec.category || next.name) ?? [];
  const papers: StoredPackPaperTexture[] = next?.paperTextures.map((spec) => ({ ...spec, packId, storageId: `pack_${packId}__${spec.id}` })) ?? [];
  const oldPaperIds = new Set(old?.installedPaperTextureIds);

  const undo: Array<() => void | Promise<unknown>> = [];
  const restoreItem = (key: string) => {
    const before = localStorage.getItem(key);
    undo.push(() => { if (before === null) localStorage.removeItem(key); else localStorage.setItem(key, before); });
  };
  try {
    // The brush library is the only big and slow one: nothing else is touched until it has been written
    if ((brushes.length || oldBrushIds.size) && typeof indexedDB !== 'undefined') {
      const ids = new Set([...oldBrushIds, ...brushes.map((brush) => brush.id)]);
      const oldGroups = new Set(old?.manifest.brushes.map((spec) => spec.category || old.manifest.name));
      let replaced: AtelierBrushPreset[] = [];
      let groupsBefore: string[] = [];
      await updateBrushLibrary((library) => {
        replaced = library.brushes.filter((brush) => ids.has(brush.id));
        groupsBefore = library.groups;
        const kept = [...library.brushes.filter((brush) => !ids.has(brush.id)), ...brushes];
        const groups = library.groups.filter((group) => !oldGroups.has(group) || kept.some((brush) => brush.category === group));
        return { brushes: kept, groups: [...new Set([...groups, ...brushGroups])] };
      });
      undo.push(() => updateBrushLibrary((library) => ({
        brushes: [...library.brushes.filter((brush) => !ids.has(brush.id)), ...replaced],
        groups: groupsBefore,
      })));
    }

    const palettesBefore = colorHistoryStore.getState();
    const palettes = colorHistoryStore.replacePinnedSets(old?.installedPaletteIds ?? [], next?.palettes ?? []);
    undo.push(() => colorHistoryStore.restorePinnedSets(palettesBefore));

    restoreItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY);
    const gradients = replaceCustomGradientPresets(old?.installedGradientIds ?? [], next?.gradients ?? []);
    if (!gradients) throw new AssetPackError('gradientsFull');

    if (papers.length || oldPaperIds.size) {
      restoreItem(PACK_PAPER_TEXTURES_STORAGE_KEY);
      writePackPaperTextures([...getPackPaperTextures().filter((paper) => paper.packId !== packId && !oldPaperIds.has(paper.storageId)), ...papers]);
    }

    const record: InstalledAssetPackRecord | null = next && {
      manifest: next,
      sha256,
      installedAt: Date.now(),
      installedBrushIds: brushes.map((brush) => brush.id),
      installedPaletteIds: palettes.map((palette) => palette.id),
      installedGradientIds: gradients.map((gradient) => gradient.id),
      installedPaperTextureIds: papers.map((paper) => paper.storageId),
    };
    const others = getInstalledAssetPacks().filter((entry) => entry.manifest.id !== packId);
    writeInstalledAssetPacks(record ? [record, ...others] : others);
    return record;
  } catch (cause) {
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch (error) {
        console.error('[assetPackStore] Could not put a library back:', error);
      }
    }
    notify();
    throw cause instanceof AssetPackError ? cause : new AssetPackError('storage', cause);
  }
}

// One change at a time, so two quick presses never work from the same old state
let packWork: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = packWork.then(work);
  packWork = result.catch(() => {});
  return result;
}

/** Installs a verified pack, or replaces the version that is there. A failure leaves the old version in place. */
export const installAssetPack = (manifest: CommunityAssetPackManifest, sha256: string): Promise<InstalledAssetPackRecord> =>
  inTurn(async () => {
    const installed = getInstalledAssetPacks();
    const old = installed.find((entry) => entry.manifest.id === manifest.id);
    if (!old && installed.length >= MAX_INSTALLED_ASSET_PACKS) throw new AssetPackError('tooManyPacks');
    return (await swapAssetPack(manifest.id, old, manifest, sha256))!;
  });

/** Takes out every brush, palette, gradient and paper texture the pack put in */
export const uninstallAssetPack = (packId: string): Promise<boolean> =>
  inTurn(async () => {
    const old = getInstalledAssetPacks().find((entry) => entry.manifest.id === packId);
    if (!old) return false;
    await swapAssetPack(packId, old, null, '');
    return true;
  });
