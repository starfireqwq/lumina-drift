import { useSyncExternalStore } from 'react';

export type WorkspaceInterfaceMode = 'professional' | 'tablet-minimal' | 'pocket' | 'desktop-minimal';
export type DesktopMinimalModuleKey =
  | 'topMenuBar' | 'toolOptionsBar' | 'statusBar' | 'canvasTabsBar' | 'leftToolRail' | 'sideSliders';
export type DesktopMinimalModules = Record<DesktopMinimalModuleKey, boolean>;
export type QuickCapsuleActionId =
  | 'brush' | 'eraser' | 'lasso' | 'bucket' | 'eyedropper' | 'smudge' | 'liquify' | 'shape' | 'text' | 'hand'
  | 'transform' | 'vector' | 'ruler' | 'timeline'
  | 'undo' | 'redo' | 'color' | 'layers' | 'brushes' | 'reference3d' | 'mixPad' | 'importMedia' | 'filters' | 'mirrorX'
  | 'fitView' | 'clearLayer' | 'edgeToEdge' | 'plugins' | 'fullscreen';
export type QuickCapsuleDockEdge = 'top' | 'bottom' | 'left' | 'right' | 'float';

export type QuickCapsuleConfig = {
  items: QuickCapsuleActionId[];
  orientation: 'horizontal' | 'vertical';
  dockEdge: QuickCapsuleDockEdge;
  pos: { x: number; y: number } | null;
  collapsed: boolean;
};

export type DesktopMinimalPreset = {
  id: string;
  name: string;
  builtin?: boolean;
  modules: DesktopMinimalModules;
  capsule: QuickCapsuleConfig;
  edgeToEdgeCanvas: boolean;
  updatedAt: number;
};

export type FloatingSlidersState = {
  enabled: boolean;
  pos: { x: number; y: number } | null;
};

export type WorkspaceModeState = {
  mode: WorkspaceInterfaceMode;
  previousMode: WorkspaceInterfaceMode;
  edgeToEdgeCanvas: boolean;
  springMotion: boolean;
  floatingSliders: FloatingSlidersState;
  tabletCapsuleItems: QuickCapsuleActionId[];
  desktopMinimal: {
    modules: DesktopMinimalModules;
    capsule: QuickCapsuleConfig;
    activePresetId: string | null;
    customPresets: DesktopMinimalPreset[];
  };
};

export type WorkspaceChromeVisibility = {
  showTopMenuBar: boolean;
  showCanvasTabs: boolean;
  showToolOptionsBar: boolean;
  showLeftToolRail: boolean;
  showSideSliders: boolean;
  showDesktopDocks: boolean;
  showFloatingPanels: boolean;
  showPopoutPanels: boolean;
  showStatusBar: boolean;
  showLegacyTouchChrome: boolean;
  showTabletMinimalChrome: boolean;
  showPocketChrome: boolean;
  showDesktopMinimalCapsule: boolean;
  edgeToEdgeCanvas: boolean;
  drawerPlacement: 'bottom' | 'right';
};

export const WORKSPACE_MODE_STORAGE_KEY = 'atelier_workspace_mode_v1';
export const QUICK_CAPSULE_ACTION_IDS: readonly QuickCapsuleActionId[] = [
  'brush', 'eraser', 'lasso', 'bucket', 'eyedropper', 'smudge', 'liquify', 'shape', 'text', 'hand', 'undo', 'redo',
  'color', 'layers', 'brushes', 'reference3d', 'mixPad', 'importMedia', 'filters', 'mirrorX', 'fitView', 'clearLayer',
  'edgeToEdge', 'plugins', 'fullscreen', 'transform', 'vector', 'ruler', 'timeline',
];
export const DESKTOP_MINIMAL_MODULE_KEYS: readonly DesktopMinimalModuleKey[] = [
  'topMenuBar', 'toolOptionsBar', 'statusBar', 'canvasTabsBar', 'leftToolRail', 'sideSliders',
];
export const MAX_CUSTOM_DESKTOP_MINIMAL_PRESETS = 16;

