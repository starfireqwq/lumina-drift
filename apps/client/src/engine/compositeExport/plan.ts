/**
 * 合成腳本匯出: turns the layer tree into a description of compositions for a compositing app
 * (one comp per shot, a precomp per animation folder and per folder, one PNG per drawing that is
 * shown) plus the list of pictures to render. Pure: no canvas, no DOM; the workspace renders the jobs.
 */
import {
  evaluateCameraFrame, computeCameraCanvasToOutputMatrix, evaluateTransformKeyframes, findCameraLayer, hasActiveLayerEffects,
  isActiveFilterMask,
  multiplyAffine, normalizeCameraMeta, shotFoldersOf, transformToAffineMatrix, IDENTITY_AFFINE,
  type Affine2D, type LayerModel,
} from '@atelier/shared';
import { celEntriesOf, celLayerOf, isAnimationFolder, normalizeTimelineLabels, trackLength, MAX_TIMELINE_FRAMES } from '../AnimationEngine';

export const COMPOSITE_FORMAT = 'lumina-composite';

export type CompositeScope = 'canvas' | 'current' | 'film' | 'each';

export interface CompositeExportOptions {
  scope: CompositeScope;
  /** The shot shown now ('current') */
  currentShotId?: string | null;
  /** Every frame as its own picture, for compositing without the script (no time remapping) */
  fullSequence?: boolean;
  /** Folders become plain layers in their parent comp instead of precomps */
  flattenFolders?: boolean;
  /** Clipped layers: baked into the layer they clip to (default), or kept and masked by it */
  clipMode?: 'bake' | 'matte';
}

export interface CompositeFootage {
  id: string;
  /** Path of the file (or the first file of a sequence) inside the package */
  path: string;
  kind: 'still' | 'sequence' | 'audio';
  frames?: number;
}

/** One transform key: anchor at the layer's 0,0 (layers are canvas sized), so the matrix maps straight on */
export interface CompositeTransformKey {
  frame: number;
  px: number;
  py: number;
  sx: number;
  sy: number;
  rot: number;
  opacity: number;
}

export interface CompositeLayer {
  name: string;
  footage?: string;
  comp?: string;
  /** Where the source's own frame 0 sits in the comp */
  start: number;
  inFrame: number;
  outFrame: number;
  enabled: boolean;
  /** 0–100 */
  opacity: number;
  blend: string;
  /** Time remapping as hold keys: [comp frame, source frame] */
  remap?: Array<[number, number]>;
  transform?: CompositeTransformKey[];
  /** Masked by the layer right below it in this comp (a clipping layer kept apart) */
  clipToBelow?: boolean;
  /** Paper colour under everything */
  solid?: string;
  audio?: { volume: number; muted: boolean };
  label?: string | null;
}

export interface CompositeComp {
  id: string;
  name: string;
  width: number;
  height: number;
  frames: number;
  /** Top first */
  layers: CompositeLayer[];
  markers: Array<{ frame: number; text: string }>;
  /** Project panel folder it goes in */
  bin: 'main' | 'precomp';
}

export interface CompositeDoc {
  format: typeof COMPOSITE_FORMAT;
  version: 1;
  name: string;
  fps: number;
  width: number;
  height: number;
  bgColor: string;
  footage: CompositeFootage[];
  comps: CompositeComp[];
  /** Comps to open when the script is done (the film, or each shot) */
  open: string[];
}

/** What to draw for one picture: these layers (and what they hold) on their own */
export interface CompositeRenderUnit {
  key: string;
  show: string[];
  /** Drawn at full opacity with normal blending (their own opacity and blend go to the comp layer) */
  neutral: string[];
  /**
   * Merged picture: the layers drawn exactly as the canvas shows them at this frame (keys, drawings,
   * keyed adjustments), each with its own eye, opacity and blend
   */
  frame?: number;
  /** Shot the frame belongs to */
  shot?: string | null;
  /** Folders around the layers that keep their own eye, opacity and blend (they were opened up into this comp) */
  keep?: string[];
  /** Drawn on the paper colour (the bottom of a scene) */
  paper?: boolean;
}

