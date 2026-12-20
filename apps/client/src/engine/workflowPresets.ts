/**
 * 工作流按鈕: one tap puts back a saved "tool + brush + colour" combo (e.g. grey + pencil for
 * sketching, black + pen for inking). Buttons live in groups (tabs) so a sketch / ink / colour
 * set can sit side by side. Stored per viewer in localStorage; the canvas registers a host that
 * reads the current state and applies a button.
 */

export interface WorkflowPreset {
  id: string;
  name: string;
  /** The sub tool to switch to (toolCatalog SubToolId) */
  subToolId: string;
  /** The brush preset to load, when the combo is a brush */
  brushId: string | null;
  color: string | null;
  size: number | null;
  /** 0–1 */
  opacity: number | null;
}

export interface WorkflowGroup {
  id: string;
  name: string;
  presets: WorkflowPreset[];
}

export interface WorkflowPresetState {
  groups: WorkflowGroup[];
  activeGroupId: string;
}

export const WORKFLOW_PRESETS_STORAGE_KEY = 'atelier_workflow_presets_v1';
export const WORKFLOW_MAX_GROUPS = 8;
export const WORKFLOW_MAX_PRESETS = 24;
export const WORKFLOW_NAME_MAX = 24;

const HEX = /^#[0-9a-f]{6}$/i;

let idCounter = 0;
export function newWorkflowId(prefix: string) {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

const cleanName = (value: unknown, fallback: string) => {
  const name = typeof value === 'string' ? value.trim().slice(0, WORKFLOW_NAME_MAX) : '';
  return name || fallback;
};
const finiteOrNull = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : null;

export function normalizeWorkflowPreset(raw: unknown, index = 0): WorkflowPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.subToolId !== 'string' || !r.subToolId) return null;
  return {
    id: typeof r.id === 'string' && r.id ? r.id : `wf-${index}`,
    name: cleanName(r.name, r.subToolId),
    subToolId: r.subToolId,
    brushId: typeof r.brushId === 'string' && r.brushId ? r.brushId : null,
    color: typeof r.color === 'string' && HEX.test(r.color) ? r.color.toUpperCase() : null,
    size: finiteOrNull(r.size, 1, 5000),
    opacity: finiteOrNull(r.opacity, 0, 1),
  };
}

export function defaultWorkflowState(groupName = '1'): WorkflowPresetState {
  return { groups: [{ id: 'group-1', name: groupName, presets: [] }], activeGroupId: 'group-1' };
}

export function normalizeWorkflowState(raw: unknown, groupName = '1'): WorkflowPresetState {
  if (!raw || typeof raw !== 'object') return defaultWorkflowState(groupName);
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const groups: WorkflowGroup[] = [];
  for (const [gi, g] of (Array.isArray(r.groups) ? r.groups : []).entries()) {
    if (groups.length >= WORKFLOW_MAX_GROUPS || !g || typeof g !== 'object') continue;
    const gr = g as Record<string, unknown>;
    let id = typeof gr.id === 'string' && gr.id ? gr.id : `group-${gi + 1}`;
    if (seen.has(id)) id = `${id}-${gi}`;
    seen.add(id);
    const presetIds = new Set<string>();
    const presets: WorkflowPreset[] = [];
    for (const [pi, p] of (Array.isArray(gr.presets) ? gr.presets : []).entries()) {
      if (presets.length >= WORKFLOW_MAX_PRESETS) break;
      const preset = normalizeWorkflowPreset(p, pi);
      if (!preset || presetIds.has(preset.id)) continue;
      presetIds.add(preset.id);
      presets.push(preset);
    }
    groups.push({ id, name: cleanName(gr.name, String(groups.length + 1)), presets });
  }
  if (groups.length === 0) return defaultWorkflowState(groupName);
  const activeGroupId = groups.some((g) => g.id === r.activeGroupId) ? String(r.activeGroupId) : groups[0].id;
  return { groups, activeGroupId };
}

export function activeWorkflowGroup(state: WorkflowPresetState): WorkflowGroup {
  return state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0];
}

export function addWorkflowPreset(state: WorkflowPresetState, preset: WorkflowPreset): WorkflowPresetState {
  return {
    ...state,
    groups: state.groups.map((g) => g.id === state.activeGroupId && g.presets.length < WORKFLOW_MAX_PRESETS
      ? { ...g, presets: [...g.presets, preset] }
      : g),
  };
}

