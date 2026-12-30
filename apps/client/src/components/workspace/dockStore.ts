import { useSyncExternalStore } from 'react';
import { useMediaQuery } from './useMediaQuery';
import { getUiScale, onUiRescale } from '../../theme/uiScale';

/**
 * Panel docking layout (CSP / Krita style): every panel lives in the left, right or bottom dock,
 * or floats as a resizable window. Shared by the top bar's 視窗 menu and the workspace.
 */
export type ToolDockPanelId = 'filters' | 'align' | 'onion' | 'celStudio';
export type PanelId = 'navigator' | 'info' | 'color' | 'subView' | 'mirrorView' | 'history' | 'autoActions' | 'brushToolset' | 'toolProps' | 'layers' | 'layerProps' | 'members' | 'oplog' | 'quickKeys' | 'valuePicker' | 'swatches' | 'colorHistory' | 'reference3d' | 'materials' | 'shots' | ToolDockPanelId;
export const isToolDockPanel = (id: PanelId): id is ToolDockPanelId => id === 'filters' || id === 'align' || id === 'onion' || id === 'celStudio';
export type DockSide = 'left' | 'right' | 'bottom';
export type PanelPlace = DockSide | 'float';
export type SlidersSlot = 'outer' | 'betweenRailAndDock' | 'inner';
export type SlidersDock =
  | { edge: 'left' | 'right'; slot: SlidersSlot }
  | { edge: 'top' | 'bottom'; slot: 'outer' };

export interface FloatRect { x: number; y: number; w: number; h: number }
export type FloatPillOrientation = 'horizontal' | 'vertical';
export interface FloatPillPos { x: number; y: number }
export interface FloatGroupState {
  minimized: boolean;
  orientation: FloatPillOrientation;
  pillPos: FloatPillPos | null;
}

export const DEFAULT_FLOAT_GROUP_STATE: FloatGroupState = {
  minimized: false,
  orientation: 'horizontal',
  pillPos: null,
};

export interface PanelLayout {
  visible: boolean;
  place: PanelPlace;
  collapsed: boolean;
  /** Share of the dock's length (flex-grow) when several panels are expanded in one dock */
  weight: number;
  float: FloatRect;
  /** Panels at the same place with this group share a tab strip; the first floating panel holds the window rect */
  group: string;
  /** Optional side-dock column index (0 = primary, 1..2 = adjacent side-by-side columns); omitted when 0 */
  col?: number;
}

export interface DockColumnState {
  /** Custom pixel width for additional side columns (col >= 1); col 0 uses dockSize[side] */
  width?: number;
  /** When true, the column collapses into a slim vertical icon strip with click-to-open flyout drawers */
  iconStrip?: boolean;
}

export const MAX_DOCK_COLUMNS = 3;
export const dockColKey = (side: 'left' | 'right', col: number) => `${side}:${col}`;
export const panelColOf = (panel: PanelLayout | undefined): number =>
  panel && (panel.place === 'left' || panel.place === 'right') && typeof panel.col === 'number' && Number.isFinite(panel.col) && panel.col > 0
    ? Math.min(MAX_DOCK_COLUMNS - 1, Math.floor(panel.col))
    : 0;

export interface DockLayoutState {
  version: number;
  panels: Record<PanelId, PanelLayout>;
  order: PanelId[];
  dockSize: Record<DockSide, number>;
  /** Per-column width and icon-strip collapse state for side docks, keyed by `${side}:${col}` */
  dockColumns: Record<string, DockColumnState>;
  /** The tab shown in each group */
  activeTab: Record<string, PanelId>;
  floatGroups: Record<string, FloatGroupState>;
  /** Tablets / Samsung DeX: allow floating windows on a touch screen (phones never float) */
  desktopMode: boolean;
  /** Which edge the tool rail sits on (left-handed painters move it right) */
  railSide: 'left' | 'right';
  slidersDock: SlidersDock;
  /** Thickness in pixels of the brush size / opacity sliders strip */
  slidersWidth: number;
  /** Width in pixels of the vertical tool rail (buttons reflow into more/fewer columns) */
  toolRailWidth: number;
  /** The workspace preset last applied (built-in id or a custom preset id), null when none */
  workspaceId: string | null;
}

export const SLIDERS_WIDTH_MIN = 36;
export const SLIDERS_WIDTH_MAX = 120;
export const TOOL_RAIL_WIDTH_MIN = 42;
export const TOOL_RAIL_WIDTH_MAX = 220;

const clampNum = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));

export const PANEL_IDS: PanelId[] = ['navigator', 'info', 'color', 'subView', 'mirrorView', 'history', 'autoActions', 'brushToolset', 'toolProps', 'layerProps', 'layers', 'members', 'oplog', 'quickKeys', 'swatches', 'colorHistory', 'valuePicker', 'reference3d', 'materials', 'shots'];
const LAYOUT_PANEL_IDS: PanelId[] = [...PANEL_IDS, 'filters', 'align', 'onion', 'celStudio'];
/**
 * v1.6 default stacking (Clip Studio style): left dock = sub tools / tool properties, then the colour
 * wheel, then swatches with colour history as a tab; right dock = navigator + info tabs on top, layers below
 */
const DEFAULT_ORDER: PanelId[] = ['brushToolset', 'toolProps', 'color', 'swatches', 'colorHistory', 'navigator', 'info', 'layers', 'layerProps'];
const defaultOrder = (): PanelId[] => [...DEFAULT_ORDER, ...LAYOUT_PANEL_IDS.filter((id) => !DEFAULT_ORDER.includes(id))];

/**
 * v6 (v1.6 Phase 3): adds the New View (mirrorView) and history panels and the applied workspace
 * preset. v4 / v5 layouts load as they were (v5's minimized pills included), new panels get their defaults.
 * v7 (v1.6.0 batch 5): the Clip Studio style default and the info panel; a v4–v6 layout still in the
 * old default arrangement moves to the new one, a customised one keeps its places (info joins the navigator).
 */
export const LAYOUT_VERSION = 7;
const MIGRATABLE_VERSIONS = new Set([4, 5, 6, LAYOUT_VERSION]);
const STORAGE_KEY = 'atelier_dock_layout';

const ownValue = <T,>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

export const getFloatGroupState = (layout: DockLayoutState, group: string): FloatGroupState =>
  ownValue(layout.floatGroups, group) ?? DEFAULT_FLOAT_GROUP_STATE;

export const getDockColumnState = (layout: DockLayoutState, side: 'left' | 'right', col: number): DockColumnState =>
  ownValue(layout.dockColumns ?? {}, dockColKey(side, col)) ?? {};

export const getDockColumnWidth = (layout: DockLayoutState, side: 'left' | 'right', col: number): number => {
  if (col <= 0) return layout.dockSize[side];
  const w = getDockColumnState(layout, side, col).width;
  return typeof w === 'number' && Number.isFinite(w) ? w : layout.dockSize[side];
};

export const getSideDockColumns = (layout: DockLayoutState, side: 'left' | 'right'): number[] => {
  const cols = new Set<number>();
  for (const id of layout.order) {
    const p = layout.panels[id];
    if (p && p.visible && p.place === side) cols.add(panelColOf(p));
  }
  return Array.from(cols).sort((a, b) => a - b);
};

export const getSideDockTotalWidth = (layout: DockLayoutState, side: 'left' | 'right', ui = 1): number => {
  const cols = getSideDockColumns(layout, side);
  let total = 0;
  for (const col of cols) {
    const colState = getDockColumnState(layout, side, col);
    total += colState.iconStrip ? Math.round(36 * ui) : getDockColumnWidth(layout, side, col);
  }
  return total;
};

const defaultSlidersDock = (railSide: DockLayoutState['railSide']): SlidersDock =>
  ({ edge: railSide, slot: 'inner' });

const SWATCHES_WEIGHT = 0.8;
/** The colour panel keeps room for the wheel and its shape switch */
const COLOR_MIN_WEIGHT = 1.22;