export interface CompositeRenderJob {
  path: string;
  unit: CompositeRenderUnit;
}

export interface CompositeAudioJob {
  path: string;
  assetId: string;
}

/** Why layers were merged: the comp app cannot show this one the same way */
export type CompositeMergeCause = 'adjustment' | 'blend' | 'clip' | 'folder';

export type CompositeNote =
  | { kind: 'merged'; name: string; cause: CompositeMergeCause; into: string; count: number }
  | { kind: 'empty' };

export interface CompositePlan {
  doc: CompositeDoc;
  renders: CompositeRenderJob[];
  audio: CompositeAudioJob[];
  notes: CompositeNote[];
}

type Layer = Pick<LayerModel, 'id' | 'parentId' | 'name' | 'layerType' | 'sortOrder' | 'isVisible' | 'opacity' | 'blendMode' | 'clipToBelow' | 'meta'>;

const AE_BLEND: Record<string, string> = {
  'linear-dodge': 'ADD', glow: 'ADD', normal: 'NORMAL', multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', darken: 'DARKEN', lighten: 'LIGHTEN',
  'color-dodge': 'COLOR_DODGE', 'color-burn': 'COLOR_BURN', 'linear-burn': 'LINEAR_BURN', 'darker-color': 'DARKER_COLOR',
  'lighter-color': 'LIGHTER_COLOR', 'hard-light': 'HARD_LIGHT', 'soft-light': 'SOFT_LIGHT', 'vivid-light': 'VIVID_LIGHT',
  'linear-light': 'LINEAR_LIGHT', 'pin-light': 'PIN_LIGHT', 'hard-mix': 'HARD_MIX', difference: 'DIFFERENCE',
  exclusion: 'EXCLUSION', subtract: 'SUBTRACT', divide: 'DIVIDE', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR',
  luminosity: 'LUMINOSITY', add: 'ADD',
};

/**
 * Modes whose maths are the same in both programs (8/16 bit, blending not linearised). The rest
 * (soft light, the hue family, darker/lighter colour, hard mix, pin/vivid light, subtract, divide)
 * differ in small ways, so layers using them are merged into a picture instead of changing colour.
 */
const EXACT_BLEND = new Set([
  'NORMAL', 'MULTIPLY', 'SCREEN', 'ADD', 'DARKEN', 'LIGHTEN', 'DIFFERENCE', 'EXCLUSION', 'OVERLAY', 'HARD_LIGHT',
  'COLOR_DODGE', 'COLOR_BURN', 'LINEAR_BURN', 'LINEAR_LIGHT',
]);

/** True when the comp app draws this blend mode exactly as Lumina does */
export function exactCompositeBlend(mode: string | null | undefined): boolean {
  const b = compositeBlend(mode);
  return Boolean(b && EXACT_BLEND.has(b));
}

/** The compositing app's blend mode for a Lumina one (null: it has none) */
export function compositeBlend(mode: string | null | undefined): string | null {
  const key = String(mode || 'normal').toLowerCase().replace(/_/g, '-');
  return AE_BLEND[key] ?? null;
}

const pad = (n: number) => String(n).padStart(5, '0');
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);

/** Matrix → keys the comp layer understands (skew from nested rotations with uneven scale is dropped) */
export function affineToKey(m: Affine2D, frame: number, opacity: number): CompositeTransformKey {
  const sx = Math.hypot(m.a, m.b) || 1e-6;
  const det = m.a * m.d - m.b * m.c;
  return {
    frame,
    px: round(m.tx),
    py: round(m.ty),
    sx: round(sx * 100),
    sy: round((det / sx) * 100),
    rot: round((Math.atan2(m.b, m.a) * 180) / Math.PI),
    opacity: round(Math.max(0, Math.min(1, opacity)) * 100),
  };
}
const round = (v: number) => Math.round(v * 1000) / 1000;

