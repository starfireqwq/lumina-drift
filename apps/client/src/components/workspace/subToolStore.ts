import { useSyncExternalStore } from 'react';
import type { ToolType } from '@atelier/shared';
import { defaultGradientConfig, normalizeGradientConfig } from '../../engine/gradientTool';
import { ALL_SUB_TOOLS, TOOL_CATEGORIES, findCategory, findSubTool, findSubToolForTool } from './toolCatalog';
import type { SubToolDef, SubToolId, SubToolParams, ToolCategoryId } from './toolCatalog';

export const SUB_TOOL_STORAGE_KEY = 'atelier_subtool_state_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type ToolRailMode = 'compact' | 'classic';

export interface SubToolStoreState {
  activeCategoryId: ToolCategoryId;
  activeSubToolId: SubToolId;
  lastSubToolByCategory: Record<ToolCategoryId, SubToolId>;
  paramsBySubTool: Partial<Record<SubToolId, SubToolParams>>;
  railMode: ToolRailMode;
}

export interface SubToolStore {
  getState(): SubToolStoreState;
  subscribe(listener: () => void): () => void;
  selectCategory(categoryId: ToolCategoryId): SubToolDef;
  selectSubTool(subToolId: SubToolId): SubToolDef;
  activateCategoryShortcut(categoryId: ToolCategoryId): SubToolDef;
  syncFromToolType(tool: ToolType, hint?: Parameters<typeof findSubToolForTool>[1]): SubToolDef | undefined;
  getSubToolParams(subToolId: SubToolId): SubToolParams;
  updateSubToolParams(subToolId: SubToolId, patch: Partial<SubToolParams>): SubToolParams;
  resetSubToolParams(subToolId: SubToolId): SubToolParams;
  setRailMode(mode: ToolRailMode): void;
}

function getDefaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LEGACY_SUBTOOL_MAP: Record<string, SubToolId> = {
  fill_refer_other: 'fill_bucket',
  fill_refer_edit: 'fill_bucket',
  fill_paint_unfilled: 'fill_enclose',
  eraser: 'eraser_hard',
  // Before each shape became its own sub tool (v1.7.1) there was one 圖形 sub tool
  shape: 'shape_sub_rect',
  // Before gradient presets became their own sub tools (v1.7.1) there was one 漸層 sub tool
  gradient: 'gradient_fg_to_trans',
};

/** The old single 圖形 sub tool's shape → the sub tool that draws it now (and the polygon's sides) */
const LEGACY_SHAPE_SUBTYPES: Record<string, [SubToolId, number?]> = {
  rect: ['shape_sub_rect'], ellipse: ['shape_sub_ellipse'], star: ['shape_sub_star'], line: ['shape_sub_line'],
  arrow: ['shape_sub_arrow'], polygon: ['shape_sub_polygon'],
  triangle: ['shape_sub_polygon', 3], diamond: ['shape_sub_polygon', 4], pentagon: ['shape_sub_polygon', 5],
};
let legacyShapeTarget: SubToolId | undefined;

function normalizeSubToolId(raw: unknown): SubToolId | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw === 'shape' && legacyShapeTarget) return legacyShapeTarget;
  return LEGACY_SUBTOOL_MAP[raw] ?? raw;
}