const defaultLayout = (): DockLayoutState => ({
  version: LAYOUT_VERSION,
  panels: {
    navigator: { visible: true, place: 'right', collapsed: false, weight: 0.85, float: { x: 100, y: 120, w: 280, h: 320 }, group: 'navigator' },
    // 資訊: memory, drawing time, canvas size and cursor X / Y, a tab beside the navigator
    info: { visible: true, place: 'right', collapsed: false, weight: 0.85, float: { x: -300, y: 120, w: 280, h: 240 }, group: 'navigator' },
    color: { visible: true, place: 'left', collapsed: false, weight: 1.28, float: { x: 120, y: 120, w: 280, h: 430 }, group: 'color' },
    // 常用色票組, with 顏色歷史 as a tab: right under the colour wheel
    swatches: { visible: true, place: 'left', collapsed: false, weight: SWATCHES_WEIGHT, float: { x: 408, y: 120, w: 280, h: 320 }, group: 'swatches' },
    colorHistory: { visible: true, place: 'left', collapsed: false, weight: SWATCHES_WEIGHT, float: { x: 408, y: 120, w: 280, h: 320 }, group: 'swatches' },
    subView: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -332, y: 112, w: 312, h: 380 }, group: 'subView' },
    // New View: opens floating near the top right, off until opened from 視窗
    mirrorView: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -332, y: 112, w: 320, h: 300 }, group: 'mirrorView' },
    // 歷史紀錄: docks right under the navigator when opened
    history: { visible: false, place: 'right', collapsed: false, weight: 1.1, float: { x: 120, y: 150, w: 280, h: 400 }, group: 'history' },
    autoActions: { visible: false, place: 'left', collapsed: false, weight: 1, float: { x: 120, y: 140, w: 300, h: 420 }, group: 'autoActions' },
    brushToolset: { visible: true, place: 'left', collapsed: false, weight: 1.1, float: { x: 160, y: 140, w: 280, h: 420 }, group: 'toolProps' },
    toolProps: { visible: true, place: 'left', collapsed: false, weight: 1.1, float: { x: 160, y: 140, w: 280, h: 420 }, group: 'toolProps' },
    layers: { visible: true, place: 'right', collapsed: false, weight: 1.6, float: { x: 200, y: 160, w: 300, h: 460 }, group: 'layers' },
    // 圖層屬性: a tab beside the layer list, with its full height
    layerProps: { visible: true, place: 'right', collapsed: false, weight: 1.6, float: { x: -300, y: 160, w: 280, h: 340 }, group: 'layers' },
    members: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -1, y: 96, w: 280, h: 340 }, group: 'members' },
    oplog: { visible: false, place: 'bottom', collapsed: false, weight: 1, float: { x: 240, y: 200, w: 320, h: 260 }, group: 'oplog' },
    // CSP's edge keyboard: big shortcut buttons, off until opened from 視窗
    quickKeys: { visible: false, place: 'left', collapsed: false, weight: 1, float: { x: 80, y: 140, w: 240, h: 320 }, group: 'quickKeys' },
    // 固定灰度取色板: off until opened from 視窗, floats beside the colour panel; can dock anywhere
    valuePicker: { visible: false, place: 'float', collapsed: false, weight: 1.2, float: { x: 300, y: 130, w: 280, h: 600 }, group: 'valuePicker' },
    // 3D 參考: box mannequins and props seen through the perspective ruler's camera; off until opened from 視窗
    reference3d: { visible: false, place: 'float', collapsed: false, weight: 1.4, float: { x: -380, y: 118, w: 360, h: 600 }, group: 'reference3d' },
    materials: { visible: false, place: 'right', collapsed: false, weight: 1.35, float: { x: -420, y: 118, w: 380, h: 580 }, group: 'materials' },
    shots: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: 320, y: 90, w: 300, h: 420 }, group: 'shots' },
    filters: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -352, y: 96, w: 340, h: 420 }, group: 'filters' },
    align: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -304, y: 132, w: 280, h: 420 }, group: 'align' },
    // 洋蔥皮與透光台 (animation): a tool window that floats until docked left or right
    celStudio: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -398, y: 76, w: 378, h: 600 }, group: 'celStudio' },
    onion: { visible: false, place: 'float', collapsed: false, weight: 1, float: { x: -332, y: 76, w: 312, h: 460 }, group: 'onion' },
  },
  order: defaultOrder(),
  dockSize: { left: 280, right: 300, bottom: 190 },
  dockColumns: {},
  activeTab: {},
  floatGroups: {},
  desktopMode: false,
  railSide: 'left',
  slidersDock: defaultSlidersDock('left'),
  slidersWidth: 44,
  toolRailWidth: 46,
  workspaceId: null,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeSlidersDock = (value: unknown, railSide: DockLayoutState['railSide']): SlidersDock => {
  if (isRecord(value)) {
    const { edge, slot } = value;
    if ((edge === 'left' || edge === 'right') && (slot === 'outer' || slot === 'betweenRailAndDock' || slot === 'inner')) {
      return { edge, slot };
    }
    if ((edge === 'top' || edge === 'bottom') && slot === 'outer') return { edge, slot };
  }
  return defaultSlidersDock(railSide);
};

const normalizeWorkspaceId = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 80 ? value : null;

const roundPillPos = ({ x, y }: FloatPillPos): FloatPillPos => ({ x: Math.round(x), y: Math.round(y) });

const normalizePillPos = (value: unknown): FloatPillPos | null => {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return roundPillPos({ x, y });
};

const normalizeDockColumns = (value: unknown): Record<string, DockColumnState> => {
  if (!isRecord(value)) return {};
  const entries: [string, DockColumnState][] = [];
  for (const [key, entry] of Object.entries(value)) {
    if (!/^(left|right):[0-2]$/.test(key) || !isRecord(entry)) continue;
    const next: DockColumnState = {};
    if (typeof entry.width === 'number' && Number.isFinite(entry.width)) {
      next.width = Math.round(Math.max(160, Math.min(900, entry.width)));
    }
    if (entry.iconStrip === true) next.iconStrip = true;
    if (next.width !== undefined || next.iconStrip) entries.push([key, next]);
  }
  return Object.fromEntries(entries);
};

const normalizeFloatGroups = (value: unknown): DockLayoutState['floatGroups'] => {
  if (!isRecord(value)) return {};
  const groups: [string, FloatGroupState][] = [];
  for (const [group, entry] of Object.entries(value)) {
    if (!group.trim() || !isRecord(entry)) continue;
    groups.push([group, {
      minimized: Boolean(entry.minimized),
      orientation: entry.orientation === 'vertical' ? 'vertical' : 'horizontal',
      pillPos: normalizePillPos(entry.pillPos),
    }]);
  }
  return Object.fromEntries(groups);
};

/** A layout from before the layer properties window: it becomes a tab behind the layer list, so nothing the painter arranged moves */
function placeLayerPropsByLayers(panels: Record<PanelId, PanelLayout>, order: PanelId[]): void {
  const { layers } = panels;
  panels.layerProps = {
    ...panels.layerProps, visible: layers.visible, place: layers.place, group: layers.group, collapsed: layers.collapsed, float: { ...layers.float },
    ...(layers.col ? { col: layers.col } : {}),
  };
  const at = order.indexOf('layerProps');
  if (at >= 0) order.splice(at, 1);
  order.splice(order.indexOf('layers') + 1, 0, 'layerProps');
}

/**
 * A layout from when the swatches and the colour history were part of the colour panel: they open right
 * under it (beside it when it floats), so they are still where the painter looks for them.
 */
function placeSwatchesByColor(panels: Record<PanelId, PanelLayout>, order: PanelId[]): void {
  const { color } = panels;
  // Three panels above one another leave no height for a fourth: there they become tabs of the colour panel
  const column = order.filter((id) => panels[id].visible && panels[id].place === color.place && panelColOf(panels[id]) === panelColOf(color)
    && id !== 'swatches' && id !== 'colorHistory');
  const asTabs = color.place !== 'float' && new Set(column.map((id) => panels[id].group)).size >= 3;
  // A colour panel pulled tall to show its swatches shares that height with them
  const weight = Math.max(SWATCHES_WEIGHT, color.weight * 0.38);
  if (!asTabs && color.weight - weight >= COLOR_MIN_WEIGHT) panels.color = { ...color, weight: color.weight - weight };
  const { x, y, w } = color.float;
  for (const id of ['swatches', 'colorHistory'] as const) {
    const { col: _col, ...base } = panels[id];
    panels[id] = {
      ...base, visible: color.visible, place: color.place, collapsed: color.collapsed, group: asTabs ? color.group : 'swatches', weight,
      float: { ...base.float, x: x < 0 ? x - w - 8 : x + w + 8, y },
      ...(color.col ? { col: color.col } : {}),
    };
    const at = order.indexOf(id);
    if (at >= 0) order.splice(at, 1);
  }
  const beside = order.reduce((last, id, i) => (panels[id].place === color.place && panels[id].group === color.group ? i : last), order.indexOf('color'));
  order.splice(beside + 1, 0, 'swatches', 'colorHistory');
}

/** True when a stored layout still has the pre-v7 default places (navigator left; colour, tool settings, layers right) */
export function isPreV7DefaultArrangement(panels: Partial<Record<PanelId, PanelLayout>>): boolean {
  const at = (id: PanelId, place: PanelPlace) => (panels[id]?.place ?? place) === place;
  return at('navigator', 'left') && at('color', 'right') && at('toolProps', 'right') && at('brushToolset', 'right') && at('layers', 'right')
    && (panels.toolProps?.group ?? 'toolProps') === 'toolProps' && (panels.navigator?.group ?? 'navigator') === 'navigator';
}

