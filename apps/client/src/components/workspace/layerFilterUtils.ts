/**
 * Layer panel search & multi-filter bar (圖層搜尋與多維篩選).
 * Pure logic: the panel feeds it the layer list plus a few lookups and gets back which rows to
 * show, which ones really match and which folders must open so every match is reachable.
 */
import { CSP_PALETTE_COLOR_PRESETS, normalizeHexColor, type LayerModel } from '@atelier/shared';

/** Layer kinds the type chips filter on ('folder' covers both group flavours) */
export const LAYER_FILTER_TYPES = ['raster', 'vector', 'text', 'folder', 'adjustment'] as const;
export type LayerFilterType = typeof LAYER_FILTER_TYPES[number];

/** The 8 label colours the colour chips offer (the same presets as the palette colour picker) */
export const LAYER_FILTER_LABEL_COLORS: readonly string[] = CSP_PALETTE_COLOR_PRESETS.map((hex) => hex.toUpperCase());

export interface LayerFilterState {
  query: string;
  visibleOnly: boolean;
  types: readonly LayerFilterType[];
  /** Upper-case #RRGGBB of the chosen label colours (any of them matches) */
  labelColors: readonly string[];
  draftTint: boolean;
  effects: boolean;
  reference: boolean;
  /** Online rooms only: layers the current painter owns */
  mineOnly: boolean;
}

export const EMPTY_LAYER_FILTER: LayerFilterState = Object.freeze({
  query: '',
  visibleOnly: false,
  types: [],
  labelColors: [],
  draftTint: false,
  effects: false,
  reference: false,
  mineOnly: false,
});

export type LayerFilterLayer = Pick<LayerModel, 'id' | 'name' | 'layerType' | 'parentId' | 'isVisible' | 'ownerId' | 'meta'>;

export interface LayerFilterContext {
  /** Whether the layer itself is shown for this viewer (local visibility override included) */
  isShownForMe: (layer: LayerFilterLayer) => boolean;
  /** Effective label (palette) colour shown in the row gutter, or null */
  paletteColorOf: (id: string) => string | null;
  /** True when a draft tint (layer colour) applies to the layer, inherited from a folder or not */
  hasDraftTint: (id: string) => boolean;
  /** True when the layer has visible layer effects (border, glow, shadow, colour overlay) */
  hasEffects: (layer: LayerFilterLayer) => boolean;
  referenceLayerId?: string | null;
  /** Layers marked as reference (several allowed) */
  referenceLayerIds?: readonly string[];
  currentUserId?: string | null;
  /** The "only my layers" chip only exists in online rooms */
  isOnline: boolean;
}

export interface LayerFilterResult {
  active: boolean;
  /** Rows that pass every filter */
  matchIds: Set<string>;
  /** Rows to draw: the matches plus the folders that hold them (shown dimmed as their path) */
  visibleIds: Set<string>;
  /** Folders to show open while filtering so each match is reachable */
  expandIds: Set<string>;
  matchCount: number;
  totalCount: number;
}

const MAX_DEPTH = 32;

/** Lower case, full-width folded to half-width (「ＬＩＮＥ」 finds "line") */
export const normalizeLayerSearchText = (text: string) => text.normalize('NFKC').toLowerCase();

export const splitLayerSearchTerms = (query: string) =>
  normalizeLayerSearchText(query).split(/[\s,，、]+/).map((term) => term.trim()).filter(Boolean);

/**
 * Fuzzy score of one term against a name: a contiguous hit scores best (and more at the start),
 * otherwise the term's characters must appear in order. 0 = no match.
 */
export function fuzzyTermScore(term: string, name: string): number {
  if (!term) return 1;
  const hay = normalizeLayerSearchText(name);
  const needle = normalizeLayerSearchText(term);
  const at = hay.indexOf(needle);
  if (at === 0) return 100 + needle.length;
  if (at > 0) return 80 + needle.length - Math.min(20, at);
  let pos = 0;
  let gaps = 0;
  for (const ch of needle) {
    const next = hay.indexOf(ch, pos);
    if (next < 0) return 0;
    if (next > pos) gaps += next - pos;
    pos = next + ch.length;
  }
  return Math.max(1, 40 - Math.min(39, gaps));
}

/** Every term must match the name somewhere; returns the summed score (0 = no match) */
export function fuzzyLayerNameScore(query: string, name: string): number {
  const terms = splitLayerSearchTerms(query);
  if (!terms.length) return 1;
  let total = 0;
  for (const term of terms) {
    const score = fuzzyTermScore(term, name);
    if (!score) return 0;
    total += score;
  }
  return total;
}