const DEFAULT_MODULES: DesktopMinimalModules = {
  topMenuBar: false,
  toolOptionsBar: false,
  statusBar: false,
  canvasTabsBar: true,
  leftToolRail: false,
  sideSliders: true,
};
const DEFAULT_CAPSULE: QuickCapsuleConfig = {
  items: ['brush', 'eraser', 'undo', 'redo', 'color', 'layers', 'brushes', 'fitView'],
  orientation: 'horizontal',
  dockEdge: 'bottom',
  pos: null,
  collapsed: false,
};
const TABLET_CAPSULE_ITEMS: readonly QuickCapsuleActionId[] = [
  'brush', 'eraser', 'liquify', 'undo', 'redo', 'color', 'layers', 'brushes',
];

// Keep saved defaults compatible. Add the shortcut only when displaying the stock layout.
export function visibleCapsuleItems(items: QuickCapsuleActionId[], desktop: boolean): QuickCapsuleActionId[] {
  const defaults = desktop ? DEFAULT_CAPSULE.items : TABLET_CAPSULE_ITEMS;
  if (items.length !== defaults.length || !items.every((id, i) => id === defaults[i])) return items;
  const index = items.indexOf('layers') + 1;
  return [...items.slice(0, index), 'clearLayer', ...items.slice(index)];
}

// The navbar and workspace are siblings. Never dispatch a command to a different canvas.
type ClearCommand = { hasSelection: boolean; onClearLayer: () => void };
const clearCommands = new Map<string, ClearCommand>();
const clearListeners = new Set<() => void>();
export function registerClearCommand(id: string, command: ClearCommand) {
  clearCommands.set(id, command);
  clearListeners.forEach(fn => fn());
  return () => {
    if (clearCommands.get(id) !== command) return;
    clearCommands.delete(id);
    clearListeners.forEach(fn => fn());
  };
}

function subscribeClearCommand(fn: () => void) {
  clearListeners.add(fn);
  return () => { clearListeners.delete(fn); };
}

export function useClearCommand(id?: string) {
  return useSyncExternalStore(subscribeClearCommand, () => id ? clearCommands.get(id) : undefined);
}

export const BUILTIN_DESKTOP_MINIMAL_PRESETS: readonly DesktopMinimalPreset[] = [
  {
    id: 'minimal-lineart', name: 'Line Art', builtin: true, updatedAt: 0, edgeToEdgeCanvas: false,
    modules: { ...DEFAULT_MODULES, toolOptionsBar: true, sideSliders: true },
    capsule: { ...DEFAULT_CAPSULE, items: ['brush', 'eraser', 'lasso', 'undo', 'redo', 'layers', 'mirrorX', 'fitView'] },
  },
  {
    id: 'minimal-painterly', name: 'Painterly', builtin: true, updatedAt: 0, edgeToEdgeCanvas: true,
    modules: { ...DEFAULT_MODULES, sideSliders: true },
    capsule: { ...DEFAULT_CAPSULE, items: ['brush', 'eraser', 'smudge', 'eyedropper', 'color', 'mixPad', 'brushes', 'layers'] },
  },
  {
    id: 'minimal-pose3d', name: '3D Pose', builtin: true, updatedAt: 0, edgeToEdgeCanvas: false,
    modules: { ...DEFAULT_MODULES, statusBar: true, sideSliders: true },
    capsule: { ...DEFAULT_CAPSULE, items: ['reference3d', 'hand', 'brush', 'eraser', 'layers', 'fitView'] },
  },
];

function asRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

function normalizeMode(raw: unknown): WorkspaceInterfaceMode {
  switch (raw) {
    case 'tablet-minimal':
    case 'pocket':
    case 'desktop-minimal':
      return raw;
    default:
      return 'professional';
  }
}

function isCapsuleAction(raw: unknown): raw is QuickCapsuleActionId {
  return QUICK_CAPSULE_ACTION_IDS.includes(raw as QuickCapsuleActionId);
}