/** The track's drawing at each frame: 0 = nothing, 1… = the n-th distinct drawing (first appearance order) */
export function trackDrawings(layers: readonly Layer[], folderId: string, frames: number): { cels: string[]; perFrame: number[] } {
  const entries = celEntriesOf(layers as never, folderId);
  const cels: string[] = [];
  const indexOf = new Map<string, number>();
  const perFrame: number[] = [];
  let i = 0;
  let cursor = 0;
  for (let f = 0; f < frames; f += 1) {
    while (i < entries.length && !(entries[i].open && i === entries.length - 1) && f >= cursor + (entries[i].gapBefore ?? 0) + entries[i].hold) {
      cursor += (entries[i].gapBefore ?? 0) + entries[i].hold;
      i += 1;
    }
    const e = entries[i];
    const start = e ? cursor + (e.gapBefore ?? 0) : Infinity;
    const id = e && f >= start ? celLayerOf(e) : null;
    if (!id) { perFrame.push(0); continue; }
    let idx = indexOf.get(id);
    if (idx === undefined) {
      cels.push(id);
      idx = cels.length;
      indexOf.set(id, idx);
    }
    perFrame.push(idx);
  }
  return { cels, perFrame };
}

/** Hold keys only where the drawing changes */
export function remapKeys(perFrame: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  perFrame.forEach((v, f) => { if (f === 0 || v !== perFrame[f - 1]) out.push([f, v]); });
  return out;
}

export function sceneLength(layers: readonly Layer[], all: readonly Layer[]): number {
  let set = 0;
  let auto = 1;
  for (const l of layers) {
    if (!isAnimationFolder(l as never)) continue;
    const own = Number(l.meta?.animation?.length) || 0;
    if (own > set) set = own;
    auto = Math.max(auto, trackLength(celEntriesOf(all as never, l.id)));
  }
  return Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(set > 0 ? set : auto)));
}

const isSpecial = (l: Layer) => Boolean(l.meta?.camera || l.meta?.audio || l.meta?.subtitle);

function layersByParent<T extends Pick<LayerModel, 'parentId' | 'sortOrder'>>(layers: readonly T[]): Map<string | null, T[]> {
  const children = new Map<string | null, T[]>();
  for (const l of layers) {
    const k = l.parentId ?? null;
    if (!children.has(k)) children.set(k, []);
    children.get(k)!.push(l);
  }
  for (const list of children.values()) list.sort((a, b) => b.sortOrder - a.sortOrder); // top first
  return children;
}

/** Clipped render roots whose base is outside the unit. */
export function soloClipRoots(
  all: readonly Pick<LayerModel, 'id' | 'parentId' | 'sortOrder' | 'clipToBelow' | 'layerType'>[],
  show: readonly string[],
): Set<string> {
  const shown = new Set(show);
  const solo = new Set<string>();
  if (!all.some((l) => l.clipToBelow && shown.has(l.id))) return solo;

  for (const siblings of layersByParent(all).values()) {
    let baseId: string | undefined;
    for (let i = siblings.length - 1; i >= 0; i -= 1) {
      const l = siblings[i];
      if (l.layerType === 'mask') continue;
      if (!l.clipToBelow) baseId = l.id;
      else if (baseId !== undefined && shown.has(l.id) && !shown.has(baseId)) solo.add(l.id);
    }
  }
  return solo;
}