export const loadDockLayout = (storage?: Pick<Storage, 'getItem'>): DockLayoutState => {
  try {
    const raw = (storage ?? localStorage).getItem(STORAGE_KEY);
    if (!raw) return scaledLayout(defaultLayout(), getUiScale());
    const parsed = JSON.parse(raw) as Omit<DockLayoutState, 'floatGroups' | 'slidersDock'> & {
      floatGroups?: unknown;
      slidersDock?: unknown;
    };
    if (!MIGRATABLE_VERSIONS.has(parsed.version)) return scaledLayout(defaultLayout(), getUiScale());
    const base = defaultLayout();
    const scale = getUiScale();
    const mergedPanels = { ...base.panels, ...parsed.panels };
    let order = parsed.order.filter((id) => LAYOUT_PANEL_IDS.includes(id));
    if (!parsed.panels.navigator && !order.includes('navigator')) order.unshift('navigator');
    if (parsed.version < 7 && isPreV7DefaultArrangement(mergedPanels)) {
      // Never rearranged: take the new default places, keep what was shown or hidden
      for (const id of LAYOUT_PANEL_IDS) {
        const was = mergedPanels[id];
        mergedPanels[id] = { ...base.panels[id], visible: was ? was.visible : base.panels[id].visible, float: was?.float ?? base.panels[id].float };
      }
      mergedPanels.info = base.panels.info;
      order = defaultOrder();
    } else if (!parsed.panels.info) {
      // A customised layout: the info tab joins the navigator wherever it is
      const nav = mergedPanels.navigator;
      mergedPanels.info = { ...base.panels.info, place: nav.place, group: nav.group, float: { ...base.panels.info.float } };
      if (!order.includes('info')) order.splice(order.indexOf('navigator') + 1, 0, 'info');
    }
    if (!parsed.panels.brushToolset) {
      const props = mergedPanels.toolProps;
      mergedPanels.brushToolset = { ...base.panels.brushToolset, place: props.place, group: props.group, float: props.float };
      order.splice(Math.max(0, order.indexOf('toolProps')), 0, 'brushToolset');
    }
    if (!parsed.panels.layerProps) placeLayerPropsByLayers(mergedPanels, order);
    if (!parsed.panels.swatches) placeSwatchesByColor(mergedPanels, order);
    // Ensure color wheel panel preserves enough vertical space for HLS/HSV toggle + transparent swatch
    if (mergedPanels.color) {
      mergedPanels.color = {
        ...mergedPanels.color,
        weight: Math.max(COLOR_MIN_WEIGHT, mergedPanels.color.weight || 1.28),
        float: {
          ...mergedPanels.color.float,
          h: Math.max(Math.round(410 * scale), mergedPanels.color.float?.h || 430),
        },
      };
    }
    const railSide = parsed.railSide === 'right' ? 'right' : 'left';
    // Panels added in later versions get their defaults
    return {
      ...base,
      ...parsed,
      version: LAYOUT_VERSION,
      panels: mergedPanels,
      order: [...order, ...LAYOUT_PANEL_IDS.filter((id) => !order.includes(id))],
      dockSize: { ...base.dockSize, ...parsed.dockSize },
      dockColumns: normalizeDockColumns((parsed as { dockColumns?: unknown }).dockColumns),
      activeTab: parsed.activeTab ?? {},
      // Minimized pills came with v5: v5 → v6 keeps them
      floatGroups: parsed.version >= 5 ? normalizeFloatGroups(parsed.floatGroups) : {},
      desktopMode: Boolean(parsed.desktopMode),
      railSide,
      // The optional v7 field defaults to the original rail-relative position.
      slidersDock: normalizeSlidersDock(parsed.slidersDock, railSide),
      slidersWidth: Number.isFinite(parsed.slidersWidth)
        ? clampNum(parsed.slidersWidth, SLIDERS_WIDTH_MIN * scale, SLIDERS_WIDTH_MAX * scale)
        : Math.round(base.slidersWidth * scale),
      toolRailWidth: Number.isFinite(parsed.toolRailWidth)
        ? clampNum(parsed.toolRailWidth, TOOL_RAIL_WIDTH_MIN * scale, TOOL_RAIL_WIDTH_MAX * scale)
        : Math.round(base.toolRailWidth * scale),
      workspaceId: normalizeWorkspaceId(parsed.workspaceId),
    };
  } catch {
    return scaledLayout(defaultLayout(), getUiScale());
  }
};

let state: DockLayoutState = typeof window === 'undefined' ? defaultLayout() : loadDockLayout();
const listeners = new Set<() => void>();

/** Ephemeral (non-persisted) flyout drawer state for icon-strip collapsed dock columns, keyed by `${side}:${col}` */
let activeDrawers: Record<string, PanelId | null> = {};
const drawerListeners = new Set<() => void>();
const notifyDrawers = () => drawerListeners.forEach((l) => l());
const setDrawer = (key: string, panelId: PanelId | null) => {
  if ((activeDrawers[key] ?? null) === panelId) return;
  const sidePrefix = key.split(':')[0] + ':';
  const next: Record<string, PanelId | null> = {};
  for (const [k, v] of Object.entries(activeDrawers)) {
    if (k === key) continue;
    // Only keep one flyout drawer open per side so adjacent strips never overlap
    if (panelId && k.startsWith(sidePrefix)) continue;
    next[k] = v;
  }
  if (panelId) next[key] = panelId;
  activeDrawers = next;
  notifyDrawers();
};
export const getDockDrawers = () => activeDrawers;
export const useDockDrawers = () => useSyncExternalStore(
  (cb) => { drawerListeners.add(cb); return () => drawerListeners.delete(cb); },
  getDockDrawers,
  getDockDrawers,
);

const withPanelCol = (panel: PanelLayout, col: number): PanelLayout => {
  const next = { ...panel };
  if ((next.place === 'left' || next.place === 'right') && col > 0) {
    next.col = Math.min(MAX_DOCK_COLUMNS - 1, Math.floor(col));
  } else {
    delete next.col;
  }
  return next;
};

const compactColumnsState = (
  panelsIn: DockLayoutState['panels'],
  dockColumnsIn: Record<string, DockColumnState>,
  dockSizeIn: Record<DockSide, number>,
): { panels: DockLayoutState['panels']; dockColumns: Record<string, DockColumnState>; dockSize: Record<DockSide, number> } => {
  const panels = { ...panelsIn };
  const dockSize = { ...dockSizeIn };
  const dockColumns: Record<string, DockColumnState> = {};

  for (const side of ['left', 'right'] as const) {
    const visibleCols = Array.from(new Set(
      LAYOUT_PANEL_IDS
        .filter((id) => panels[id].place === side && (panels[id].visible || isToolDockPanel(id)))
        .map((id) => panelColOf(panels[id])),
    )).sort((a, b) => a - b);

    const remap = new Map<number, number>();
    visibleCols.forEach((oldCol, idx) => remap.set(oldCol, Math.min(MAX_DOCK_COLUMNS - 1, idx)));

    for (const id of LAYOUT_PANEL_IDS) {
      if (panels[id].place !== side) continue;
      const oldCol = panelColOf(panels[id]);
      const newCol = remap.get(oldCol) ?? 0;
      if (newCol !== oldCol || (newCol === 0 && 'col' in panels[id])) {
        panels[id] = withPanelCol(panels[id], newCol);
      }
    }

    for (const [oldCol, newCol] of remap.entries()) {
      const oldMeta = ownValue(dockColumnsIn, dockColKey(side, oldCol));
      if (!oldMeta) continue;
      const nextMeta: DockColumnState = {};
      if (oldMeta.iconStrip) nextMeta.iconStrip = true;
      if (typeof oldMeta.width === 'number' && Number.isFinite(oldMeta.width)) {
        if (newCol === 0 && oldCol > 0) dockSize[side] = oldMeta.width;
        else if (newCol > 0) nextMeta.width = oldMeta.width;
      }
      if (nextMeta.width !== undefined || nextMeta.iconStrip) {
        dockColumns[dockColKey(side, newCol)] = nextMeta;
      }
    }
  }
  return { panels, dockColumns, dockSize };
};

const commit = (next: DockLayoutState) => {
  state = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage blocked: the layout just is not remembered
  }
  listeners.forEach((l) => l());
};

const patchPanel = (id: PanelId, patch: Partial<PanelLayout>) => {
  const updated = { ...state.panels[id], ...patch };
  const cleaned = updated.place === 'left' || updated.place === 'right' ? updated : withPanelCol(updated, 0);
  const panels = { ...state.panels, [id]: cleaned };
  const compacted = compactColumnsState(panels, state.dockColumns ?? {}, state.dockSize);
  commit({ ...state, panels: compacted.panels, dockColumns: compacted.dockColumns, dockSize: compacted.dockSize });
};

const isGroupMember = (panel: PanelLayout | undefined, place: PanelPlace, group: string) =>
  panel?.place === place && panel.group === group;

const isFloatMember = (panel: PanelLayout | undefined, group: string) =>
  isGroupMember(panel, 'float', group);

const firstVisibleFloatMember = (panels: DockLayoutState['panels'], order: PanelId[], group: string) =>
  order.find((id) => panels[id].visible && isFloatMember(panels[id], group));

const pruneFloatGroups = (panels: DockLayoutState['panels'], floatGroups: DockLayoutState['floatGroups']) => {
  const occupied = new Set(Object.values(panels).filter((panel) => panel.place === 'float').map((panel) => panel.group));
  return Object.fromEntries(Object.entries(floatGroups).filter(([group]) => occupied.has(group)));
};

const repairSourceActiveTabs = (panels: DockLayoutState['panels'], order: PanelId[], movedIds: PanelId[]) => {
  const activeTab = { ...state.activeTab };
  const sourceGroups = new Map<string, PanelPlace>();
  for (const id of movedIds) {
    const previous = state.panels[id];
    if (previous.group === panels[id].group && previous.place === panels[id].place) continue;
    if (!sourceGroups.has(previous.group) || ownValue(activeTab, previous.group) === id) {
      sourceGroups.set(previous.group, previous.place);
    }
  }
  for (const [group, place] of sourceGroups) {
    const id = ownValue(activeTab, group);
    if (!id) continue;
    const panel = panels[id];
    if (panel?.group === group && panel.place === state.panels[id]?.place) continue;
    const replacement = order.find((member) => panels[member].visible && panels[member].place === place && panels[member].group === group);
    if (replacement) activeTab[group] = replacement;
    else delete activeTab[group];
  }
  return activeTab;
};

const unusedGroupKey = (group: string) => {
  const used = new Set([
    ...Object.values(state.panels).map((panel) => panel.group),
    ...Object.keys(state.floatGroups),
    ...Object.keys(state.activeTab),
  ]);
  let suffix = 1;
  while (used.has(`${group}-${suffix}`)) suffix++;
  return `${group}-${suffix}`;
};