function normalizeItems(raw: unknown, fallback: readonly QuickCapsuleActionId[]): QuickCapsuleActionId[] {
  const items = Array.isArray(raw) ? [...new Set(raw.filter(isCapsuleAction))] : [];
  return items.length ? items : [...fallback];
}

function normalizeModules(raw: unknown, fallback = DEFAULT_MODULES): DesktopMinimalModules {
  const source = asRecord(raw);
  const modules = { ...fallback };
  for (const key of DESKTOP_MINIMAL_MODULE_KEYS) {
    const value = source[key];
    if (typeof value === 'boolean') modules[key] = value;
  }
  return modules;
}

function isDockEdge(raw: unknown): raw is QuickCapsuleDockEdge {
  return raw === 'top' || raw === 'bottom' || raw === 'left' || raw === 'right' || raw === 'float';
}

function isFiniteNumber(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw);
}

function normalizeCapsule(raw: unknown, fallback = DEFAULT_CAPSULE): QuickCapsuleConfig {
  const source = asRecord(raw);
  const { x, y } = asRecord(source.pos);
  return {
    items: normalizeItems(source.items, fallback.items),
    orientation: source.orientation === 'horizontal' || source.orientation === 'vertical'
      ? source.orientation : fallback.orientation,
    dockEdge: isDockEdge(source.dockEdge) ? source.dockEdge : fallback.dockEdge,
    pos: source.pos === null ? null : isFiniteNumber(x) && isFiniteNumber(y) ? { x, y } : fallback.pos,
    collapsed: typeof source.collapsed === 'boolean' ? source.collapsed : fallback.collapsed,
  };
}

function normalizeCustomPresets(raw: unknown): DesktopMinimalPreset[] {
  const presets: DesktopMinimalPreset[] = [];
  if (!Array.isArray(raw)) return presets;

  const ids = new Set(BUILTIN_DESKTOP_MINIMAL_PRESETS.map(preset => preset.id));
  for (const entry of raw) {
    const preset = asRecord(entry);
    const id = typeof preset.id === 'string' ? preset.id.trim() : '';
    const name = typeof preset.name === 'string' ? preset.name.trim() : '';
    if (!id || !name || ids.has(id)) continue;
    ids.add(id);
    presets.push({
      id,
      name,
      modules: normalizeModules(preset.modules),
      capsule: normalizeCapsule(preset.capsule),
      edgeToEdgeCanvas: preset.edgeToEdgeCanvas === true,
      updatedAt: isFiniteNumber(preset.updatedAt) && preset.updatedAt >= 0 ? preset.updatedAt : 0,
    });
    if (presets.length === MAX_CUSTOM_DESKTOP_MINIMAL_PRESETS) break;
  }
  return presets;
}

export function normalizeWorkspaceModeState(raw: unknown): WorkspaceModeState {
  const source = asRecord(raw);
  const desktop = asRecord(source.desktopMinimal);
  const customPresets = normalizeCustomPresets(desktop.customPresets);
  const activePresetId = [...BUILTIN_DESKTOP_MINIMAL_PRESETS, ...customPresets]
    .find(preset => preset.id === desktop.activePresetId)?.id ?? null;
  const floatingRaw = asRecord(source.floatingSliders);
  const floatPosRaw = asRecord(floatingRaw.pos);
  const floatingSliders: FloatingSlidersState = {
    enabled: floatingRaw.enabled === true,
    pos: isFiniteNumber(floatPosRaw.x) && isFiniteNumber(floatPosRaw.y) ? { x: floatPosRaw.x, y: floatPosRaw.y } : null,
  };
  return {
    mode: normalizeMode(source.mode),
    previousMode: normalizeMode(source.previousMode),
    edgeToEdgeCanvas: source.edgeToEdgeCanvas === true,
    springMotion: typeof source.springMotion === 'boolean' ? source.springMotion : true,
    floatingSliders,
    tabletCapsuleItems: normalizeItems(source.tabletCapsuleItems, TABLET_CAPSULE_ITEMS),
    desktopMinimal: {
      modules: normalizeModules(desktop.modules),
      capsule: normalizeCapsule(desktop.capsule),
      activePresetId,
      customPresets,
    },
  };
}

