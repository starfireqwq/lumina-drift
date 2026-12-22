/**
 * Gallery Project Stacks & Custom Canvas Size Presets Store (M7.3)
 *
 * Persists:
 * - Project stacks (named groups of canvas IDs supporting drag-to-merge & expand/collapse)
 * - Gallery sort preference ('recent' | 'name' | 'size')
 * - User-created custom canvas size presets (width, height, dpi, name)
 */

import { RESIZE_MAX, RESIZE_MIN } from '../utils/canvasResize';

export type GallerySortMode = 'recent' | 'name' | 'size';

export interface ProjectStack {
  id: string;
  name: string;
  canvasIds: string[];
  createdAt: number;
}

export interface CustomCanvasPreset {
  id: string;
  name: string;
  width: number;
  height: number;
  dpi: number;
}

export interface GalleryStacksState {
  stacks: ProjectStack[];
  sortMode: GallerySortMode;
  customPresets: CustomCanvasPreset[];
}

const STORAGE_KEY = 'lumina_gallery_stacks_v1';

function readInitial(): GalleryStacksState {
  try {
    if (typeof localStorage === 'undefined') {
      return { stacks: [], sortMode: 'recent', customPresets: [] };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { stacks: [], sortMode: 'recent', customPresets: [] };
    const parsed = JSON.parse(raw) as Partial<GalleryStacksState>;
    const sortMode: GallerySortMode =
      parsed.sortMode === 'name' || parsed.sortMode === 'size' ? parsed.sortMode : 'recent';
    const stacks = Array.isArray(parsed.stacks)
      ? parsed.stacks.filter(
          (s): s is ProjectStack =>
            Boolean(s && typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.canvasIds)),
        )
      : [];
    const customPresets = Array.isArray(parsed.customPresets)
      ? parsed.customPresets.filter(
          (p): p is CustomCanvasPreset =>
            Boolean(p && typeof p.id === 'string' && typeof p.name === 'string' && Number(p.width) > 0 && Number(p.height) > 0),
        )
      : [];
    return { stacks, sortMode, customPresets };
  } catch {
    return { stacks: [], sortMode: 'recent', customPresets: [] };
  }
}

let state: GalleryStacksState = readInitial();
const listeners = new Set<() => void>();

function emit() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota issues
  }
  for (const l of listeners) l();
}

export const getGalleryStacksState = (): GalleryStacksState => state;

export function subscribeGalleryStacks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setGallerySortMode(sortMode: GallerySortMode): GalleryStacksState {
  if (state.sortMode === sortMode) return state;
  state = { ...state, sortMode };
  emit();
  return state;
}

export function createProjectStack(name: string, canvasIds: string[]): ProjectStack {
  const uniqueIds = Array.from(new Set(canvasIds.filter(Boolean)));
  const cleanedStacks = state.stacks
    .map((s) => ({ ...s, canvasIds: s.canvasIds.filter((id) => !uniqueIds.includes(id)) }))
    .filter((s) => s.canvasIds.length > 0);
  const stack: ProjectStack = {
    id: `stack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || 'Stack',
    canvasIds: uniqueIds,
    createdAt: Date.now(),
  };
  state = { ...state, stacks: [stack, ...cleanedStacks] };
  emit();
  return stack;
}

export function addCanvasToStack(stackId: string, canvasId: string): GalleryStacksState {
  if (!canvasId) return state;
  const stacks = state.stacks
    .map((s) => {
      if (s.id === stackId) {
        return s.canvasIds.includes(canvasId) ? s : { ...s, canvasIds: [...s.canvasIds, canvasId] };
      }
      return { ...s, canvasIds: s.canvasIds.filter((id) => id !== canvasId) };
    })
    .filter((s) => s.canvasIds.length > 0);
  state = { ...state, stacks };
  emit();
  return state;
}

export function removeCanvasFromStack(canvasId: string): GalleryStacksState {
  const stacks = state.stacks
    .map((s) => ({ ...s, canvasIds: s.canvasIds.filter((id) => id !== canvasId) }))
    .filter((s) => s.canvasIds.length > 0);
  state = { ...state, stacks };
  emit();
  return state;
}

export function renameProjectStack(stackId: string, name: string): GalleryStacksState {
  const trimmed = name.trim();
  if (!trimmed) return state;
  state = {
    ...state,
    stacks: state.stacks.map((s) => (s.id === stackId ? { ...s, name: trimmed } : s)),
  };
  emit();
  return state;
}

export function deleteProjectStack(stackId: string): GalleryStacksState {
  state = {
    ...state,
    stacks: state.stacks.filter((s) => s.id !== stackId),
  };
  emit();
  return state;
}

export function addCustomCanvasPreset(preset: Omit<CustomCanvasPreset, 'id'>): CustomCanvasPreset {
  const item: CustomCanvasPreset = {
    id: `cpreset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: preset.name.trim() || `${preset.width}×${preset.height}`,
    width: Math.max(RESIZE_MIN, Math.min(RESIZE_MAX, Math.round(preset.width))),
    height: Math.max(RESIZE_MIN, Math.min(RESIZE_MAX, Math.round(preset.height))),
    dpi: Math.max(72, Math.min(600, Math.round(preset.dpi || 300))),
  };
  state = { ...state, customPresets: [item, ...state.customPresets].slice(0, 24) };
  emit();
  return item;
}

export function removeCustomCanvasPreset(id: string): GalleryStacksState {
  state = { ...state, customPresets: state.customPresets.filter((p) => p.id !== id) };
  emit();
  return state;
}

export function resetGalleryStacksState(): GalleryStacksState {
  state = { stacks: [], sortMode: 'recent', customPresets: [] };
  emit();
  return state;
}