const movePanelToOwnGroup = (id: PanelId, patch: Partial<PanelLayout>, order = state.order, pillState?: FloatGroupState) => {
  const merged = { ...state.panels[id], ...patch, group: id };
  const panel = merged.place === 'left' || merged.place === 'right'
    ? withPanelCol(merged, patch.col !== undefined ? patch.col : (patch.place && patch.place !== state.panels[id].place ? 0 : panelColOf(merged)))
    : withPanelCol(merged, 0);
  const panels = { ...state.panels, [id]: panel };
  const floatGroups = { ...state.floatGroups };
  const remaining = order.filter((member) => member !== id && panels[member].group === id);
  let remainingGroup: string | undefined;
  if (remaining.length) {
    // Free the panel ID while keeping the remaining tabs together.
    remainingGroup = unusedGroupKey(id);
    for (const member of remaining) panels[member] = { ...panels[member], group: remainingGroup };
    const groupState = ownValue(floatGroups, id);
    if (groupState) floatGroups[remainingGroup] = groupState;
    const oldLeader = firstVisibleFloatMember(state.panels, state.order, id);
    const newLeader = firstVisibleFloatMember(panels, order, remainingGroup)
      ?? remaining.find((member) => panels[member].place === 'float');
    if (oldLeader === id && newLeader) panels[newLeader] = { ...panels[newLeader], float: state.panels[id].float };
  }
  if (panel.place === 'float') {
    const previous = remainingGroup ? DEFAULT_FLOAT_GROUP_STATE : getFloatGroupState(state, id);
    floatGroups[id] = pillState ?? { ...previous, minimized: false };
  }
  const activeTab = repairSourceActiveTabs(panels, order, [id, ...remaining]);
  if (remainingGroup) {
    const previous = ownValue(state.activeTab, id);
    const active = previous && panels[previous]?.group === remainingGroup
      ? previous
      : remaining.find((member) => panels[member].visible);
    if (active) activeTab[remainingGroup] = active;
  }
  const compacted = compactColumnsState(panels, state.dockColumns ?? {}, state.dockSize);
  commit({ ...state, order, panels: compacted.panels, dockColumns: compacted.dockColumns, dockSize: compacted.dockSize, activeTab, floatGroups: pruneFloatGroups(compacted.panels, floatGroups) });
};

const offsetFloatRect = (id: PanelId, preferVisible = false): FloatRect => {
  const { group } = state.panels[id];
  const visibleLeader = preferVisible ? firstVisibleFloatMember(state.panels, state.order, group) : undefined;
  const leader = visibleLeader ?? state.order.find((member) => isFloatMember(state.panels[member], group)) ?? id;
  const rect = state.panels[leader].float;
  return { ...rect, x: rect.x + 32, y: rect.y + 32 };
};

const patchFloatGroup = (group: string, patch: Partial<FloatGroupState>) => {
  const groupState = getFloatGroupState(state, group);
  commit({ ...state, floatGroups: { ...state.floatGroups, [group]: { ...groupState, ...patch } } });
};

const expandFloatGroup = (group: string, activePanelId?: PanelId) => {
  const groupState = getFloatGroupState(state, group);
  const floatGroups = { ...state.floatGroups, [group]: { ...groupState, minimized: false } };
  if (!activePanelId || !isFloatMember(state.panels[activePanelId], group)) {
    commit({ ...state, floatGroups });
    return;
  }
  const panels = { ...state.panels, [activePanelId]: { ...state.panels[activePanelId], visible: true, collapsed: false } };
  const leader = firstVisibleFloatMember(state.panels, state.order, group);
  if (leader) panels[leader] = { ...panels[leader], collapsed: false };
  commit({ ...state, panels, activeTab: { ...state.activeTab, [group]: activePanelId }, floatGroups });
};

const showPanel = (id: PanelId) => {
  const panel = state.panels[id];
  if (panel.place === 'float' && getFloatGroupState(state, panel.group).minimized) expandFloatGroup(panel.group, id);
  else patchPanel(id, { visible: true, collapsed: false });
  const updated = state.panels[id];
  if ((updated.place === 'left' || updated.place === 'right') && getDockColumnState(state, updated.place, panelColOf(updated)).iconStrip) {
    setDrawer(dockColKey(updated.place, panelColOf(updated)), id);
  }
};

const mergePanelsInto = (ids: PanelId[], target: PanelId, options?: { keepTargetMinimized?: boolean; activeId?: PanelId }) => {
  const targetPanel = state.panels[target];
  const { place: targetPlace, group } = targetPanel;
  const targetCol = panelColOf(targetPanel);
  const isTargetMember = (panel: PanelLayout | undefined) => isGroupMember(panel, targetPlace, group) && panelColOf(panel) === targetCol;
  const uniqueIds = [...new Set(ids)];
  const moved = uniqueIds.filter((id) => !isTargetMember(state.panels[id]));
  const others = state.order.filter((id) => !moved.includes(id));
  const lastTab = others.reduce((at, id, index) => isTargetMember(state.panels[id]) ? index : at, -1);
  const order = [...others.slice(0, lastTab + 1), ...moved, ...others.slice(lastTab + 1)];
  const panels = { ...state.panels };
  for (const id of moved) panels[id] = withPanelCol({ ...panels[id], place: targetPlace, visible: true, collapsed: false, group }, targetCol);

  let floatGroups = state.floatGroups;
  if (targetPlace === 'float') {
    const current = getFloatGroupState(state, group);
    floatGroups = { ...floatGroups, [group]: { ...current, minimized: options?.keepTargetMinimized ?? current.minimized } };
  } else if (moved.length) {
    const leader = others.find((id) => panels[id].visible && isTargetMember(panels[id]));
    if (leader && panels[leader].collapsed) panels[leader] = { ...panels[leader], collapsed: false };
  }
  const activeTab = repairSourceActiveTabs(panels, order, moved);
  const selected = options?.activeId ?? uniqueIds[0] ?? target;
  const previous = ownValue(activeTab, group);
  const active = isTargetMember(panels[selected])
    ? selected
    : previous && isTargetMember(panels[previous])
      ? previous
      : order.find((id) => panels[id].visible && isTargetMember(panels[id]));
  const compacted = compactColumnsState(panels, state.dockColumns ?? {}, state.dockSize);
  commit({
    ...state,
    order,
    panels: compacted.panels,
    dockColumns: compacted.dockColumns,
    dockSize: compacted.dockSize,
    activeTab: active ? { ...activeTab, [group]: active } : activeTab,
    floatGroups: pruneFloatGroups(compacted.panels, floatGroups),
  });
};

const insertIntoDock = (ids: PanelId[], side: DockSide, index: number, before?: PanelId | null, col = 0) => {
  const others = state.order.filter((id) => !ids.includes(id));
  const inDock = others.filter((id) => state.panels[id].visible && state.panels[id].place === side && (side === 'bottom' || panelColOf(state.panels[id]) === col));
  const leaders = new Map<string, PanelId>();
  for (const id of inDock) {
    const { group } = state.panels[id];
    if (!leaders.has(group)) leaders.set(group, id);
  }
  const anchor = before === undefined ? Array.from(leaders.values())[index] : before;
  const at = anchor ? others.indexOf(anchor) : (inDock.length ? others.indexOf(inDock[inDock.length - 1]) + 1 : others.length);
  return [...others.slice(0, at), ...ids, ...others.slice(at)];
};

const moveDockGroup = (id: PanelId, destination: { side: DockSide; index: number; before?: PanelId | null; col?: number } | { rect: FloatRect }) => {
  const { place, group } = state.panels[id];
  const ids = state.order.filter((member) => isGroupMember(state.panels[member], place, group));
  const destCol = 'side' in destination ? (destination.col ?? 0) : 0;
  const order = 'side' in destination
    ? insertIntoDock(ids, destination.side, destination.index, destination.before, destCol)
    : [...state.order.filter((member) => !ids.includes(member)), ...ids];
  const panels = { ...state.panels };
  for (const member of ids) {
    panels[member] = 'side' in destination
      ? withPanelCol({ ...panels[member], place: destination.side }, destCol)
      : withPanelCol({ ...panels[member], place: 'float', float: destination.rect }, 0);
  }
  const compacted = compactColumnsState(panels, state.dockColumns ?? {}, state.dockSize);
  commit({ ...state, order, panels: compacted.panels, dockColumns: compacted.dockColumns, dockSize: compacted.dockSize, floatGroups: pruneFloatGroups(compacted.panels, state.floatGroups) });
};