export function resolveWorkspaceChromeVisibility(params: {
  mode: WorkspaceInterfaceMode;
  canvasFullscreen: boolean;
  simpleModeActive: boolean;
  isPhone: boolean;
  isTouchTablet: boolean;
  desktopMinimal: WorkspaceModeState['desktopMinimal'];
  edgeToEdgeCanvas: boolean;
  /** A phone held sideways, with its bars folded away to leave the canvas some height */
  barsFolded?: boolean;
}): WorkspaceChromeVisibility {
  const { mode, canvasFullscreen, simpleModeActive, isPhone, isTouchTablet, desktopMinimal, edgeToEdgeCanvas } = params;
  const barsFolded = Boolean(params.barsFolded) && isPhone;
  let drawerPlacement: WorkspaceChromeVisibility['drawerPlacement'] = 'bottom';
  if (mode === 'desktop-minimal' || (mode === 'tablet-minimal' && !isPhone) || (mode === 'professional' && isTouchTablet)) {
    drawerPlacement = 'right';
  }
  const hidden: WorkspaceChromeVisibility = {
    showTopMenuBar: false,
    showCanvasTabs: false,
    showToolOptionsBar: false,
    showLeftToolRail: false,
    showSideSliders: false,
    showDesktopDocks: false,
    showFloatingPanels: false,
    showPopoutPanels: false,
    showStatusBar: false,
    showLegacyTouchChrome: false,
    showTabletMinimalChrome: false,
    showPocketChrome: false,
    showDesktopMinimalCapsule: false,
    edgeToEdgeCanvas,
    drawerPlacement,
  };
  if (canvasFullscreen) return { ...hidden, edgeToEdgeCanvas: true };

  switch (mode) {
    case 'professional': {
      const isTouchCanvasMode = isPhone || isTouchTablet;
      return {
        ...hidden,
        showTopMenuBar: !simpleModeActive,
        showCanvasTabs: !simpleModeActive && !barsFolded,
        showToolOptionsBar: !simpleModeActive && !barsFolded,
        showLeftToolRail: !isTouchCanvasMode,
        showSideSliders: !isTouchCanvasMode,
        showDesktopDocks: !isTouchCanvasMode,
        showFloatingPanels: true,
        showPopoutPanels: !isTouchCanvasMode,
        showStatusBar: !simpleModeActive && !barsFolded,
        showLegacyTouchChrome: isTouchCanvasMode,
        edgeToEdgeCanvas: false,
      };
    }
    case 'tablet-minimal':
      return { ...hidden, showFloatingPanels: true, showPopoutPanels: !isPhone, showTabletMinimalChrome: true };
    case 'pocket':
      return { ...hidden, showFloatingPanels: true, showPocketChrome: true };
    case 'desktop-minimal': {
      const { modules } = desktopMinimal;
      return {
        ...hidden,
        showTopMenuBar: modules.topMenuBar,
        showCanvasTabs: modules.canvasTabsBar,
        showToolOptionsBar: modules.toolOptionsBar,
        showLeftToolRail: modules.leftToolRail,
        showSideSliders: modules.sideSliders,
        showFloatingPanels: true,
        showPopoutPanels: true,
        showStatusBar: modules.statusBar,
        showDesktopMinimalCapsule: true,
      };
    }
  }
}

