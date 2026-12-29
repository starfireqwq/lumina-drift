import { Affine2D, IDENTITY_AFFINE } from '@atelier/shared';

/**
 * Light table (透光桌): cels and local external reference images a painter picks to see faded under
 * the cel they draw, instead of (or together with) onion skin's automatic neighbours.
 * Phase E2 adds per-reference transform (position, scale, rotation, flipX/Y), per-reference opacity
 * and tint/shade coloring, local IndexedDB external image refs, and a pinned edit target lock.
 * Everything stays local per browser per canvas (never uploaded to the server).
 */
export type LightTableTintMode = 'original' | 'tint' | 'shade';

export interface LightTableItemTransform {
  /** Horizontal offset in canvas pixels */
  x: number;
  /** Vertical offset in canvas pixels */
  y: number;
  /** Uniform scale factor (0.1–5) */
  scale: number;
  /** Rotation in degrees (-180..180) */
  rotation: number;
  pivotX?: number | null;
  pivotY?: number | null;
  flipX: boolean;
  flipY: boolean;
  /** Individual opacity multiplier (0.05–1) */
  opacity: number;
  /** Optional tint hex color (e.g. '#38bdf8') when tintMode !== 'original' */
  tint: string | null;
  tintMode: LightTableTintMode;
  visible: boolean;
}

export interface LightTableExternalRef {
  id: string;
  name: string;
  width: number;
  height: number;
  scopeKind: 'cel' | 'track';
  scopeId: string;
}

export interface LightTableState {
  enabled: boolean;
  /** Global opacity multiplier for light table references, 0.05–1 */
  opacity: number;
  /** Cel id → cels shown under that cel */
  cels: Record<string, string[]>;
  /** Animation folder id → cels shown under every cel of that track */
  tracks: Record<string, string[]>;
  /** Omitted in older saves. Only false bypasses geometry. */
  transformsEnabled?: boolean;
  /** Per-reference (celId or externalRef.id) local display transform & styling */
  transforms: Record<string, LightTableItemTransform>;
  /** External image references whose binaries live in local IndexedDB */
  externalRefs: LightTableExternalRef[];
  /** Pinned edit target cel id: keeps this cel's light table active even when scrubbing/inspecting */
  pinnedTargetId: string | null;
  /** Out-of-Pegs (離位描繪): onion-skin drawings moved off their pegs; absent = none */
  pegs?: OnionPegsState;
}

/**
 * One onion-skin drawing moved off its pegs (TVPaint style): shifted, rotated and scaled about its
 * own pivot while it shows as onion skin, so an in-between can be traced against it. Never in the
 * file, playback or export; its own frame always shows it in place.
 */
export interface OnionPegOffset {
  /** Offset in canvas pixels */
  x: number;
  y: number;
  /** Degrees (-180..180) about the pivot */
  rotation: number;
  /** Uniform scale (0.1–5) about the pivot */
  scale: number;
  /** Rotation / scale pivot in canvas pixels; null = the canvas centre */
  pivotX: number | null;
  pivotY: number | null;
}

export interface OnionPegsState {
  /** Toggle Pegs: off shows every drawing on its pegs again, keeping the offsets */
  enabled: boolean;
  /** Cel id → its offset */
  offsets: Record<string, OnionPegOffset>;
}

/** The timeline owns peg edit mode, while the canvas overlay owns the drag. */
export const FINISH_PEG_EDIT = 'atelier:finish-peg-edit';
export const MAX_PEG_OFFSETS = 64;

export type LightTableScope = { kind: 'cel' | 'track'; id: string };

export const MAX_LIGHT_CELS = 12;
export const MAX_EXTERNAL_REFS = 12;

export const LIGHT_TABLE_TINT_SWATCHES = [
  '#38bdf8',
  '#34d399',
  '#f59e0b',
  '#f472b6',
  '#a78bfa',
] as const;

export const defaultLightTableTransform = (): LightTableItemTransform => ({
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  pivotX: null,
  pivotY: null,
  flipX: false,
  flipY: false,
  opacity: 1,
  tint: '#38bdf8',
  tintMode: 'original',
  visible: true,
});

export const emptyLightTable = (): LightTableState => ({
  enabled: true,
  opacity: 0.5,
  cels: {},
  tracks: {},
  transforms: {},
  externalRefs: [],
  pinnedTargetId: null,
});

const storageKey = (canvasId: string) => `atelier_light_table:${canvasId}`;

const idList = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80))].slice(0, MAX_LIGHT_CELS)
    : [];