export const dockActions = {
  toggle: (id: PanelId) => {
    if (state.panels[id].visible) patchPanel(id, { visible: false, collapsed: false });
    else showPanel(id);
  },
  show: showPanel,
  hide: (id: PanelId) => patchPanel(id, { visible: false }),
  setCollapsed: (id: PanelId, collapsed: boolean) => patchPanel(id, { collapsed }),
  minimizeFloatGroup: (group: string, pillPos?: FloatPillPos) => {
    const current = getFloatGroupState(state, group);
    const leader = firstVisibleFloatMember(state.panels, state.order, group);
    const rect = leader ? state.panels[leader].float : undefined;
    const position = pillPos ?? current.pillPos ?? (rect && rect.x >= 0 && rect.y >= 0 ? rect : undefined);
    patchFloatGroup(group, { minimized: true, pillPos: normalizePillPos(position) });
  },
  expandFloatGroup,
  setFloatGroupOrientation: (group: string, orientation: FloatPillOrientation) => patchFloatGroup(group, { orientation }),
  toggleFloatGroupOrientation: (group: string) => {
    const { orientation } = getFloatGroupState(state, group);
    patchFloatGroup(group, { orientation: orientation === 'horizontal' ? 'vertical' : 'horizontal' });
  },
  setFloatGroupPillPos: (group: string, pillPos: FloatPillPos) => patchFloatGroup(group, { pillPos: roundPillPos(pillPos) }),
  moveTo: (id: PanelId, place: PanelPlace) => {
    // Moving to a dock appends the panel at the end of that dock; floating, it gets a window of its own
    const order = [...state.order.filter((p) => p !== id), id];
    movePanelToOwnGroup(id, { place, visible: true, collapsed: false }, order);
  },
  /** Puts a panel into the dock group or floating window that holds `target` and shows it */
  mergeInto: (id: PanelId, target: PanelId) => mergePanelsInto([id], target),
  mergePanelsInto,
  /** Takes a tab out of its group into a window of its own, a little offset */
  detach: (id: PanelId) => movePanelToOwnGroup(id, {
    place: 'float', collapsed: state.panels[id].place === 'float' && state.panels[id].collapsed, float: offsetFloatRect(id),
  }),
  detachToPill: (id: PanelId, pillPos: FloatPillPos, orientation?: FloatPillOrientation) => {
    movePanelToOwnGroup(id, { place: 'float', visible: true, collapsed: false, float: offsetFloatRect(id, true) }, state.order, {
      minimized: true,
      orientation: orientation ?? 'horizontal',
      pillPos: roundPillPos(pillPos),
    });
  },
  /**
   * Docks panels (a dragged panel, or every tab of a dragged window) into a dock, before the panel
   * that is `index`-th among that dock's visible groups, or before a rendered panel when supplied.
   */
  dockAt: (ids: PanelId[], side: DockSide, index: number, before?: PanelId | null, col = 0) => {
    const targetCol = side === 'bottom' ? 0 : Math.max(0, Math.min(MAX_DOCK_COLUMNS - 1, col));
    const order = insertIntoDock(ids, side, index, before, targetCol);
    if (ids.length === 1) {
      movePanelToOwnGroup(ids[0], { place: side, visible: true, collapsed: false, col: targetCol }, order);
      return;
    }
    const panels = { ...state.panels };
    for (const id of ids) panels[id] = withPanelCol({ ...panels[id], place: side, visible: true, collapsed: false, group: id }, targetCol);
    const compacted = compactColumnsState(panels, state.dockColumns ?? {}, state.dockSize);
    commit({ ...state, order, panels: compacted.panels, dockColumns: compacted.dockColumns, dockSize: compacted.dockSize, activeTab: repairSourceActiveTabs(compacted.panels, order, ids), floatGroups: pruneFloatGroups(compacted.panels, state.floatGroups) });
  },
  /** Places one panel or a tab group into a brand-new adjacent side dock column (shifting columns >= insertCol right) */
  dockInNewColumn: (ids: PanelId[], side: 'left' | 'right', insertCol: number, keepGroup = false) => {
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return;
    const clampedInsert = Math.max(0, Math.min(MAX_DOCK_COLUMNS - 1, insertCol));
    const panels = { ...state.panels };
    const nextDockColumns: Record<string, DockColumnState> = {};

    // Copy other side's column metadata unchanged; shift target side's columns >= clampedInsert by +1
    for (const [k, v] of Object.entries(state.dockColumns ?? {})) {
      if (!k.startsWith(`${side}:`)) { nextDockColumns[k] = v; continue; }
      const oldCol = Number(k.split(':')[1]);
      const shifted = oldCol >= clampedInsert ? Math.min(MAX_DOCK_COLUMNS - 1, oldCol + 1) : oldCol;
      nextDockColumns[dockColKey(side, shifted)] = v;
    }
    if (clampedInsert === 0) {
      // Old col 0 moves to col 1, so carry its dockSize[side] into col 1 metadata
      nextDockColumns[dockColKey(side, 1)] = {
        ...nextDockColumns[dockColKey(side, 1)],
        width: state.dockSize[side],
      };
    }

    // Shift existing non-moving panels on this side that are at col >= clampedInsert
    for (const id of LAYOUT_PANEL_IDS) {
      if (uniqueIds.includes(id)) continue;
      if (panels[id].place !== side) continue;
      const c = panelColOf(panels[id]);
      if (c >= clampedInsert) {
        panels[id] = withPanelCol(panels[id], Math.min(MAX_DOCK_COLUMNS - 1, c + 1));
      }
    }

    const sharedGroup = keepGroup && uniqueIds.length > 1 ? state.panels[uniqueIds[0]].group : null;
    for (const id of uniqueIds) {
      panels[id] = withPanelCol({
        ...panels[id],
        place: side,
        visible: true,
        collapsed: false,
        group: sharedGroup ?? id,
      }, clampedInsert);
    }

    // Ensure remaining tabs in any vacated group don't share the moved panel's group key
    let order = state.order;
    if (!sharedGroup && uniqueIds.length === 1) {
      const movedId = uniqueIds[0];
      const remaining = order.filter((member) => member !== movedId && panels[member].group === movedId);
      if (remaining.length) {
        const remainingGroup = unusedGroupKey(movedId);
        for (const member of remaining) panels[member] = { ...panels[member], group: remainingGroup };
      }
    }
    const compacted = compactColumnsState(panels, nextDockColumns, state.dockSize);
    const activeTab = repairSourceActiveTabs(compacted.panels, order, uniqueIds);
    commit({
      ...state,
      order,
      panels: compacted.panels,
      dockColumns: compacted.dockColumns,
      dockSize: compacted.dockSize,
      activeTab,
      floatGroups: pruneFloatGroups(compacted.panels, state.floatGroups),
    });
  },
  moveDockGroup,
  /** Turns any panel (floating OR docked) directly into a Floating Pill (懸浮球) */
  minimizePanelToPill: (id: PanelId, pillPos?: FloatPillPos) => {
    const panel = state.panels[id];
    if (panel.place === 'float') {
      dockActions.minimizeFloatGroup(panel.group, pillPos);
      return;
    }
    const ui = getUiScale();
    const pos = pillPos ?? {
      x: Math.max(16, Math.round((typeof window !== 'undefined' ? window.innerWidth : 1280) - 96 * ui)),
      y: Math.max(72, Math.round(112 * ui)),
    };
    dockActions.detachToPill(id, pos, 'horizontal');
  },
  setDockColumnSize: (side: 'left' | 'right', col: number, size: number) => {
    const clamped = Math.round(Math.max(160, Math.min(900, size)));
    if (col <= 0) {
      commit({ ...state, dockSize: { ...state.dockSize, [side]: clamped } });
      return;
    }
    const key = dockColKey(side, col);
    const prev = getDockColumnState(state, side, col);
    commit({ ...state, dockColumns: { ...state.dockColumns, [key]: { ...prev, width: clamped } } });
  },
  setDockColumnIconStrip: (side: 'left' | 'right', col: number, iconStrip: boolean) => {
    const key = dockColKey(side, col);
    const prev = getDockColumnState(state, side, col);
    const nextMeta: DockColumnState = { ...prev };
    if (iconStrip) nextMeta.iconStrip = true;
    else {
      delete nextMeta.iconStrip;
      setDrawer(key, null);
    }
    const dockColumns = { ...state.dockColumns };
    if (nextMeta.width !== undefined || nextMeta.iconStrip) dockColumns[key] = nextMeta;
    else delete dockColumns[key];
    commit({ ...state, dockColumns });
  },
  toggleDockColumnIconStrip: (side: 'left' | 'right', col: number) => {
    const cur = Boolean(getDockColumnState(state, side, col).iconStrip);
    dockActions.setDockColumnIconStrip(side, col, !cur);
  },
  toggleDockDrawer: (side: 'left' | 'right', col: number, panelId: PanelId) => {
    const key = dockColKey(side, col);
    const current = activeDrawers[key] ?? null;
    if (current === panelId) {
      setDrawer(key, null);
      return;
    }
    const panel = state.panels[panelId];
    if (panel) {
      const nextPanels = { ...state.panels, [panelId]: { ...panel, visible: true, collapsed: false } };
      const leader = state.order.find((p) => nextPanels[p].visible && nextPanels[p].place === panel.place && nextPanels[p].group === panel.group);
      if (leader) nextPanels[leader] = { ...nextPanels[leader], collapsed: false };
      commit({ ...state, panels: nextPanels, activeTab: { ...state.activeTab, [panel.group]: panelId } });
    }
    setDrawer(key, panelId);
  },
  closeDockDrawer: (side: 'left' | 'right', col: number) => setDrawer(dockColKey(side, col), null),
  closeAllDockDrawers: () => {
    if (Object.keys(activeDrawers).length === 0) return;
    activeDrawers = {};
    notifyDrawers();
  },
  /** Takes a panel out (of a dock or a tabbed window) into a floating window of its own at `rect` */
  floatAt: (id: PanelId, rect: FloatRect) => {
    const order = [...state.order.filter((p) => p !== id), id];
    movePanelToOwnGroup(id, { place: 'float', visible: true, collapsed: false, float: rect }, order);
  },
  setActiveTab: (group: string, id: PanelId) => commit({ ...state, activeTab: { ...state.activeTab, [group]: id } }),
  activate: (id: PanelId) => {
    const panel = state.panels[id];
    if (panel.place === 'float' && getFloatGroupState(state, panel.group).minimized) {
      expandFloatGroup(panel.group, id);
      return;
    }
    const panels = { ...state.panels, [id]: { ...panel, visible: true, collapsed: false } };
    const leader = state.order.find((p) => panels[p].visible && panels[p].place === panel.place && panels[p].group === panel.group);
    if (leader) panels[leader] = { ...panels[leader], collapsed: false };
    commit({ ...state, panels, activeTab: { ...state.activeTab, [panel.group]: id } });
    if ((panel.place === 'left' || panel.place === 'right') && getDockColumnState(state, panel.place, panelColOf(panel)).iconStrip) {
      setDrawer(dockColKey(panel.place, panelColOf(panel)), id);
    }
  },
  setDesktopMode: (desktopMode: boolean) => commit({ ...state, desktopMode }),
  setRailSide: (railSide: 'left' | 'right') => {
    const { edge, slot } = state.slidersDock;
    const slidersDock = edge === state.railSide && slot === 'inner' ? defaultSlidersDock(railSide) : state.slidersDock;
    commit({ ...state, railSide, slidersDock });
  },
  /** Left and right docks trade places (all panel columns move to the other side) */
  swapDocks: () => {
    const panels = { ...state.panels };
    for (const id of LAYOUT_PANEL_IDS) {
      const place = panels[id].place;
      if (place === 'left' || place === 'right') panels[id] = { ...panels[id], place: place === 'left' ? 'right' : 'left' };
    }
    const nextDockColumns: Record<string, DockColumnState> = {};
    for (const [k, v] of Object.entries(state.dockColumns ?? {})) {
      if (k.startsWith('left:')) nextDockColumns[k.replace('left:', 'right:')] = v;
      else if (k.startsWith('right:')) nextDockColumns[k.replace('right:', 'left:')] = v;
    }
    activeDrawers = {};
    notifyDrawers();
    commit({ ...state, panels, dockColumns: nextDockColumns, dockSize: { ...state.dockSize, left: state.dockSize.right, right: state.dockSize.left } });
  },
  setFloat: (id: PanelId, float: FloatRect) => patchPanel(id, { float }),
  setWeights: (weights: Partial<Record<PanelId, number>>) => {
    const panels = { ...state.panels };
    for (const [id, weight] of Object.entries(weights) as Array<[PanelId, number]>) {
      panels[id] = { ...panels[id], weight };
    }
    commit({ ...state, panels });
  },
  setDockSize: (side: DockSide, size: number) => commit({ ...state, dockSize: { ...state.dockSize, [side]: size } }),
  setSlidersDock: (slidersDock: SlidersDock) =>
    commit({ ...state, slidersDock: normalizeSlidersDock(slidersDock, state.railSide) }),
  setSlidersWidth: (slidersWidth: number) => {
    const ui = getUiScale();
    commit({ ...state, slidersWidth: clampNum(slidersWidth, SLIDERS_WIDTH_MIN * ui, SLIDERS_WIDTH_MAX * ui) });
  },
  setToolRailWidth: (toolRailWidth: number) => {
    const ui = getUiScale();
    commit({ ...state, toolRailWidth: clampNum(toolRailWidth, TOOL_RAIL_WIDTH_MIN * ui, TOOL_RAIL_WIDTH_MAX * ui) });
  },
  reset: () => {
    dockActions.closeAllDockDrawers();
    commit(scaledLayout(defaultLayout(), getUiScale()));
  },
};

