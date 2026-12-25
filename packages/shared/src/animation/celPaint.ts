/**
 * 跨格自動上色: what is remembered about the flat colours of a cel. The colours themselves are ordinary
 * pixels on a layer under the line art; `areas` says which area got which palette entry and how sure that is.
 */
export interface PaintSwatch {
  id: number;
  /** #rrggbb */
  color: string;
  name?: string;
  /** Goes on a layer of its own over the base colour; absent = a base colour */
  use?: ShadeUse;
}
/** Shadows are multiplied and highlights screened, each on its own layer clipped to the base colours */
export type ShadeUse = 'shadow' | 'light';
export const SHADE_USES: readonly ShadeUse[] = ['shadow', 'light'];

/** What a layer of a coloured cel is, besides the base colours (`celPaint`): the drawing itself, or something made from it */
export const CEL_PARTS = ['source', 'ink', 'lines', 'shadow', 'light'] as const;
export type CelPart = (typeof CEL_PARTS)[number];

/** hide: the colours meet where the line was. near: the darker colour beside it. own: as drawn. fixed: one colour */
export const LINE_MODES = ['hide', 'near', 'own', 'fixed'] as const;
export type ColourLineMode = (typeof LINE_MODES)[number];
/** How the layers made for every cel look; on the animation folder */
export interface CelLook {
  /** Colour lines and marker patches are taken out of the line art, onto a layer of their own */
  split?: boolean;
  mode?: ColourLineMode;
  color?: string;
  blend?: Partial<Record<'shadow' | 'light' | 'lines', { mode: string; opacity: number }>>;
}
export const CEL_BLEND_DEFAULT = { shadow: 'multiply', light: 'screen', lines: 'normal' } as const;
export type CelBlendPart = keyof typeof CEL_BLEND_DEFAULT;

export function normalizeCelLook(raw: unknown): Required<Pick<CelLook, 'split' | 'mode' | 'color'>> & { blend: Record<CelBlendPart, { mode: string; opacity: number }> } {
  const look = (raw && typeof raw === 'object' ? raw : {}) as CelLook;
  const blendOf = (part: CelBlendPart) => {
    const { mode, opacity } = look.blend?.[part] ?? {};
    return {
      mode: typeof mode === 'string' && /^[a-z_-]{1,32}$/.test(mode) ? mode : CEL_BLEND_DEFAULT[part],
      opacity: typeof opacity === 'number' && opacity >= 0 && opacity <= 1 ? opacity : 1,
    };
  };
  return {
    split: look.split === true,
    mode: LINE_MODES.includes(look.mode as ColourLineMode) ? look.mode! : 'hide',
    color: /^#[0-9a-f]{6}$/i.test(look.color ?? '') ? look.color!.toLowerCase() : '#000000',
    blend: { shadow: blendOf('shadow'), light: blendOf('light'), lines: blendOf('lines') },
  };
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
  /** A shadow or highlight entry on top of it */
  shade?: number;
  state: PaintAreaState;
}

/** On the colour layer of a cel */
export interface CelPaintMeta {
  /** x, y, palette id (−1 = not known), state — four numbers per area */
  areas: number[];
  /** The shadow or highlight of each area, in the same order; absent when there are none */
  shades?: number[];
}

export const MAX_SWATCHES = 64;
/** Kept well under the size a layer's data may have in a room */
export const MAX_PAINT_AREAS = 900;

export const packPaintAreas = (areas: readonly PaintArea[]): number[] => areas.slice(0, MAX_PAINT_AREAS)
  .flatMap(({ x, y, color, state }) => [Math.round(x), Math.round(y), color ?? -1, AREA_STATES.indexOf(state)]);

/** What `unpackPaintAreas` reads back */
export function paintMeta(areas: readonly PaintArea[]): CelPaintMeta {
  const kept = areas.slice(0, MAX_PAINT_AREAS);
  return { areas: packPaintAreas(kept), ...(kept.some((a) => a.shade) ? { shades: kept.map((a) => a.shade ?? 0) } : {}) };
}

export function unpackPaintAreas(meta: unknown): PaintArea[] {
  const { areas: raw, shades } = (meta ?? {}) as Partial<CelPaintMeta>;
  if (!Array.isArray(raw)) return [];
  const out: PaintArea[] = [];
  for (let i = 0; i + 3 < raw.length && out.length < MAX_PAINT_AREAS; i += 4) {
    const [x, y, color, state] = [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]].map(Number);
    if (![x, y, color, state].every(Number.isFinite) || !AREA_STATES[state]) continue;
    const shade = Array.isArray(shades) ? Math.round(Number(shades[i / 4])) : 0;
    out.push({ x, y, color: color < 0 ? null : Math.round(color), ...(shade > 0 ? { shade } : {}), state: AREA_STATES[state] });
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
    return [{ id, color, ...(name ? { name } : {}), ...(SHADE_USES.includes(entry.use) ? { use: entry.use as ShadeUse } : {}) }];
  }).slice(0, MAX_SWATCHES);
}

export const nextSwatchId = (palette: readonly PaintSwatch[]) => palette.reduce((max, { id }) => Math.max(max, id), 0) + 1;
export const swatchRgb = (color: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
export const rgbSwatch = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