function readStoredState(): WorkspaceModeState {
  try {
    const raw = globalThis.localStorage?.getItem(WORKSPACE_MODE_STORAGE_KEY);
    return normalizeWorkspaceModeState(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeWorkspaceModeState(null);
  }
}

let state = readStoredState();
let serializedState = JSON.stringify(state);
const listeners = new Set<() => void>();

function commit(next: WorkspaceModeState, clearStorage = false): void {
  const serializedNext = JSON.stringify(next);
  const changed = serializedNext !== serializedState;
  if (!changed && !clearStorage) return;

  if (changed) {
    state = next;
    serializedState = serializedNext;
  }
  try {
    if (clearStorage) globalThis.localStorage?.removeItem(WORKSPACE_MODE_STORAGE_KEY);
    else globalThis.localStorage?.setItem(WORKSPACE_MODE_STORAGE_KEY, serializedNext);
  } catch {
    // Changes remain available for this session when storage is unavailable.
  }
  if (changed) for (const listener of listeners) listener();
}

export const getWorkspaceModeState = (): WorkspaceModeState => state;

export function subscribeWorkspaceModeState(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWorkspaceModeState(): WorkspaceModeState {
  return useSyncExternalStore(subscribeWorkspaceModeState, getWorkspaceModeState, getWorkspaceModeState);
}

function setMode(mode: WorkspaceInterfaceMode): void {
  if (mode !== state.mode) commit({ ...state, previousMode: state.mode, mode });
}

function setDesktopMinimalModules(partial: Partial<DesktopMinimalModules>): void {
  const desktop = state.desktopMinimal;
  const modules = normalizeModules(partial, desktop.modules);
  if (DESKTOP_MINIMAL_MODULE_KEYS.every(key => desktop.modules[key] === modules[key])) return;
  commit({ ...state, desktopMinimal: { ...desktop, modules, activePresetId: null } });
}

function setDesktopCapsule(partial: Partial<QuickCapsuleConfig>): void {
  const desktop = state.desktopMinimal;
  const capsule = normalizeCapsule(partial, desktop.capsule);
  if (JSON.stringify(capsule) === JSON.stringify(desktop.capsule)) return;
  commit({ ...state, desktopMinimal: { ...desktop, capsule, activePresetId: null } });
}

type CapsuleTarget = 'desktop' | 'tablet';

function getCapsuleItems(target: CapsuleTarget): QuickCapsuleActionId[] {
  return target === 'desktop' ? state.desktopMinimal.capsule.items : state.tabletCapsuleItems;
}

function setCapsuleItems(target: CapsuleTarget, items: QuickCapsuleActionId[]): void {
  if (target === 'desktop') setDesktopCapsule({ items });
  else commit({ ...state, tabletCapsuleItems: items });
}

function applyDesktopMinimalPreset(presetId: string): boolean {
  const desktop = state.desktopMinimal;
  const preset = [...BUILTIN_DESKTOP_MINIMAL_PRESETS, ...desktop.customPresets].find(item => item.id === presetId);
  if (!preset) return false;
  commit({
    ...state,
    edgeToEdgeCanvas: preset.edgeToEdgeCanvas,
    desktopMinimal: {
      ...desktop,
      modules: normalizeModules(preset.modules),
      capsule: normalizeCapsule(preset.capsule),
      activePresetId: preset.id,
    },
  });
  return true;
}

export const workspaceModeActions = {
  setMode,
  toggleMinimalMode(isPhone: boolean): void {
    if (state.mode !== 'professional') setMode('professional');
    else if (isPhone) setMode('pocket');
    else setMode(state.previousMode === 'tablet-minimal' ? 'tablet-minimal' : 'desktop-minimal');
  },
  setEdgeToEdgeCanvas(enabled: boolean): void {
    if (enabled === state.edgeToEdgeCanvas) return;
    commit({ ...state, edgeToEdgeCanvas: enabled, desktopMinimal: { ...state.desktopMinimal, activePresetId: null } });
  },
  setSpringMotion(enabled: boolean): void {
    if (enabled === state.springMotion) return;
    commit({ ...state, springMotion: enabled });
  },
  setFloatingSliders(patch: Partial<FloatingSlidersState>): void {
    const next: FloatingSlidersState = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : state.floatingSliders.enabled,
      pos: patch.pos === undefined ? state.floatingSliders.pos : patch.pos,
    };
    if (next.enabled === state.floatingSliders.enabled && JSON.stringify(next.pos) === JSON.stringify(state.floatingSliders.pos)) return;
    commit({ ...state, floatingSliders: next });
  },
  setDesktopMinimalModule(key: DesktopMinimalModuleKey, visible: boolean): void {
    setDesktopMinimalModules({ [key]: visible });
  },
  setDesktopMinimalModules,
  setDesktopCapsule,
  addCapsuleItem(target: CapsuleTarget, id: QuickCapsuleActionId): void {
    const items = getCapsuleItems(target);
    if (isCapsuleAction(id) && !items.includes(id)) setCapsuleItems(target, [...items, id]);
  },
  removeCapsuleItem(target: CapsuleTarget, id: QuickCapsuleActionId): void {
    const items = getCapsuleItems(target);
    if (items.length > 1 && items.includes(id)) setCapsuleItems(target, items.filter(item => item !== id));
  },
  moveCapsuleItem(target: CapsuleTarget, id: QuickCapsuleActionId, dir: -1 | 1): void {
    const items = [...getCapsuleItems(target)];
    const from = items.indexOf(id);
    const to = from + dir;
    const neighbor = items[to];
    if (from < 0 || neighbor === undefined) return;
    items[from] = neighbor;
    items[to] = id;
    setCapsuleItems(target, items);
  },
  reorderCapsuleItems(target: CapsuleTarget, ids: readonly QuickCapsuleActionId[]): void {
    const items = getCapsuleItems(target);
    const ordered = new Set(ids.filter(id => items.includes(id)));
    for (const id of items) ordered.add(id);
    setCapsuleItems(target, [...ordered]);
  },
  applyDesktopMinimalPreset,
  saveDesktopMinimalPreset(name: string): DesktopMinimalPreset | null {
    const desktop = state.desktopMinimal;
    const trimmedName = name.trim();
    if (!trimmedName || desktop.customPresets.length >= MAX_CUSTOM_DESKTOP_MINIMAL_PRESETS) return null;

    const updatedAt = Date.now();
    const baseId = `custom-${updatedAt}`;
    let id = baseId;
    for (let suffix = 1; desktop.customPresets.some(preset => preset.id === id); suffix++) id = `${baseId}-${suffix}`;
    const preset: DesktopMinimalPreset = {
      id,
      name: trimmedName,
      modules: normalizeModules(desktop.modules),
      capsule: normalizeCapsule(desktop.capsule),
      edgeToEdgeCanvas: state.edgeToEdgeCanvas,
      updatedAt,
    };
    commit({
      ...state,
      desktopMinimal: { ...desktop, activePresetId: id, customPresets: [...desktop.customPresets, preset] },
    });
    return preset;
  },
  deleteDesktopMinimalPreset(presetId: string): boolean {
    const desktop = state.desktopMinimal;
    const customPresets = desktop.customPresets.filter(preset => preset.id !== presetId);
    if (customPresets.length === desktop.customPresets.length) return false;
    const activePresetId = desktop.activePresetId === presetId ? null : desktop.activePresetId;
    commit({ ...state, desktopMinimal: { ...desktop, customPresets, activePresetId } });
    return true;
  },
  cycleDesktopMinimalPreset(): void {
    const desktop = state.desktopMinimal;
    const presets = [...BUILTIN_DESKTOP_MINIMAL_PRESETS, ...desktop.customPresets];
    const index = presets.findIndex(preset => preset.id === desktop.activePresetId);
    const next = presets[(index + 1) % presets.length];
    if (next) applyDesktopMinimalPreset(next.id);
  },
  resetDesktopMinimal(): void {
    const defaults = normalizeWorkspaceModeState(null);
    commit({
      ...state,
      edgeToEdgeCanvas: defaults.edgeToEdgeCanvas,
      desktopMinimal: { ...defaults.desktopMinimal, customPresets: state.desktopMinimal.customPresets },
    });
  },
  resetForTests(): void {
    commit(normalizeWorkspaceModeState(null), true);
  },
};