function loadState(storage: StorageLike | undefined): SubToolStoreState {
  let saved: Record<string, unknown> = {};
  try {
    const raw = storage?.getItem(SUB_TOOL_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    if (isRecord(parsed)) saved = parsed;
  } catch {
    // A blocked read or invalid JSON falls back to the catalog defaults.
  }

  const savedParams = isRecord(saved.paramsBySubTool) ? saved.paramsBySubTool : {};
  const legacyShape = isRecord(savedParams.shape) ? savedParams.shape : undefined;
  const legacyShapeMapping = legacyShape && typeof legacyShape.shapeSubtype === 'string'
    ? LEGACY_SHAPE_SUBTYPES[legacyShape.shapeSubtype] : undefined;
  legacyShapeTarget = legacyShapeMapping?.[0];

  const savedLast = isRecord(saved.lastSubToolByCategory) ? saved.lastSubToolByCategory : {};
  const lastSubToolByCategory = Object.fromEntries(TOOL_CATEGORIES.map((category) => {
    const savedId = normalizeSubToolId(savedLast[category.id]);
    const last = category.subTools.find((subTool) => subTool.id === savedId);
    return [category.id, last?.id ?? category.defaultSubToolId];
  })) as SubToolStoreState['lastSubToolByCategory'];

  const normalizedActiveSub = normalizeSubToolId(saved.activeSubToolId);
  const savedSubTool = normalizedActiveSub ? findSubTool(normalizedActiveSub) : undefined;
  const legacyComicSub = saved.activeCategoryId === 'comic' && typeof savedLast.comic === 'string'
    ? findSubTool(normalizeSubToolId(savedLast.comic) ?? '')
    : undefined;
  const legacyShapeSub = saved.activeCategoryId === 'shape' && typeof savedLast.shape === 'string'
    ? findSubTool(normalizeSubToolId(savedLast.shape) ?? '')
    : undefined;
  const savedCategory = TOOL_CATEGORIES.find((category) => category.id === saved.activeCategoryId);
  const activeCategoryId: ToolCategoryId = savedSubTool?.categoryId
    ?? legacyShapeSub?.categoryId
    ?? legacyComicSub?.categoryId
    ?? savedCategory?.id
    ?? 'paint';
  const activeSubToolId = savedSubTool?.categoryId === activeCategoryId
    ? savedSubTool.id
    : legacyShapeSub?.categoryId === activeCategoryId
    ? legacyShapeSub.id
    : legacyComicSub?.categoryId === activeCategoryId
    ? legacyComicSub.id
    : lastSubToolByCategory[activeCategoryId];
  lastSubToolByCategory[activeCategoryId] = activeSubToolId;

  const paramsBySubTool: SubToolStoreState['paramsBySubTool'] = {};
  for (const subTool of ALL_SUB_TOOLS) {
    const params = savedParams[subTool.id];
    if (isRecord(params)) paramsBySubTool[subTool.id] = params;
  }
  if (!paramsBySubTool.fill_bucket) {
    const legacyBucket = savedParams.fill_refer_other ?? savedParams.fill_refer_edit;
    if (isRecord(legacyBucket)) paramsBySubTool.fill_bucket = legacyBucket;
  }
  if (legacyShape) {
    // Fill mode, line width and rounding carry over to every shape sub tool
    const { shapeSubtype: _old, ...shared } = legacyShape;
    for (const subTool of ALL_SUB_TOOLS) {
      if (subTool.categoryId !== 'shape' || paramsBySubTool[subTool.id]) continue;
      paramsBySubTool[subTool.id] = { ...shared, shapeSubtype: subTool.defaultParams?.shapeSubtype };
    }
    const sides = legacyShapeMapping?.[1];
    if (sides && paramsBySubTool.shape_sub_polygon && !isRecord(savedParams.shape_sub_polygon)) {
      paramsBySubTool.shape_sub_polygon = { ...paramsBySubTool.shape_sub_polygon, shapePolygonSides: sides };
    }
  }
  if (!paramsBySubTool.fill_enclose && isRecord(savedParams.fill_paint_unfilled)) {
    paramsBySubTool.fill_enclose = { ...savedParams.fill_paint_unfilled, smartFillMode: 'paint' };
  }
  if (!paramsBySubTool.gradient_fg_to_trans && isRecord(savedParams.gradient)) {
    const legacyGrad = savedParams.gradient;
    const baseCfg = defaultGradientConfig('gradient_fg_to_trans');
    const shape = legacyGrad.gradientType === 'radial' ? 'radial' : legacyGrad.gradientType === 'ellipse' ? 'ellipse' : baseCfg.shape;
    paramsBySubTool.gradient_fg_to_trans = {
      ...legacyGrad,
      gradientType: shape,
      gradientConfig: normalizeGradientConfig({ ...baseCfg, shape }, 'gradient_fg_to_trans'),
    };
  }

  return {
    activeCategoryId,
    activeSubToolId,
    lastSubToolByCategory,
    paramsBySubTool,
    railMode: saved.railMode === 'classic' ? 'classic' : 'compact',
  };
}

function requireSubTool(subToolId: SubToolId): SubToolDef {
  const subTool = findSubTool(subToolId);
  if (!subTool) throw new RangeError(`Unknown sub-tool: ${subToolId}`);
  return subTool;
}

export function createSubToolStore(storage: StorageLike | undefined = getDefaultStorage()): SubToolStore {
  let state = loadState(storage);
  const listeners = new Set<() => void>();

  function commit(next: SubToolStoreState): void {
    state = next;
    try {
      storage?.setItem(SUB_TOOL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Keep the in-memory state usable when storage is unavailable.
    }
    listeners.forEach((listener) => listener());
  }

  function activateSubTool(subTool: SubToolDef): SubToolDef {
    const { categoryId, id } = subTool;
    if (state.activeSubToolId !== id) {
      commit({
        ...state,
        activeCategoryId: categoryId,
        activeSubToolId: id,
        lastSubToolByCategory: { ...state.lastSubToolByCategory, [categoryId]: id },
      });
    }
    return subTool;
  }

  function selectSubTool(subToolId: SubToolId): SubToolDef {
    return activateSubTool(requireSubTool(subToolId));
  }

  function selectCategory(categoryId: ToolCategoryId): SubToolDef {
    return selectSubTool(state.lastSubToolByCategory[categoryId]);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    selectCategory,
    selectSubTool,
    activateCategoryShortcut(categoryId) {
      if (categoryId !== state.activeCategoryId) return selectCategory(categoryId);
      const category = findCategory(categoryId);
      if (!category) throw new RangeError(`Unknown tool category: ${categoryId}`);
      const index = category.subTools.findIndex((subTool) => subTool.id === state.activeSubToolId);
      return activateSubTool(category.subTools[(index + 1) % category.subTools.length]);
    },
    syncFromToolType(tool, hint) {
      const subTool = findSubToolForTool(tool, hint);
      if (!subTool) return undefined;
      // Several sub tools share one tool (the shapes, the erasers): keep the one in use or last used
      const preferred = tool === 'bucket' ? undefined
        : [state.activeSubToolId, state.lastSubToolByCategory[subTool.categoryId]]
          .map((id) => findSubTool(id))
          .find((sub) => sub?.tool === tool && sub.categoryId === subTool.categoryId);
      return activateSubTool(preferred ?? subTool);
    },
    getSubToolParams(subToolId) {
      const subTool = findSubTool(subToolId);
      return subTool ? { ...subTool.defaultParams, ...state.paramsBySubTool[subToolId] } : {};
    },
    updateSubToolParams(subToolId, patch) {
      const subTool = requireSubTool(subToolId);
      const params = { ...state.paramsBySubTool[subToolId], ...patch };
      commit({ ...state, paramsBySubTool: { ...state.paramsBySubTool, [subToolId]: params } });
      return { ...subTool.defaultParams, ...params };
    },
    resetSubToolParams(subToolId) {
      const subTool = requireSubTool(subToolId);
      if (state.paramsBySubTool[subToolId]) {
        const paramsBySubTool = { ...state.paramsBySubTool };
        delete paramsBySubTool[subToolId];
        commit({ ...state, paramsBySubTool });
      }
      return { ...subTool.defaultParams };
    },
    setRailMode(mode) {
      if (mode !== state.railMode) commit({ ...state, railMode: mode });
    },
  };
}

export const subToolStore = createSubToolStore();

export function useSubToolStore(): SubToolStoreState {
  return useSyncExternalStore(subToolStore.subscribe, subToolStore.getState, subToolStore.getState);
}