/** Dock widths and floating window sizes are pixels: they grow / shrink with 介面縮放 */
function scaledLayout(s: DockLayoutState, factor: number): DockLayoutState {
  if (factor === 1) return s;
  const panels = { ...s.panels };
  for (const id of LAYOUT_PANEL_IDS) {
    const f = panels[id].float;
    panels[id] = { ...panels[id], float: { ...f, w: Math.round(f.w * factor), h: Math.round(f.h * factor) } };
  }
  const dockSize = { left: Math.round(s.dockSize.left * factor), right: Math.round(s.dockSize.right * factor), bottom: Math.round(s.dockSize.bottom * factor) };
  const dockColumns = Object.fromEntries(Object.entries(s.dockColumns ?? {}).map(([k, v]) => [
    k,
    v.width !== undefined ? { ...v, width: Math.round(v.width * factor) } : v,
  ]));
  const slidersWidth = Math.round((s.slidersWidth || 44) * factor);
  const toolRailWidth = Math.round((s.toolRailWidth || 78) * factor);
  return { ...s, panels, dockSize, dockColumns, slidersWidth, toolRailWidth };
}
onUiRescale((factor) => commit(scaledLayout(state, factor)));

export const getDockLayout = () => state;

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export const useDockLayout = () => useSyncExternalStore(subscribe, getDockLayout, getDockLayout);

const TOUCH_UNDER_1280 = '(pointer: coarse) and (max-width: 1279px)';
/** A phone's shorter screen side is under 600 CSS px, in portrait and landscape alike. */
const isPhoneScreen = () => typeof window !== 'undefined' && Math.min(window.screen.width, window.screen.height) < 600;

/**
 * Phone layout (bottom tool bar, panels as sheets). A phone keeps it when turned sideways and
 * switches to the desktop layout only through 桌面模式, in either orientation. Other screens use
 * it below 768 px wide.
 */
export const usePhoneLayout = () => {
  const layout = useDockLayout();
  const narrow = useMediaQuery('(max-width: 767px)');
  const touchLandscape = useMediaQuery('(any-pointer: coarse) and (max-height: 599px) and (orientation: landscape) and (max-width: 1100px)');
  return isPhoneScreen() || touchLandscape ? !layout.desktopMode : narrow;
};

/**
 * Floating windows need room and a precise pointer: on a touch screen narrower than 1280 px
 * floating panels dock on the right unless 桌面模式 is on. A Samsung DeX desktop has a mouse,
 * so it floats freely.
 */
export const useFloatsAllowed = () => {
  const layout = useDockLayout();
  const touchUnder1280 = useMediaQuery(TOUCH_UNDER_1280);
  return layout.desktopMode || !touchUnder1280;
};

/**
 * Touch tablet canvas-first layout: active on touch tablets (`(pointer: coarse)` under 1280px)
 * when not in 桌面模式 and not already using phone layout. Never active on desktop/mouse screens.
 */
export const useTouchTabletLayout = () => {
  const layout = useDockLayout();
  const phone = usePhoneLayout();
  const touchUnder1280 = useMediaQuery(TOUCH_UNDER_1280);
  return !layout.desktopMode && !phone && touchUnder1280;
};

/** True when either phone layout or non-desktop touch tablet canvas-first mode is active. */
export const useTouchCanvasMode = () => {
  const phone = usePhoneLayout();
  const tablet = useTouchTabletLayout();
  return phone || tablet;
};

/** 桌面模式 matters on phones (layout) and touch tablets (floating); a mouse screen never needs it. */
export const useDesktopModeAvailable = () => useMediaQuery(TOUCH_UNDER_1280) || isPhoneScreen();

export const PANEL_TITLES: Record<PanelId, string> = {
  navigator: '導航器',
  info: '資訊',
  brushToolset: '輔助工具集',
  color: '色彩',
  subView: '子視圖',
  mirrorView: '同步檢視窗',
  history: '歷史紀錄',
  autoActions: '自動動作',
  toolProps: '工具屬性',
  layers: '圖層',
  layerProps: '圖層屬性',
  members: '成員',
  oplog: '操作日誌',
  quickKeys: '快捷鍵面板',
  valuePicker: '固定灰度取色板',
  swatches: '常用色票組',
  colorHistory: '顏色歷史',
  reference3d: '3D 參考',
  materials: '素材庫',
  shots: '鏡頭列',
  filters: '濾鏡',
  align: '對齊',
  celStudio: '動畫畫格視窗',
  onion: '洋蔥皮與透光台',
};

// ---------------------------------------------------------------- workspace presets (工作區預設集)

/** Built-in workspaces: 插畫標準 / 漫畫分鏡 / 動畫模式 / 多人繪茶 */
export const BUILTIN_WORKSPACE_IDS = ['illustration', 'comic', 'animation', 'collab'] as const;
export type BuiltinWorkspaceId = typeof BUILTIN_WORKSPACE_IDS[number];
export const isBuiltinWorkspaceId = (id: unknown): id is BuiltinWorkspaceId =>
  typeof id === 'string' && (BUILTIN_WORKSPACE_IDS as readonly string[]).includes(id);
/** Built-ins that also open the animation timeline when applied */
export const TIMELINE_WORKSPACE_IDS: ReadonlySet<string> = new Set<BuiltinWorkspaceId>(['animation']);

/** The built-in layout at 100 % UI scale (painter's own rail side / slider widths are kept on apply) */
export function builtinWorkspaceLayout(id: BuiltinWorkspaceId): DockLayoutState {
  const base = defaultLayout();
  const panels = base.panels;
  const set = (panel: PanelId, patch: Partial<PanelLayout>) => { panels[panel] = { ...panels[panel], ...patch }; };
  switch (id) {
    case 'illustration':
      break; // the standard arrangement: tool settings and colour left; navigator / info and layers right
    case 'comic':
      // Storyboards: references beside the navigator, a taller layer list for many panels and balloons
      set('subView', { visible: true, place: 'right', weight: 1.5 });
      set('layers', { weight: 1.8 });
      base.order = [...base.order.filter((p) => p !== 'subView')];
      base.order.splice(base.order.indexOf('info') + 1, 0, 'subView');
      break;
    case 'animation':
      for (const id of ['navigator', 'info', 'brushToolset', 'colorHistory', 'shots'] as const) set(id, { visible: false });
      set('colorHistory', { group: 'color' });
      set('layers', { visible: true, place: 'right', weight: 2 });
      base.activeTab.layers = 'layers';
      set('swatches', { visible: true, place: 'right', weight: 1 });
      set('history', { visible: true, place: 'right', group: 'swatches', weight: 1 });
      base.activeTab.onion = 'celStudio';
      set('celStudio', { visible: true, place: 'right', group: 'onion', weight: 1.3 });
      set('onion', { visible: true, place: 'right', weight: 1.3 });
      base.activeTab.swatches = 'swatches';
      base.dockSize.left = 224;
      base.order = [...base.order.filter(p => !['layers', 'layerProps', 'swatches', 'history', 'onion', 'celStudio'].includes(p)),
        'layers', 'layerProps', 'swatches', 'history', 'onion', 'celStudio'];
      break;
    case 'collab':
      // Drawing together: who is here on the right, the room's activity at the bottom
      set('members', { visible: true, place: 'right', weight: 0.9 });
      set('oplog', { visible: true, place: 'bottom' });
      set('brushToolset', { visible: false });
      break;
  }
  return { ...base, workspaceId: id };
}

