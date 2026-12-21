/**
 * Brush Experience Preferences & Ephemeral Erase-Mode Store (M5)
 *
 * Manages:
 * - Brush cursor style ('outline' | 'circle' | 'crosshair' | 'dot')
 * - Real-time tilt / barrel-roll cursor rotation toggle
 * - Large-brush performance protection toggle
 * - Global transparent brush-as-eraser mode (preserves current brush tip & texture)
 * - Favorite / pinned brush preset IDs
 */

export type BrushCursorStyle = 'outline' | 'circle' | 'crosshair' | 'dot';

export const VALID_BRUSH_CURSOR_STYLES: readonly BrushCursorStyle[] = [
  'outline',
  'circle',
  'crosshair',
  'dot',
] as const;

export interface BrushExperienceState {
  cursorStyle: BrushCursorStyle;
  cursorShowTilt: boolean;
  largeBrushGuard: boolean;
  /** Ephemeral per-session toggle: paint with the current brush shape/texture as an eraser */
  brushEraseMode: boolean;
  favoriteBrushIds: string[];
}

const STORAGE_KEY = 'lumina_brush_experience_v1';

interface PersistedPrefs {
  cursorStyle?: BrushCursorStyle;
  cursorShowTilt?: boolean;
  largeBrushGuard?: boolean;
  favoriteBrushIds?: string[];
}

function readPersisted(): PersistedPrefs {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersisted(state: BrushExperienceState) {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: PersistedPrefs = {
      cursorStyle: state.cursorStyle,
      cursorShowTilt: state.cursorShowTilt,
      largeBrushGuard: state.largeBrushGuard,
      favoriteBrushIds: state.favoriteBrushIds,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or privacy storage failures
  }
}

function normalizeCursorStyle(raw: unknown): BrushCursorStyle {
  return typeof raw === 'string' && (VALID_BRUSH_CURSOR_STYLES as readonly string[]).includes(raw)
    ? (raw as BrushCursorStyle)
    : 'outline';
}

function buildInitialState(): BrushExperienceState {
  const saved = readPersisted();
  return {
    cursorStyle: normalizeCursorStyle(saved.cursorStyle),
    cursorShowTilt: saved.cursorShowTilt !== false,
    largeBrushGuard: saved.largeBrushGuard !== false,
    brushEraseMode: false,
    favoriteBrushIds: Array.isArray(saved.favoriteBrushIds)
      ? saved.favoriteBrushIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [],
  };
}

let state: BrushExperienceState = buildInitialState();
const listeners = new Set<() => void>();

function emit(persist: boolean) {
  if (persist) writePersisted(state);
  for (const listener of listeners) listener();
}

export function getBrushExperienceState(): BrushExperienceState {
  return state;
}

export function subscribeBrushExperience(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setBrushCursorStyle(cursorStyle: BrushCursorStyle): BrushExperienceState {
  const next = normalizeCursorStyle(cursorStyle);
  if (state.cursorStyle === next) return state;
  state = { ...state, cursorStyle: next };
  emit(true);
  return state;
}

export function setBrushCursorShowTilt(cursorShowTilt: boolean): BrushExperienceState {
  const next = Boolean(cursorShowTilt);
  if (state.cursorShowTilt === next) return state;
  state = { ...state, cursorShowTilt: next };
  emit(true);
  return state;
}

export function setLargeBrushGuard(largeBrushGuard: boolean): BrushExperienceState {
  const next = Boolean(largeBrushGuard);
  if (state.largeBrushGuard === next) return state;
  state = { ...state, largeBrushGuard: next };
  emit(true);
  return state;
}

export function setBrushEraseMode(brushEraseMode: boolean): BrushExperienceState {
  const next = Boolean(brushEraseMode);
  if (state.brushEraseMode === next) return state;
  state = { ...state, brushEraseMode: next };
  emit(false);
  return state;
}

export function toggleBrushEraseMode(): BrushExperienceState {
  return setBrushEraseMode(!state.brushEraseMode);
}

export function toggleFavoriteBrushId(brushId: string): BrushExperienceState {
  if (!brushId) return state;
  const exists = state.favoriteBrushIds.includes(brushId);
  const favoriteBrushIds = exists
    ? state.favoriteBrushIds.filter((id) => id !== brushId)
    : [brushId, ...state.favoriteBrushIds];
  state = { ...state, favoriteBrushIds };
  emit(true);
  return state;
}

export function resetBrushExperienceState(): BrushExperienceState {
  state = {
    cursorStyle: 'outline',
    cursorShowTilt: true,
    largeBrushGuard: true,
    brushEraseMode: false,
    favoriteBrushIds: [],
  };
  emit(true);
  return state;
}