export const layerFilterTypeOf = (layer: Pick<LayerModel, 'layerType'>): LayerFilterType | null => {
  switch (layer.layerType) {
    case 'raster': return 'raster';
    case 'vector': return 'vector';
    case 'text': return 'text';
    case 'group':
    case 'folder': return 'folder';
    case 'adjustment': return 'adjustment';
    default: return null;
  }
};

export function isLayerFilterActive(state: LayerFilterState, isOnline = true): boolean {
  return Boolean(
    splitLayerSearchTerms(state.query).length
    || state.visibleOnly
    || state.types.length
    || state.labelColors.length
    || state.draftTint
    || state.effects
    || state.reference
    || (isOnline && state.mineOnly),
  );
}

/** How many chips are on (the query is not a chip) */
export function countActiveLayerFilterChips(state: LayerFilterState, isOnline = true): number {
  return Number(state.visibleOnly) + state.types.length + state.labelColors.length + Number(state.draftTint)
    + Number(state.effects) + Number(state.reference) + Number(isOnline && state.mineOnly);
}

export function toggleLayerFilterValue<T extends string>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

const isFolder = (layer: LayerFilterLayer) => layer.layerType === 'group' || layer.layerType === 'folder';

/** Does this one layer pass every enabled filter (its folders only count for 僅可見) */
export function layerMatchesFilter(
  layer: LayerFilterLayer,
  state: LayerFilterState,
  ctx: LayerFilterContext,
  ancestors: readonly LayerFilterLayer[] = [],
): boolean {
  if (layer.layerType === 'mask') return false;
  if (splitLayerSearchTerms(state.query).length && !fuzzyLayerNameScore(state.query, layer.name ?? '')) return false;
  if (state.visibleOnly && (!ctx.isShownForMe(layer) || ancestors.some((a) => !ctx.isShownForMe(a)))) return false;
  if (state.types.length) {
    const type = layerFilterTypeOf(layer);
    if (!type || !state.types.includes(type)) return false;
  }
  if (state.labelColors.length) {
    const color = normalizeHexColor(ctx.paletteColorOf(layer.id));
    if (!color || !state.labelColors.some((hex) => normalizeHexColor(hex) === color)) return false;
  }
  if (state.draftTint && !ctx.hasDraftTint(layer.id)) return false;
  if (state.effects && !ctx.hasEffects(layer)) return false;
  if (state.reference && layer.id !== ctx.referenceLayerId && !ctx.referenceLayerIds?.includes(layer.id)) return false;
  if (ctx.isOnline && state.mineOnly && (!ctx.currentUserId || layer.ownerId !== ctx.currentUserId)) return false;
  return true;
}

const ancestorChain = (layer: LayerFilterLayer, byId: ReadonlyMap<string, LayerFilterLayer>) => {
  const out: LayerFilterLayer[] = [];
  const seen = new Set<string>([layer.id]);
  for (let parent = layer.parentId ? byId.get(layer.parentId) : undefined; parent && out.length < MAX_DEPTH;
    parent = parent.parentId ? byId.get(parent.parentId) : undefined) {
    if (seen.has(parent.id)) break;
    seen.add(parent.id);
    out.push(parent);
  }
  return out;
};

export function computeLayerFilterResult(
  layers: readonly LayerFilterLayer[],
  state: LayerFilterState,
  ctx: LayerFilterContext,
): LayerFilterResult {
  const rows = layers.filter((layer) => layer.layerType !== 'mask');
  const totalCount = rows.length;
  const allIds = new Set(rows.map((layer) => layer.id));
  if (!isLayerFilterActive(state, ctx.isOnline)) {
    return { active: false, matchIds: allIds, visibleIds: new Set(allIds), expandIds: new Set(), matchCount: totalCount, totalCount };
  }
  const byId = new Map(rows.map((layer) => [layer.id, layer]));
  const matchIds = new Set<string>();
  const visibleIds = new Set<string>();
  const expandIds = new Set<string>();
  for (const layer of rows) {
    const ancestors = ancestorChain(layer, byId);
    if (!layerMatchesFilter(layer, state, ctx, ancestors)) continue;
    matchIds.add(layer.id);
    visibleIds.add(layer.id);
    for (const folder of ancestors) {
      visibleIds.add(folder.id);
      if (isFolder(folder)) expandIds.add(folder.id);
    }
  }
  return { active: true, matchIds, visibleIds, expandIds, matchCount: matchIds.size, totalCount };
}

/** Ids of the folders above a layer (picking a match keeps its path open once the search is cleared) */
export function layerAncestorFolderIds(layerId: string, layers: readonly LayerFilterLayer[]): string[] {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const layer = byId.get(layerId);
  return layer ? ancestorChain(layer, byId).filter(isFolder).map((folder) => folder.id) : [];
}