export function updateWorkflowPreset(state: WorkflowPresetState, presetId: string, patch: Partial<Omit<WorkflowPreset, 'id'>>): WorkflowPresetState {
  return {
    ...state,
    groups: state.groups.map((g) => ({
      ...g,
      presets: g.presets.map((p) => p.id === presetId ? (normalizeWorkflowPreset({ ...p, ...patch }) ?? p) : p),
    })),
  };
}

export function removeWorkflowPreset(state: WorkflowPresetState, presetId: string): WorkflowPresetState {
  return { ...state, groups: state.groups.map((g) => ({ ...g, presets: g.presets.filter((p) => p.id !== presetId) })) };
}

/** Moves a button one place left (-1) or right (+1) inside its group */
export function moveWorkflowPreset(state: WorkflowPresetState, presetId: string, step: -1 | 1): WorkflowPresetState {
  return {
    ...state,
    groups: state.groups.map((g) => {
      const i = g.presets.findIndex((p) => p.id === presetId);
      const j = i + step;
      if (i < 0 || j < 0 || j >= g.presets.length) return g;
      const presets = [...g.presets];
      [presets[i], presets[j]] = [presets[j], presets[i]];
      return { ...g, presets };
    }),
  };
}

export function addWorkflowGroup(state: WorkflowPresetState, name: string, id = newWorkflowId('group')): WorkflowPresetState {
  if (state.groups.length >= WORKFLOW_MAX_GROUPS) return state;
  return { groups: [...state.groups, { id, name: cleanName(name, String(state.groups.length + 1)), presets: [] }], activeGroupId: id };
}

export function renameWorkflowGroup(state: WorkflowPresetState, groupId: string, name: string): WorkflowPresetState {
  return { ...state, groups: state.groups.map((g) => g.id === groupId ? { ...g, name: cleanName(name, g.name) } : g) };
}

/** The last group cannot go: there is always one tab */
export function removeWorkflowGroup(state: WorkflowPresetState, groupId: string): WorkflowPresetState {
  if (state.groups.length <= 1) return state;
  const index = state.groups.findIndex((g) => g.id === groupId);
  if (index < 0) return state;
  const groups = state.groups.filter((g) => g.id !== groupId);
  const activeGroupId = state.activeGroupId === groupId ? groups[Math.max(0, index - 1)].id : state.activeGroupId;
  return { groups, activeGroupId };
}

export function selectWorkflowGroup(state: WorkflowPresetState, groupId: string): WorkflowPresetState {
  return state.groups.some((g) => g.id === groupId) ? { ...state, activeGroupId: groupId } : state;
}

// ---- store ----

let current: WorkflowPresetState | null = null;
const listeners = new Set<() => void>();

export function loadWorkflowState(): WorkflowPresetState {
  try {
    return normalizeWorkflowState(JSON.parse(localStorage.getItem(WORKFLOW_PRESETS_STORAGE_KEY) || 'null'));
  } catch {
    return defaultWorkflowState();
  }
}

export function getWorkflowState(): WorkflowPresetState {
  if (!current) current = loadWorkflowState();
  return current;
}

export function setWorkflowState(next: WorkflowPresetState) {
  current = next;
  try {
    localStorage.setItem(WORKFLOW_PRESETS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // kept for this session
  }
  listeners.forEach((fn) => fn());
}

export function subscribeWorkflowState(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// ---- canvas host ----

export type WorkflowCapture = Omit<WorkflowPreset, 'id' | 'name'> & { name: string };

export interface WorkflowHost {
  /** The current tool, brush and colour, ready to save as a button */
  capture: () => WorkflowCapture;
  apply: (preset: WorkflowPreset) => void;
}

let host: WorkflowHost | null = null;
const hostListeners = new Set<() => void>();

export function registerWorkflowHost(next: WorkflowHost | null) {
  host = next;
  hostListeners.forEach((fn) => fn());
  return () => {
    if (host === next) {
      host = null;
      hostListeners.forEach((fn) => fn());
    }
  };
}
export const getWorkflowHost = () => host;
export function subscribeWorkflowHost(fn: () => void) {
  hostListeners.add(fn);
  return () => { hostListeners.delete(fn); };
}

/** Saves what the canvas has now as a new button in the open group */
export function captureWorkflowPreset(): WorkflowPreset | null {
  if (!host) return null;
  const state = getWorkflowState();
  if (activeWorkflowGroup(state).presets.length >= WORKFLOW_MAX_PRESETS) return null;
  const snap = host.capture();
  const preset = normalizeWorkflowPreset({ ...snap, id: newWorkflowId('wf') });
  if (!preset) return null;
  setWorkflowState(addWorkflowPreset(state, preset));
  return preset;
}

export function applyWorkflowPreset(preset: WorkflowPreset) {
  host?.apply(preset);
}