export function planCompositeExport(
  allLayers: readonly Layer[],
  canvas: { title?: string; width: number; height: number; bgColor?: string | null },
  options: CompositeExportOptions,
): CompositePlan {
  const all = allLayers.filter((l) => l.layerType !== 'mask' || l.parentId);
  const W = canvas.width;
  const H = canvas.height;
  const children = layersByParent(all);
  const kidsOf = (id: string | null) => (children.get(id) ?? []).filter((l) => l.layerType !== 'mask');
  const firstFolder = all.find((l) => isAnimationFolder(l as never));
  const fps = Math.max(1, Math.min(120, Math.round(Number(firstFolder?.meta?.animation?.fps) || 12)));
  const bgColor = canvas.bgColor || '#FFFFFF';
  const name = (canvas.title || 'Lumina').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').trim() || 'Lumina';

  const footage: CompositeFootage[] = [];
  const comps: CompositeComp[] = [];
  const renders: CompositeRenderJob[] = [];
  const audio: CompositeAudioJob[] = [];
  const notes: CompositeNote[] = [];
  const noted = new Set<string>();
  const note = (n: CompositeNote, key: string) => { if (!noted.has(key)) { noted.add(key); notes.push(n); } };
  let compSeq = 0;
  let footSeq = 0;
  const newComp = (compName: string, frames: number, bin: CompositeComp['bin'], w = W, h = H): CompositeComp => {
    const comp: CompositeComp = { id: `c${++compSeq}`, name: compName, width: w, height: h, frames, layers: [], markers: [], bin };
    comps.push(comp);
    return comp;
  };
  const stills = new Map<string, string>();
  const stillFootage = (unit: CompositeRenderUnit, label: string): string => {
    const known = stills.get(unit.key);
    if (known) return known;
    const id = `f${++footSeq}`;
    const path = `footage/${id}_${safe(label) || 'layer'}.png`;
    footage.push({ id, path, kind: 'still' });
    renders.push({ path, unit });
    stills.set(unit.key, id);
    return id;
  };

  /** Every frame as its own picture (the unit drawn as the canvas shows it at that frame) */
  const sequenceOf = (unit: CompositeRenderUnit, frames: number, label: string): string => {
    const known = stills.get(`seq:${unit.key}`);
    if (known) return known;
    const id = `f${++footSeq}`;
    const dir = `footage/${id}_${safe(label) || 'merged'}`;
    for (let f = 0; f < frames; f += 1) renders.push({ path: `${dir}/frame_${pad(f)}.png`, unit: { ...unit, key: `${unit.key}@${f}`, frame: f } });
    footage.push({ id, path: `${dir}/frame_${pad(0)}.png`, kind: 'sequence', frames });
    stills.set(`seq:${unit.key}`, id);
    return id;
  };
  const blendName = (l: Layer) => compositeBlend(l.blendMode) ?? 'NORMAL';
  const isNormal = (l: Layer) => blendName(l) === 'NORMAL';
  const localAt = (l: Layer, f: number) => {
    const kfs = l.meta?.keyframes;
    if (!kfs?.length) return { m: IDENTITY_AFFINE, o: 1 };
    const ev = evaluateTransformKeyframes(kfs, f, W / 2, H / 2);
    return { m: transformToAffineMatrix(ev), o: ev.opacity };
  };
  /** Per-frame keys over the span the keys cover (outside it the comp app holds the end values) */
  const keysFor = (chain: readonly Layer[], frames: number): CompositeTransformKey[] | undefined => {
    const keyed = chain.filter((l) => l.meta?.keyframes?.length);
    if (!keyed.length) return undefined;
    let lo = Infinity;
    let hi = -Infinity;
    for (const l of keyed) for (const k of l.meta!.keyframes!) { lo = Math.min(lo, k.frame); hi = Math.max(hi, k.frame); }
    lo = Math.max(0, Math.floor(lo));
    hi = Math.min(frames - 1, Math.ceil(hi));
    if (hi < lo) { lo = 0; hi = 0; }
    const out: CompositeTransformKey[] = [];
    for (let f = lo; f <= hi; f += 1) {
      let m = IDENTITY_AFFINE;
      let o = 1;
      for (const l of chain) { const t = localAt(l, f); m = multiplyAffine(m, t.m); o *= t.o; }
      out.push(affineToKey(m, f, o));
    }
    return out;
  };
  /** Layers clipped onto `base` (the run of clipping layers right above it) */
  const clippedOnto = (siblings: readonly Layer[], base: Layer): Layer[] => {
    const at = siblings.indexOf(base);
    const out: Layer[] = [];
    for (let i = at - 1; i >= 0 && siblings[i].clipToBelow; i -= 1) out.push(siblings[i]);
    return out;
  };
  const descendants = (id: string): Layer[] => {
    const out: Layer[] = [];
    const walk = (k: string) => { for (const c of children.get(k) ?? []) { out.push(c); walk(c.id); } };
    walk(id);
    return out;
  };
  const hasMask = (l: Layer) => (children.get(l.id) ?? []).some((c) => c.layerType === 'mask' && c.isVisible !== false);
  const hasEffects = (l: Layer) => hasActiveLayerEffects((l.meta as { effects?: Parameters<typeof hasActiveLayerEffects>[0] } | undefined)?.effects)
    || Boolean((l.meta as LayerModel['meta'])?.filterMasks?.some(isActiveFilterMask));
  const moves = (l: Layer) => Boolean(l.meta?.keyframes?.length || isAnimationFolder(l as never)
    || (l.meta as { adjustmentKeys?: unknown[] } | undefined)?.adjustmentKeys?.length);
  /** Anything in these layers (or inside them) that changes from frame to frame */
  const animated = (ls: readonly Layer[]) => ls.some((l) => moves(l) || descendants(l.id).some(moves));
  /** Lumina draws these folders on their own first (the rest let their layers blend straight through) */
  const isolatedFolder = (g: Layer, siblings: readonly Layer[]) => {
    const i = siblings.indexOf(g);
    return (g.blendMode && g.blendMode !== 'normal') || hasEffects(g) || Boolean(g.clipToBelow) || (i > 0 && Boolean(siblings[i - 1].clipToBelow));
  };
  const bakeClips = options.clipMode !== 'matte';
  // Only a plain layer can carry the layers clipped onto it in its own picture
  const canCarry = (b: Layer | undefined) => Boolean(b && b.layerType !== 'group' && b.layerType !== 'adjustment' && !isSpecial(b));
  const outerOpacity = (outer: readonly Layer[]) => outer.reduce((o, g) => o * (g.opacity ?? 1), 1);

  /** One thing the comp gets: a layer (with what is clipped onto it), a folder, or an animation folder */
  type Entry = { l: Layer; outer: Layer[]; clips: Layer[] };
  /**
   * `list` (siblings, top first) as comp entries. Folders that let their layers blend straight
   * through are opened up when drawing them on their own would look different (or when asked to).
   */
  const expand = (list: readonly Layer[], outer: readonly Layer[]): Entry[] => {
    const out: Entry[] = [];
    const baseOf = (l: Layer) => list.slice(list.indexOf(l) + 1).find((b) => !b.clipToBelow);
    for (const l of list) {
      if (isSpecial(l)) continue;
      if (l.clipToBelow && bakeClips && canCarry(baseOf(l))) continue; // folded into the layer it clips to
      if (l.layerType === 'group' && !isAnimationFolder(l as never) && !isolatedFolder(l, list)
          && (options.flattenFolders || !standsAlone(l))) {
        out.push(...expand(kidsOf(l.id), [...outer, l]));
        continue;
      }
      out.push({ l, outer: [...outer], clips: bakeClips && canCarry(l) && !l.clipToBelow ? clippedOnto(list, l) : [] });
    }
    return out;
  };
  /** A see-through folder looks the same as a precomp when it is fully opaque, unmasked and holds only normal layers */
  const standsAlone = (g: Layer): boolean => (g.opacity ?? 1) >= 1 && !hasMask(g)
    && expand(kidsOf(g.id), []).every((e) => isNormal(e.l) && e.clips.every(isNormal) && !whyNotExact(e));
  /** Why the comp app could not show this entry exactly as Lumina does (null: it can) */
  const whyNotExact = (e: Entry): CompositeMergeCause | null => {
    const { l } = e;
    // Hidden: drawn by neither program (its comp layer is switched off)
    if (l.isVisible === false || e.outer.some((g) => g.isVisible === false)) return null;
    if (l.layerType === 'adjustment') return 'adjustment';
    if (!exactCompositeBlend(l.blendMode)) return 'blend';
    if (e.clips.length) {
      // The layer and its clipped layers become one picture: only right when they blend normally
      // and nothing moves them apart or fades them together
      if (!isNormal(l) || e.clips.some((c) => c.layerType !== 'adjustment' && !isNormal(c))) return 'clip';
      if (outerOpacity(e.outer) < 1 || [l, ...e.clips, ...e.outer].some((x) => x.meta?.keyframes?.length)) return 'clip';
    }
    if (l.clipToBelow && bakeClips) return 'clip'; // what it clips to cannot carry it
    if (isAnimationFolder(l as never)) {
      if (hasEffects(l) || hasMask(l)) return 'folder';
      if (descendants(l.id).some((c) => c.layerType !== 'group' && c.layerType !== 'mask' && !isNormal(c))) return 'blend';
    }
    return null;
  };

  type Scene = { root: boolean; shot: string | null };
  /**
   * Comp layers for `list` (siblings, top first). Everything from the bottom up to the highest entry
   * the comp app cannot show exactly is merged into one picture drawn by Lumina itself.
   */
  const layersFor = (list: readonly Layer[], frames: number, scene: Scene): { layers: CompositeLayer[]; merged: boolean } => {
    const entries = expand(list, []);
    const cut = entries.findIndex((e) => whyNotExact(e));
    const layers = (cut < 0 ? entries : entries.slice(0, cut)).map((e) => entryLayer(e, frames, scene));
    if (cut >= 0) layers.push(mergedLayer(entries.slice(cut), frames, scene));
    return { layers, merged: cut >= 0 };
  };

  const base = (e: Entry, frames: number): CompositeLayer => {
    const { l, outer } = e;
    return {
      name: l.name || 'Layer',
      start: 0,
      inFrame: 0,
      outFrame: frames,
      enabled: outer.every((g) => g.isVisible !== false) && l.isVisible !== false,
      opacity: round(Math.max(0, Math.min(1, (l.opacity ?? 1) * outerOpacity(outer))) * 100),
      blend: blendName(l),
      transform: keysFor([...outer, l], frames),
      label: (l.meta as { paletteColor?: string | null } | undefined)?.paletteColor ?? null,
    };
  };

  const entryLayer = (e: Entry, frames: number, scene: Scene): CompositeLayer => {
    const { l, clips } = e;
    const clipFlag = l.clipToBelow ? { clipToBelow: true } : {};
    if (isAnimationFolder(l as never)) {
      const pre = newComp(l.name || 'Animation', frames, 'precomp');
      pre.layers.push(trackLayer(l, frames));
      for (const lab of normalizeTimelineLabels(l.meta?.animation?.labels)) if (lab.frame < frames) pre.markers.push({ frame: lab.frame, text: lab.text });
      return { ...base(e, frames), comp: pre.id, ...clipFlag };
    }
    if (l.layerType === 'group') {
      if (hasEffects(l) || hasMask(l)) {
        // Its effects and mask act on everything inside together: one picture of the whole folder
        const unit: CompositeRenderUnit = { key: `folder:${l.id}`, show: [l.id], neutral: [l.id], shot: scene.shot };
        const id = animated(descendants(l.id)) ? sequenceOf(unit, frames, l.name) : stillFootage({ ...unit, frame: 0 }, l.name);
        return { ...base(e, frames), footage: id, ...clipFlag };
      }
      const pre = newComp(l.name || 'Folder', frames, 'precomp');
      pre.layers = layersFor(kidsOf(l.id), frames, { root: false, shot: scene.shot }).layers;
      return { ...base(e, frames), comp: pre.id, ...clipFlag };
    }
    if (clips.length) {
      // Drawn with their own opacity; the folders opened up around them are fully opaque here
      const unit: CompositeRenderUnit = { key: [l.id, ...clips.map((c) => c.id)].join('+'), show: [l.id, ...clips.map((c) => c.id)], neutral: [] };
      return { ...base(e, frames), opacity: 100, footage: stillFootage(unit, l.name), ...clipFlag };
    }
    const unit: CompositeRenderUnit = { key: l.id, show: [l.id], neutral: [l.id] };
    return { ...base(e, frames), footage: stillFootage(unit, l.name), ...clipFlag };
  };

  /** The bottom of a comp, from `run[0]` down, as Lumina draws it (on the paper at the bottom of a scene) */
  const mergedLayer = (run: Entry[], frames: number, scene: Scene): CompositeLayer => {
    const top = run[0];
    const ids = run.flatMap((e) => [e.l.id, ...e.clips.map((c) => c.id)]);
    const keep = [...new Set(run.flatMap((e) => e.outer.map((g) => g.id)))];
    const into = `${top.l.name || 'Layer'} (merged)`;
    note({ kind: 'merged', name: top.l.name || 'Layer', cause: whyNotExact(top)!, into, count: ids.length }, `merge:${scene.shot}:${top.l.id}`);
    const unit: CompositeRenderUnit = { key: `run:${scene.shot ?? ''}:${scene.root ? 'paper' : ''}:${ids.join('+')}`, show: ids, neutral: [], keep, paper: scene.root, shot: scene.shot };
    const id = animated(run.flatMap((e) => [e.l, ...e.clips, ...e.outer])) ? sequenceOf(unit, frames, into) : stillFootage({ ...unit, frame: 0 }, into);
    return { name: into, footage: id, start: 0, inFrame: 0, outFrame: frames, enabled: true, opacity: 100, blend: 'NORMAL' };
  };

  /** The animation folder's track: its drawings as a sequence, time remapped (or every frame as a file) */
  const trackLayer = (folder: Layer, frames: number): CompositeLayer => {
    const { cels, perFrame } = trackDrawings(all, folder.id, frames);
    const dir = `footage/${`t${++footSeq}`}_${safe(folder.name) || 'track'}`;
    const id = `f${footSeq}`;
    const blank: CompositeRenderUnit = { key: 'blank', show: [], neutral: [] };
    const celUnit = (celId: string): CompositeRenderUnit => ({ key: `cel:${celId}`, show: [celId], neutral: [] });
    if (options.fullSequence) {
      perFrame.forEach((v, f) => renders.push({ path: `${dir}/frame_${pad(f)}.png`, unit: v ? celUnit(cels[v - 1]) : blank }));
      footage.push({ id, path: `${dir}/frame_${pad(0)}.png`, kind: 'sequence', frames });
      return { name: folder.name || 'Track', footage: id, start: 0, inFrame: 0, outFrame: frames, enabled: true, opacity: 100, blend: 'NORMAL' };
    }
    renders.push({ path: `${dir}/cel_${pad(0)}.png`, unit: blank });
    cels.forEach((celId, i) => renders.push({ path: `${dir}/cel_${pad(i + 1)}.png`, unit: celUnit(celId) }));
    footage.push({ id, path: `${dir}/cel_${pad(0)}.png`, kind: 'sequence', frames: cels.length + 1 });
    return {
      name: folder.name || 'Track', footage: id, start: 0, inFrame: 0, outFrame: frames, enabled: true, opacity: 100, blend: 'NORMAL',
      remap: remapKeys(perFrame),
    };
  };

  const audioLayers = (scene: readonly Layer[], frames: number): CompositeLayer[] => {
    const out: CompositeLayer[] = [];
    for (const l of scene) {
      const a = l.meta?.audio;
      if (!a?.localAssetId) continue;
      const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(a.fileName || '')?.[1] || 'wav').toLowerCase();
      const id = `f${++footSeq}`;
      const path = `audio/${id}_${safe(a.fileName.replace(/\.[^.]*$/, '')) || 'audio'}.${ext}`;
      footage.push({ id, path, kind: 'audio' });
      audio.push({ path, assetId: a.localAssetId });
      const startFrame = Math.max(0, Math.round(a.startFrame || 0));
      const trim = Math.max(0, Number(a.trimStartSec) || 0);
      const end = a.endFrame !== undefined ? Math.min(frames, a.endFrame + 1) : frames;
      out.push({
        name: l.name || a.fileName, footage: id, start: round(startFrame - trim * fps), inFrame: startFrame, outFrame: Math.max(startFrame + 1, end),
        enabled: true, opacity: 100, blend: 'NORMAL', audio: { volume: Math.max(0, Math.min(1, a.volume ?? 1)), muted: Boolean(a.muted) },
      });
    }
    return out;
  };

  /** One scene (a shot, or the whole canvas) → its comp, wrapped in a camera comp when it has a camera */
  const sceneComp = (sceneName: string, top: readonly Layer[], every: readonly Layer[], shot: string | null): { comp: CompositeComp; frames: number } => {
    const frames = sceneLength(every, all);
    const comp = newComp(sceneName, frames, 'main');
    const built = layersFor(top, frames, { root: true, shot });
    comp.layers = [...audioLayers(every, frames), ...built.layers];
    // A merged bottom already has the paper in it
    if (!built.merged) comp.layers.push({ name: 'Paper', solid: bgColor, start: 0, inFrame: 0, outFrame: frames, enabled: true, opacity: 100, blend: 'NORMAL' });
    const cam = findCameraLayer(every as never, { visibleOnly: true }) as Layer | null;
    if (!cam?.meta?.camera) return { comp, frames };
    const meta = normalizeCameraMeta(cam.meta.camera, W, H);
    comp.bin = 'precomp';
    const framed = newComp(`${sceneName} (Camera)`, frames, 'main', meta.width, meta.height);
    const keys: CompositeTransformKey[] = [];
    const span = cam.meta?.keyframes?.length ? frames : 1;
    for (let f = 0; f < span; f += 1) {
      const ev = evaluateCameraFrame(meta, cam.meta?.keyframes, f, W, H);
      keys.push(affineToKey(computeCameraCanvasToOutputMatrix(ev, W, H, meta.width, meta.height), f, 1));
    }
    framed.layers.push({ name: sceneName, comp: comp.id, start: 0, inFrame: 0, outFrame: frames, enabled: true, opacity: 100, blend: 'NORMAL', transform: keys });
    return { comp: framed, frames };
  };

  const shots = shotFoldersOf(all as never) as Layer[];
  const sharedTop = kidsOf(null).filter((l) => !shots.includes(l));
  const sceneOf = (shot: Layer) => {
    // The shot's own layers in place of its folder, the shared layers around it
    const top: Layer[] = [];
    for (const l of kidsOf(null)) {
      if (l.id === shot.id) top.push(...kidsOf(shot.id));
      else if (!shots.includes(l)) top.push(l);
    }
    const every: Layer[] = [];
    const walk = (id: string) => { for (const c of children.get(id) ?? []) { every.push(c); walk(c.id); } };
    walk(shot.id);
    for (const s of sharedTop) { every.push(s); walk(s.id); }
    return { top, every };
  };
  const shotName = (s: Layer, i: number) => {
    const num = s.meta?.shot?.number?.trim();
    return [num || String(i + 1), s.name].filter(Boolean).join(' ');
  };

  const open: string[] = [];
  if (!shots.length || options.scope === 'canvas') {
    const top = kidsOf(null).filter((l) => !shots.includes(l));
    const { comp } = sceneComp(name, top, all.filter((l) => !shotFoldersOf([l] as never).length), null);
    open.push(comp.id);
  } else if (options.scope === 'current') {
    const shot = shots.find((s) => s.id === options.currentShotId) ?? shots[0];
    const { top, every } = sceneOf(shot);
    open.push(sceneComp(shotName(shot, shots.indexOf(shot)), top, every, shot.id).comp.id);
  } else {
    const parts: Array<{ comp: CompositeComp; frames: number; label: string }> = [];
    shots.forEach((s, i) => {
      if (options.scope === 'film' && s.meta?.shot?.disabled) return;
      const { top, every } = sceneOf(s);
      const made = sceneComp(shotName(s, i), top, every, s.id);
      parts.push({ ...made, label: shotName(s, i) });
    });
    if (options.scope === 'film' && parts.length) {
      const total = parts.reduce((n, p) => n + p.frames, 0);
      const film = newComp(`${name} (Film)`, total, 'main', parts[0].comp.width, parts[0].comp.height);
      let at = 0;
      const placed: CompositeLayer[] = [];
      for (const p of parts) {
        placed.push({ name: p.label, comp: p.comp.id, start: at, inFrame: at, outFrame: at + p.frames, enabled: true, opacity: 100, blend: 'NORMAL' });
        film.markers.push({ frame: at, text: p.label });
        at += p.frames;
      }
      film.layers = placed.reverse();
      open.push(film.id);
    } else {
      open.push(...parts.map((p) => p.comp.id));
    }
  }
  if (!renders.some((r) => r.unit.show.length)) note({ kind: 'empty' }, 'empty');

  return {
    doc: { format: COMPOSITE_FORMAT, version: 1, name, fps, width: W, height: H, bgColor, footage, comps, open },
    renders,
    audio,
    notes,
  };
}
