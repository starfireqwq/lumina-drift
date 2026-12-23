/**
 * 跨格自動上色: what is remembered about the flat colours of a cel. The colours themselves are ordinary
 * pixels on a layer under the line art; `areas` says which area got which palette entry and how sure that is.
 */
export interface PaintSwatch {
  id: number;
  /** #rrggbb */
  color: string;
  name?: string;
}

/** auto = matched by itself, sure = given by the painter, ask = waits for the painter, small = a piece too small to ask about */
export const AREA_STATES = ['auto', 'sure', 'ask', 'small'] as const;
export type PaintAreaState = (typeof AREA_STATES)[number];

export interface PaintArea {
  /** A pixel inside the area */
  x: number;
  y: number;
  /** A palette entry; 0 = left empty on purpose, null = not known */
  color: number | null;
  state: PaintAreaState;
}

/** On the colour layer of a cel */
export interface CelPaintMeta {
  /** x, y, palette id (−1 = not known), state — four numbers per area */
  areas: number[];
}

export const MAX_SWATCHES = 64;
/** Kept well under the size a layer's data may have in a room */
export const MAX_PAINT_AREAS = 900;

export const packPaintAreas = (areas: readonly PaintArea[]): number[] => areas.slice(0, MAX_PAINT_AREAS)
  .flatMap(({ x, y, color, state }) => [Math.round(x), Math.round(y), color ?? -1, AREA_STATES.indexOf(state)]);

export function unpackPaintAreas(meta: unknown): PaintArea[] {
  const raw = (meta as Partial<CelPaintMeta> | null | undefined)?.areas;
  if (!Array.isArray(raw)) return [];
  const out: PaintArea[] = [];
  for (let i = 0; i + 3 < raw.length && out.length < MAX_PAINT_AREAS; i += 4) {
    const [x, y, color, state] = [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]].map(Number);
    if (![x, y, color, state].every(Number.isFinite) || !AREA_STATES[state]) continue;
    out.push({ x, y, color: color < 0 ? null : Math.round(color), state: AREA_STATES[state] });
  }
  return out;
}

export function normalizePaintPalette(raw: unknown): PaintSwatch[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  return raw.flatMap((entry): PaintSwatch[] => {
    const id = Math.round(Number(entry?.id));
    const color = String(entry?.color ?? '').toLowerCase();
    if (!(id > 0) || seen.has(id) || !/^#[0-9a-f]{6}$/.test(color)) return [];
    seen.add(id);
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 40) : '';
    return [{ id, color, ...(name ? { name } : {}) }];
  }).slice(0, MAX_SWATCHES);
}

export const nextSwatchId = (palette: readonly PaintSwatch[]) => palette.reduce((max, { id }) => Math.max(max, id), 0) + 1;
export const swatchRgb = (color: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
export const rgbSwatch = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