const idMap = (v: unknown): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, list] of Object.entries(v as Record<string, unknown>).slice(0, 2000)) {
    const ids = idList(list);
    if (k && ids.length) out[k] = ids;
  }
  return out;
};

const clampNum = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

const cleanPivot = (p: unknown) => (p === null || p === undefined || !Number.isFinite(Number(p)) ? null : clampNum(p, 0, -16384, 32768));

export function cleanLightTableTransform(v: unknown): LightTableItemTransform {
  const base = defaultLightTableTransform();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return base;
  const o = v as Record<string, unknown>;
  const mode = o.tintMode === 'tint' || o.tintMode === 'shade' || o.tintMode === 'original' ? o.tintMode : base.tintMode;
  const tint = typeof o.tint === 'string' && /^#[0-9a-f]{6}$/i.test(o.tint) ? o.tint : base.tint;
  return {
    x: clampNum(o.x, base.x, -16384, 16384),
    y: clampNum(o.y, base.y, -16384, 16384),
    scale: clampNum(o.scale, base.scale, 0.1, 5),
    rotation: clampNum(o.rotation, base.rotation, -180, 180),
    pivotX: cleanPivot(o.pivotX),
    pivotY: cleanPivot(o.pivotY),
    flipX: Boolean(o.flipX),
    flipY: Boolean(o.flipY),
    opacity: clampNum(o.opacity, base.opacity, 0.05, 1),
    tint,
    tintMode: mode,
    visible: o.visible === undefined ? true : Boolean(o.visible),
  };
}

const cleanTransforms = (v: unknown): Record<string, LightTableItemTransform> => {
  const out: Record<string, LightTableItemTransform> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>).slice(0, 500)) {
    if (k && k.length <= 120) out[k] = cleanLightTableTransform(raw);
  }
  return out;
};

const cleanExternalRefs = (v: unknown): LightTableExternalRef[] => {
  if (!Array.isArray(v)) return [];
  const out: LightTableExternalRef[] = [];
  const seen = new Set<string>();
  for (const raw of v) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const o = raw as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id.trim().slice(0, 100) : '';
    const scopeId = typeof o.scopeId === 'string' ? o.scopeId.trim().slice(0, 100) : '';
    if (!id || !scopeId || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 120) : 'Reference',
      width: clampNum(o.width, 512, 1, 16384),
      height: clampNum(o.height, 512, 1, 16384),
      scopeKind: o.scopeKind === 'cel' ? 'cel' : 'track',
      scopeId,
    });
    if (out.length >= MAX_EXTERNAL_REFS) break;
  }
  return out;
};

export function cleanLightTable(v: unknown): LightTableState {
  const base = emptyLightTable();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return base;
  const o = v as Record<string, unknown>;
  const opacity = Number(o.opacity);
  const pinnedTargetId =
    typeof o.pinnedTargetId === 'string' && o.pinnedTargetId.trim().length > 0 && o.pinnedTargetId.length <= 100
      ? o.pinnedTargetId
      : null;
  const pegs = cleanPegs(o.pegs);
  return {
    enabled: o.enabled === undefined ? base.enabled : Boolean(o.enabled),
    opacity: Number.isFinite(opacity) ? Math.max(0.05, Math.min(1, opacity)) : base.opacity,
    cels: idMap(o.cels),
    tracks: idMap(o.tracks),
    ...(o.transformsEnabled === false ? { transformsEnabled: false } : {}),
    transforms: cleanTransforms(o.transforms),
    externalRefs: cleanExternalRefs(o.externalRefs),
    pinnedTargetId,
    ...(pegs ? { pegs } : {}),
  };
}

export function loadLightTable(canvasId: string | null | undefined): LightTableState {
  if (!canvasId) return emptyLightTable();
  try {
    return cleanLightTable(JSON.parse(localStorage.getItem(storageKey(canvasId)) || 'null'));
  } catch {
    return emptyLightTable();
  }
}

export function saveLightTable(canvasId: string | null | undefined, state: LightTableState) {
  if (!canvasId) return;
  try {
    localStorage.setItem(storageKey(canvasId), JSON.stringify(state));
  } catch {
    // storage blocked: kept for this session
  }
}

const listOf = (state: LightTableState, scope: LightTableScope) => (scope.kind === 'cel' ? state.cels : state.tracks)[scope.id] ?? [];

/** Returns the effective edit cel id respecting the pinned edit target lock. */
export function resolveLightTableTargetCel(state: LightTableState, currentCelId: string | null): string | null {
  return state.pinnedTargetId || currentCelId;
}