const PANEL_PLACES: readonly PanelPlace[] = ['left', 'right', 'bottom', 'float'];
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const finiteOr = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const clampTo = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function sanitizePanel(id: PanelId, raw: unknown, base: PanelLayout): PanelLayout {
  if (!isRecord(raw)) return base;
  const float = isRecord(raw.float) ? raw.float : {};
  let place = PANEL_PLACES.includes(raw.place as PanelPlace) ? raw.place as PanelPlace : base.place;
  if (isToolDockPanel(id) && place === 'bottom') place = base.place; // tool windows never dock at the bottom
  const group = typeof raw.group === 'string' && raw.group.trim() && raw.group.length <= 64 && !UNSAFE_KEYS.has(raw.group) ? raw.group : base.group;
  const basePanel: PanelLayout = {
    visible: typeof raw.visible === 'boolean' ? raw.visible : base.visible,
    place,
    collapsed: typeof raw.collapsed === 'boolean' ? raw.collapsed : base.collapsed,
    weight: clampTo(finiteOr(raw.weight, base.weight), 0.2, 6),
    float: {
      x: Math.round(clampTo(finiteOr(float.x, base.float.x), -4000, 8000)),
      y: Math.round(clampTo(finiteOr(float.y, base.float.y), -200, 8000)),
      w: Math.round(clampTo(finiteOr(float.w, base.float.w), 160, 4000)),
      h: Math.round(clampTo(finiteOr(float.h, base.float.h), 120, 4000)),
    },
    group,
  };
  return (place === 'left' || place === 'right') && typeof raw.col === 'number' && Number.isFinite(raw.col) && raw.col > 0
    ? withPanelCol(basePanel, raw.col)
    : basePanel;
}

/**
 * A layout from outside the app's own storage (an imported .lumina-workspace.json or a saved preset),
 * checked field by field: unknown panels and keys are dropped, numbers clamped, missing panels get
 * their defaults. Returns null when it is not a layout at all. desktopMode always stays the device's.
 */
export function sanitizeDockLayout(raw: unknown): DockLayoutState | null {
  if (!isRecord(raw) || !isRecord(raw.panels)) return null;
  const base = defaultLayout();
  const rawPanels = raw.panels;
  if (!LAYOUT_PANEL_IDS.some((id) => isRecord(ownValue(rawPanels, id)))) return null;
  const panels = { ...base.panels };
  for (const id of LAYOUT_PANEL_IDS) panels[id] = sanitizePanel(id, ownValue(rawPanels, id), base.panels[id]);
  const order: PanelId[] = [];
  for (const id of Array.isArray(raw.order) ? raw.order : []) {
    if (typeof id === 'string' && LAYOUT_PANEL_IDS.includes(id as PanelId) && !order.includes(id as PanelId)) order.push(id as PanelId);
  }
  if (!isRecord(ownValue(rawPanels, 'info'))) {
    // A layout file from before the info panel: the info tab joins the navigator
    panels.info = { ...panels.info, place: panels.navigator.place, group: panels.navigator.group };
    if (!order.includes('info') && order.includes('navigator')) order.splice(order.indexOf('navigator') + 1, 0, 'info');
  }
  order.push(...LAYOUT_PANEL_IDS.filter((id) => !order.includes(id)));
  if (!isRecord(ownValue(rawPanels, 'layerProps'))) placeLayerPropsByLayers(panels, order);
  if (!isRecord(ownValue(rawPanels, 'swatches'))) placeSwatchesByColor(panels, order);
  const dockSize = isRecord(raw.dockSize) ? raw.dockSize : {};
  const activeTab = Object.fromEntries(Object.entries(isRecord(raw.activeTab) ? raw.activeTab : {})
    .filter(([group, id]) => !UNSAFE_KEYS.has(group) && group.length <= 64 && typeof id === 'string' && LAYOUT_PANEL_IDS.includes(id as PanelId))) as Record<string, PanelId>;
  const floatGroups = Object.fromEntries(Object.entries(normalizeFloatGroups(raw.floatGroups))
    .filter(([group]) => !UNSAFE_KEYS.has(group) && group.length <= 64));
  const railSide = raw.railSide === 'right' ? 'right' : 'left';
  return {
    ...base,
    panels,
    order,
    dockSize: {
      left: Math.round(clampTo(finiteOr(dockSize.left, base.dockSize.left), 160, 900)),
      right: Math.round(clampTo(finiteOr(dockSize.right, base.dockSize.right), 160, 900)),
      bottom: Math.round(clampTo(finiteOr(dockSize.bottom, base.dockSize.bottom), 100, 700)),
    },
    dockColumns: normalizeDockColumns(raw.dockColumns),
    activeTab,
    floatGroups,
    desktopMode: state.desktopMode,
    railSide,
    slidersDock: normalizeSlidersDock(raw.slidersDock, railSide),
    slidersWidth: Math.round(clampTo(finiteOr(raw.slidersWidth, base.slidersWidth), SLIDERS_WIDTH_MIN, SLIDERS_WIDTH_MAX * 3)),
    toolRailWidth: Math.round(clampTo(finiteOr(raw.toolRailWidth, base.toolRailWidth), TOOL_RAIL_WIDTH_MIN, TOOL_RAIL_WIDTH_MAX * 3)),
    workspaceId: null,
  };
}

export interface CustomWorkspacePreset {
  id: string;
  name: string;
  createdAt: number;
  /** UI scale the layout's pixel sizes were saved at (re-scaled to the current one on apply) */
  uiScale: number;
  layout: DockLayoutState;
}

const WORKSPACES_KEY = 'atelier_workspace_presets_v1';
export const MAX_CUSTOM_WORKSPACES = 20;
export const WORKSPACE_NAME_MAX = 40;
export const WORKSPACE_FILE_FORMAT = 'lumina-workspace';
export const WORKSPACE_FILE_VERSION = 1;
export const WORKSPACE_FILE_EXTENSION = '.lumina-workspace.json';
export const WORKSPACE_FILE_MAX_BYTES = 256 * 1024;

export const normalizeWorkspaceName = (name: unknown): string =>
  typeof name === 'string' ? name.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, WORKSPACE_NAME_MAX) : '';

const normalizeUiScale = (value: unknown) => clampTo(finiteOr(value, 1), 0.5, 3);

function sanitizeCustomWorkspace(raw: unknown): CustomWorkspacePreset | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.startsWith('custom-') || raw.id.length > 80) return null;
  const name = normalizeWorkspaceName(raw.name);
  const layout = sanitizeDockLayout(raw.layout);
  if (!name || !layout) return null;
  return { id: raw.id, name, createdAt: finiteOr(raw.createdAt, 0), uiScale: normalizeUiScale(raw.uiScale), layout };
}

export function loadCustomWorkspaces(storage?: Pick<Storage, 'getItem'> | null): CustomWorkspacePreset[] {
  try {
    const raw = (storage === undefined ? localStorage : storage)?.getItem(WORKSPACES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: CustomWorkspacePreset[] = [];
    for (const entry of parsed) {
      const preset = sanitizeCustomWorkspace(entry);
      if (!preset || seen.has(preset.id)) continue;
      seen.add(preset.id);
      out.push(preset);
      if (out.length >= MAX_CUSTOM_WORKSPACES) break;
    }
    return out;
  } catch {
    return [];
  }
}

let customWorkspaces: CustomWorkspacePreset[] = typeof window === 'undefined' ? [] : loadCustomWorkspaces();
const customListeners = new Set<() => void>();
const appliedListeners = new Set<(id: string) => void>();

const commitCustomWorkspaces = (next: CustomWorkspacePreset[]) => {
  customWorkspaces = next;
  try {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(next));
  } catch {
    // storage blocked: the presets last until the app closes
  }
  customListeners.forEach((listener) => listener());
};

export const getCustomWorkspaces = () => customWorkspaces;
const subscribeCustomWorkspaces = (listener: () => void) => {
  customListeners.add(listener);
  return () => { customListeners.delete(listener); };
};
export const useCustomWorkspaces = () => useSyncExternalStore(subscribeCustomWorkspaces, getCustomWorkspaces, getCustomWorkspaces);

/** Called with the preset id each time a workspace is applied (the workspace opens the timeline for 逐格動畫) */
export const subscribeWorkspaceApplied = (listener: (id: string) => void) => {
  appliedListeners.add(listener);
  return () => { appliedListeners.delete(listener); };
};