/** The cels on the light table while `celId` (of track `folderId`) is drawn; empty when switched off */
export function lightIdsFor(state: LightTableState, folderId: string | null, celId: string | null): Set<string> {
  const ids = new Set<string>();
  if (!state.enabled) return ids;
  const targetCelId = resolveLightTableTargetCel(state, celId);
  if (folderId) {
    for (const id of state.tracks[folderId] ?? []) {
      if (getLightTableTransform(state, id).visible) ids.add(id);
    }
  }
  if (targetCelId) {
    for (const id of state.cels[targetCelId] ?? []) {
      if (getLightTableTransform(state, id).visible) ids.add(id);
    }
  }
  if (celId) ids.delete(celId); // the cel currently on screen is drawn at full opacity anyway
  return ids;
}

/** All registered cel ids for this track/target regardless of individual visibility switch (for UI listing). */
export function registeredLightCelIdsFor(state: LightTableState, folderId: string | null, celId: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const targetCelId = resolveLightTableTargetCel(state, celId);
  if (folderId) {
    for (const id of state.tracks[folderId] ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  if (targetCelId) {
    for (const id of state.cels[targetCelId] ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/** Active external references for the given folder and cel (respecting pinned target lock). */
export function externalRefsFor(
  state: LightTableState,
  folderId: string | null,
  celId: string | null,
  opts?: { visibleOnly?: boolean }
): LightTableExternalRef[] {
  const targetCelId = resolveLightTableTargetCel(state, celId);
  return state.externalRefs.filter((ref) => {
    const match =
      (ref.scopeKind === 'track' && folderId && ref.scopeId === folderId) ||
      (ref.scopeKind === 'cel' && targetCelId && ref.scopeId === targetCelId);
    if (!match) return false;
    if (opts?.visibleOnly && (!state.enabled || !getLightTableTransform(state, ref.id).visible)) return false;
    return true;
  });
}

export function getLightTableTransform(state: LightTableState, refId: string): LightTableItemTransform {
  return state.transforms[refId] ?? defaultLightTableTransform();
}

export function updateLightTableTransform(
  state: LightTableState,
  refId: string,
  patch: Partial<LightTableItemTransform>
): LightTableState {
  const current = getLightTableTransform(state, refId);
  const next = cleanLightTableTransform({ ...current, ...patch });
  return {
    ...state,
    transforms: { ...state.transforms, [refId]: next },
  };
}

export function resetLightTableTransform(state: LightTableState, refId: string): LightTableState {
  if (!state.transforms[refId]) return state;
  const nextTransforms = { ...state.transforms };
  delete nextTransforms[refId];
  return { ...state, transforms: nextTransforms };
}

export function addExternalLightRef(state: LightTableState, ref: LightTableExternalRef): LightTableState {
  const filtered = state.externalRefs.filter((r) => r.id !== ref.id);
  return {
    ...state,
    externalRefs: [...filtered, ref].slice(-MAX_EXTERNAL_REFS),
  };
}

export function removeExternalLightRef(state: LightTableState, refId: string): LightTableState {
  const nextRefs = state.externalRefs.filter((r) => r.id !== refId);
  const nextTransforms = { ...state.transforms };
  delete nextTransforms[refId];
  return {
    ...state,
    externalRefs: nextRefs,
    transforms: nextTransforms,
  };
}

export function setPinnedLightTarget(state: LightTableState, celId: string | null): LightTableState {
  return {
    ...state,
    pinnedTargetId: celId || null,
  };
}

export const lightTableTransformsEnabled = (state: LightTableState): boolean => state.transformsEnabled !== false;

export function setLightTableTransformsEnabled(state: LightTableState, enabled: boolean): LightTableState {
  return { ...state, transformsEnabled: enabled };
}

export function isIdentityLightTransform(t: LightTableItemTransform): boolean {
  return t.x === 0 && t.y === 0 && t.rotation === 0 && t.scale === 1 && !t.flipX && !t.flipY;
}

export function lightTableModifiedTransformCount(state: LightTableState): number {
  return Object.values(state.transforms).filter((t) => !isIdentityLightTransform(t)).length;
}

export function resetAllLightTableTransforms(state: LightTableState): LightTableState {
  const transforms: LightTableState['transforms'] = {};
  for (const [id, tr] of Object.entries(state.transforms)) {
    transforms[id] = { ...tr, x: 0, y: 0, scale: 1, rotation: 0, flipX: false, flipY: false, pivotX: null, pivotY: null };
  }
  return { ...state, transforms, transformsEnabled: true };
}

export function lightTablePivot(t: LightTableItemTransform, cw: number, ch: number) {
  return { x: t.pivotX ?? cw / 2, y: t.pivotY ?? ch / 2 };
}

export function moveLightTablePivot(
  t: LightTableItemTransform, newPx: number, newPy: number, cw: number, ch: number
): LightTableItemTransform {
  const old = lightTablePivot(t, cw, ch);
  const { a, b, c, d } = lightTableTransformToAffine(t, cw, ch);
  const dx = old.x - newPx;
  const dy = old.y - newPy;
  // Preserve the translation column by adding (I - A)(old - new), including both flips.
  return { ...t, pivotX: newPx, pivotY: newPy, x: t.x + dx - (a * dx + c * dy), y: t.y + dy - (b * dx + d * dy) };
}

export function lightTableTransformToAffine(
  t: LightTableItemTransform,
  canvasWidth: number,
  canvasHeight: number,
  enabled = true
): Affine2D {
  if (!enabled) return IDENTITY_AFFINE;
  const sx = t.scale * (t.flipX ? -1 : 1);
  const sy = t.scale * (t.flipY ? -1 : 1);
  const rad = (t.rotation * Math.PI) / 180;
  if (
    Math.abs(t.x) < 1e-6 &&
    Math.abs(t.y) < 1e-6 &&
    Math.abs(sx - 1) < 1e-6 &&
    Math.abs(sy - 1) < 1e-6 &&
    Math.abs(rad) < 1e-6
  ) {
    return IDENTITY_AFFINE;
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const { x: px, y: py } = lightTablePivot(t, canvasWidth, canvasHeight);
  const tx = px + t.x - (a * px + c * py);
  const ty = py + t.y - (b * px + d * py);
  return { a, b, c, d, tx, ty, isIdentity: false };
}

/** Puts a cel on (or takes it off) the light table of one cel or of a whole track */
export function toggleLightCel(state: LightTableState, scope: LightTableScope, celId: string): LightTableState {
  const list = listOf(state, scope);
  const next = list.includes(celId) ? list.filter((id) => id !== celId) : [...list, celId].slice(-MAX_LIGHT_CELS);
  const key = scope.kind === 'cel' ? 'cels' : 'tracks';
  const map = { ...state[key] };
  if (next.length) map[scope.id] = next;
  else delete map[scope.id];
  return { ...state, [key]: map };
}

/** Takes every cel (and external ref in that scope) off one light table */
export function clearLightTable(state: LightTableState, scope: LightTableScope): LightTableState {
  const key = scope.kind === 'cel' ? 'cels' : 'tracks';
  const map = { ...state[key] };
  delete map[scope.id];
  const externalRefs = state.externalRefs.filter((r) => !(r.scopeKind === scope.kind && r.scopeId === scope.id));
  return { ...state, [key]: map, externalRefs };
}

export const lightTableHas = (state: LightTableState, scope: LightTableScope, celId: string) => listOf(state, scope).includes(celId);

// ── Out-of-Pegs (離位描繪) ───────────────────────────────────────────────────────────────────────

export const defaultPegOffset = (): OnionPegOffset => ({ x: 0, y: 0, rotation: 0, scale: 1, pivotX: null, pivotY: null });

export const pegsOf = (state: LightTableState): OnionPegsState => state.pegs ?? { enabled: true, offsets: {} };

const isIdentityPeg = (o: OnionPegOffset) =>
  Math.abs(o.x) < 1e-6 && Math.abs(o.y) < 1e-6 && Math.abs(o.rotation) < 1e-6 && Math.abs(o.scale - 1) < 1e-6;

export function cleanPegOffset(v: unknown): OnionPegOffset {
  const base = defaultPegOffset();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return base;
  const o = v as Record<string, unknown>;
  let rotation = clampNum(o.rotation, 0, -360, 360);
  if (rotation > 180) rotation -= 360;
  if (rotation < -180) rotation += 360;
  return {
    x: clampNum(o.x, 0, -16384, 16384),
    y: clampNum(o.y, 0, -16384, 16384),
    rotation,
    scale: clampNum(o.scale, 1, 0.1, 5),
    pivotX: cleanPivot(o.pivotX),
    pivotY: cleanPivot(o.pivotY),
  };
}

function cleanPegs(v: unknown): OnionPegsState | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const offsets: Record<string, OnionPegOffset> = {};
  if (o.offsets && typeof o.offsets === 'object' && !Array.isArray(o.offsets)) {
    for (const [id, raw] of Object.entries(o.offsets as Record<string, unknown>)) {
      if (!id || id.length > 100) continue;
      const peg = cleanPegOffset(raw);
      if (!isIdentityPeg(peg)) offsets[id] = peg;
      if (Object.keys(offsets).length >= MAX_PEG_OFFSETS) break;
    }
  }
  const enabled = o.enabled === undefined ? true : Boolean(o.enabled);
  return enabled && Object.keys(offsets).length === 0 ? undefined : { enabled, offsets };
}

/** The pivot used for an offset (its own, or the canvas centre) */
export function pegPivot(o: OnionPegOffset, canvasWidth: number, canvasHeight: number): { x: number; y: number } {
  return { x: o.pivotX ?? canvasWidth / 2, y: o.pivotY ?? canvasHeight / 2 };
}

/** p → pivot + offset + R·S·(p − pivot) */
export function pegOffsetToAffine(o: OnionPegOffset, canvasWidth: number, canvasHeight: number): Affine2D {
  if (isIdentityPeg(o)) return IDENTITY_AFFINE;
  const rad = (o.rotation * Math.PI) / 180;
  const a = Math.cos(rad) * o.scale;
  const b = Math.sin(rad) * o.scale;
  const c = -b;
  const d = a;
  const p = pegPivot(o, canvasWidth, canvasHeight);
  return { a, b, c, d, tx: p.x + o.x - (a * p.x + c * p.y), ty: p.y + o.y - (b * p.x + d * p.y), isIdentity: false };
}

export const getPegOffset = (state: LightTableState, celId: string): OnionPegOffset =>
  pegsOf(state).offsets[celId] ?? defaultPegOffset();

/** Moves one drawing off (or back towards) its pegs; an offset back at rest is dropped */
export function setPegOffset(state: LightTableState, celId: string, patch: Partial<OnionPegOffset>): LightTableState {
  const pegs = pegsOf(state);
  const next = cleanPegOffset({ ...getPegOffset(state, celId), ...patch });
  const offsets = { ...pegs.offsets };
  if (isIdentityPeg(next)) delete offsets[celId];
  else offsets[celId] = next;
  const ids = Object.keys(offsets);
  if (ids.length > MAX_PEG_OFFSETS) delete offsets[ids[0]];
  return { ...state, pegs: { ...pegs, offsets } };
}

/**
 * Moves the pivot without moving the drawing: the offset absorbs (I − R·S)(old − new), so the next
 * rotation / scale turns about the new point.
 */
export function movePegPivot(o: OnionPegOffset, pivot: { x: number; y: number }, canvasWidth: number, canvasHeight: number): OnionPegOffset {
  const rad = (o.rotation * Math.PI) / 180;
  const a = Math.cos(rad) * o.scale;
  const b = Math.sin(rad) * o.scale;
  const old = pegPivot(o, canvasWidth, canvasHeight);
  const dx = old.x - pivot.x;
  const dy = old.y - pivot.y;
  // (I − A)(old − new) with A = [a −b; b a]
  return { ...o, x: o.x + dx - (a * dx - b * dy), y: o.y + dy - (b * dx + a * dy), pivotX: pivot.x, pivotY: pivot.y };
}

/** Toggle Pegs: on / off for every offset at once, the values kept */
export function setPegsEnabled(state: LightTableState, enabled: boolean): LightTableState {
  return { ...state, pegs: { ...pegsOf(state), enabled } };
}

/** Every drawing back on its pegs (the offsets are gone) */
export function resetAllPegs(state: LightTableState): LightTableState {
  if (!state.pegs) return state;
  const next = { ...state };
  delete next.pegs;
  return next;
}

export const pegCount = (state: LightTableState) => Object.keys(pegsOf(state).offsets).length;

/** Display transforms of the drawings off their pegs (none while Toggle Pegs is off) */
export function pegTransformsFor(state: LightTableState, canvasWidth: number, canvasHeight: number): Map<string, Affine2D> {
  const pegs = pegsOf(state);
  const out = new Map<string, Affine2D>();
  if (!pegs.enabled) return out;
  for (const [id, o] of Object.entries(pegs.offsets)) {
    const m = pegOffsetToAffine(o, canvasWidth, canvasHeight);
    if (!m.isIdentity) out.set(id, m);
  }
  return out;
}