const uniqueWorkspaceName = (name: string) => {
  const taken = new Set(customWorkspaces.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let i = 2; i < 100; i++) {
    const suffix = ` (${i})`;
    const candidate = `${name.slice(0, WORKSPACE_NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${name.slice(0, WORKSPACE_NAME_MAX - 6)} (${Date.now() % 1000})`;
};

const newWorkspaceId = () => `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const snapshotLayout = (layout: DockLayoutState): DockLayoutState => JSON.parse(JSON.stringify(layout)) as DockLayoutState;

export type WorkspaceFileErrorCode = 'tooLarge' | 'invalidJson' | 'wrongFormat' | 'unsupportedVersion' | 'invalidLayout' | 'full';
export class WorkspaceFileError extends Error {
  constructor(public readonly code: WorkspaceFileErrorCode) {
    super(`Workspace file: ${code}`);
    this.name = 'WorkspaceFileError';
  }
}

export interface WorkspaceFileContent {
  name: string;
  uiScale: number;
  layout: DockLayoutState;
}

export function serializeWorkspaceFile(name: string, layout: DockLayoutState, uiScale = getUiScale()): string {
  const { desktopMode: _device, workspaceId: _applied, ...portable } = snapshotLayout(layout);
  return JSON.stringify({
    format: WORKSPACE_FILE_FORMAT,
    version: WORKSPACE_FILE_VERSION,
    app: 'Lumina Drift',
    name: normalizeWorkspaceName(name),
    exportedAt: new Date().toISOString(),
    uiScale: normalizeUiScale(uiScale),
    layout: portable,
  }, null, 2);
}

export function parseWorkspaceFile(text: string): WorkspaceFileContent {
  if (typeof text !== 'string' || text.length > WORKSPACE_FILE_MAX_BYTES) throw new WorkspaceFileError('tooLarge');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new WorkspaceFileError('invalidJson');
  }
  if (!isRecord(parsed) || parsed.format !== WORKSPACE_FILE_FORMAT) throw new WorkspaceFileError('wrongFormat');
  if (typeof parsed.version !== 'number' || !Number.isInteger(parsed.version)) throw new WorkspaceFileError('wrongFormat');
  if (parsed.version > WORKSPACE_FILE_VERSION || parsed.version < 1) throw new WorkspaceFileError('unsupportedVersion');
  const layout = sanitizeDockLayout(parsed.layout);
  if (!layout) throw new WorkspaceFileError('invalidLayout');
  return { name: normalizeWorkspaceName(parsed.name), uiScale: normalizeUiScale(parsed.uiScale), layout };
}

/** A safe file name for an exported workspace */
export const workspaceFileName = (name: string) =>
  `${(normalizeWorkspaceName(name) || 'workspace').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}${WORKSPACE_FILE_EXTENSION}`;

const SNAPSHOTS_KEY = 'atelier_workspace_snapshots_v1';
const AUTO_KEY = 'atelier_auto_switch_animation_workspace';
const RETURN_KEY = 'atelier_animation_return_workspace';
const snapshots = new Map<string, { layout: DockLayoutState; uiScale: number }>();
let returnWorkspace = 'illustration';
let autoSwitchAnimationWorkspace = false;
const autoListeners = new Set<() => void>();
try {
  autoSwitchAnimationWorkspace = localStorage.getItem(AUTO_KEY) === 'true';
  const previous = localStorage.getItem(RETURN_KEY);
  if (previous && previous !== 'animation') returnWorkspace = previous;
  const saved: unknown = JSON.parse(localStorage.getItem(SNAPSHOTS_KEY) || '{}');
  if (isRecord(saved)) for (const [id, item] of Object.entries(saved)) {
    if (!isRecord(item) || (!isBuiltinWorkspaceId(id) && !customWorkspaces.some(p => p.id === id))) continue;
    const layout = sanitizeDockLayout(item.layout);
    if (layout) snapshots.set(id, { layout, uiScale: normalizeUiScale(item.uiScale) });
  }
} catch { /* Session only */ }

function persistSnapshots() {
  try {
    localStorage.setItem(SNAPSHOTS_KEY, JSON.stringify(Object.fromEntries(snapshots)));
    localStorage.setItem(RETURN_KEY, returnWorkspace);
  } catch { /* Session only */ }
}

function rememberWorkspace() {
  snapshots.set(state.workspaceId ?? 'illustration', { layout: snapshotLayout(state), uiScale: getUiScale() });
  persistSnapshots();
}

export const useAutoSwitchAnimationWorkspace = () => useSyncExternalStore(
  notify => { autoListeners.add(notify); return () => { autoListeners.delete(notify); }; },
  () => autoSwitchAnimationWorkspace, () => false,
);

export const workspaceActions = {
  setAutoSwitchAnimationWorkspace: (enabled: boolean) => {
    autoSwitchAnimationWorkspace = enabled;
    try { localStorage.setItem(AUTO_KEY, String(enabled)); } catch { /* Session only */ }
    autoListeners.forEach(notify => notify());
  },
  toggleAnimationWorkspace: (): boolean => state.workspaceId !== 'animation'
    ? workspaceActions.apply('animation')
    : workspaceActions.apply(returnWorkspace) || workspaceActions.apply('illustration'),
  resetWorkspaceSnapshot: (id: string) => {
    snapshots.delete(id);
    persistSnapshots();
    if ((state.workspaceId ?? 'illustration') === id) workspaceActions.apply(id, true);
  },
  /** Applies a built-in or custom preset; false when the id is unknown */
  apply: (id: string, reset = false): boolean => {
    let next: DockLayoutState | null = null;
    if (isBuiltinWorkspaceId(id)) {
      const layout = scaledLayout(builtinWorkspaceLayout(id), getUiScale());
      // Built-ins arrange panels; the painter's rail and sliders preferences stay theirs
      next = {
        ...layout,
        desktopMode: state.desktopMode,
        railSide: state.railSide,
        slidersDock: state.slidersDock,
        slidersWidth: state.slidersWidth,
        toolRailWidth: state.toolRailWidth,
      };
    } else {
      const preset = customWorkspaces.find((p) => p.id === id);
      const layout = preset && sanitizeDockLayout(preset.layout);
      if (preset && layout) next = { ...scaledLayout(layout, getUiScale() / preset.uiScale), desktopMode: state.desktopMode, workspaceId: id };
    }
    if (!next) return false;
    const current = state.workspaceId ?? 'illustration';
    if (!reset && current === id) next = { ...state, workspaceId: id };
    else if (current !== id) {
      if (id === 'animation') returnWorkspace = current;
      rememberWorkspace();
      const saved = snapshots.get(id);
      if (saved) next = { ...scaledLayout(snapshotLayout(saved.layout), getUiScale() / saved.uiScale),
        desktopMode: state.desktopMode, workspaceId: id };
    }
    commit(next);
    appliedListeners.forEach((listener) => listener(id));
    return true;
  },
  /** Saves the current layout as a custom preset (a preset with the same name is updated) */
  saveCurrent: (name: string): CustomWorkspacePreset | null => {
    const clean = normalizeWorkspaceName(name);
    if (!clean) return null;
    const existing = customWorkspaces.find((p) => p.name === clean);
    if (!existing && customWorkspaces.length >= MAX_CUSTOM_WORKSPACES) return null;
    const preset: CustomWorkspacePreset = {
      id: existing?.id ?? newWorkspaceId(),
      name: clean,
      createdAt: Date.now(),
      uiScale: normalizeUiScale(getUiScale()),
      layout: { ...snapshotLayout(state), workspaceId: null },
    };
    if (state.workspaceId !== preset.id) rememberWorkspace();
    snapshots.delete(preset.id);
    persistSnapshots();
    commitCustomWorkspaces(existing ? customWorkspaces.map((p) => (p.id === existing.id ? preset : p)) : [...customWorkspaces, preset]);
    commit({ ...state, workspaceId: preset.id });
    return preset;
  },
  remove: (id: string) => {
    if (!customWorkspaces.some((p) => p.id === id)) return;
    snapshots.delete(id);
    persistSnapshots();
    commitCustomWorkspaces(customWorkspaces.filter((p) => p.id !== id));
    if (state.workspaceId === id) commit({ ...state, workspaceId: null });
  },
  /** The file text for a preset (or the current layout when id is null) */
  exportFile: (id: string | null, name = 'workspace'): { fileName: string; text: string } | null => {
    if (id === null) return { fileName: workspaceFileName(name), text: serializeWorkspaceFile(name, state) };
    const preset = customWorkspaces.find((p) => p.id === id);
    if (preset) return { fileName: workspaceFileName(preset.name), text: serializeWorkspaceFile(preset.name, preset.layout, preset.uiScale) };
    if (isBuiltinWorkspaceId(id)) return { fileName: workspaceFileName(name), text: serializeWorkspaceFile(name, builtinWorkspaceLayout(id), 1) };
    return null;
  },
  /** Adds an imported workspace file as a custom preset and applies it (throws WorkspaceFileError) */
  importFile: (text: string, fallbackName: string): CustomWorkspacePreset => {
    const content = parseWorkspaceFile(text);
    if (customWorkspaces.length >= MAX_CUSTOM_WORKSPACES) throw new WorkspaceFileError('full');
    const preset: CustomWorkspacePreset = {
      id: newWorkspaceId(),
      name: uniqueWorkspaceName(content.name || normalizeWorkspaceName(fallbackName) || 'Workspace'),
      createdAt: Date.now(),
      uiScale: content.uiScale,
      layout: content.layout,
    };
    commitCustomWorkspaces([...customWorkspaces, preset]);
    workspaceActions.apply(preset.id);
    return preset;
  },
};
