/**
 * 作品保護匯出 (v1.6 Phase 4.4): text / PNG signature watermarks and a Noise Shield for flat exports.
 *
 * - The watermark is rasterised once to a straight-RGBA "mark" at its final pixel size, then laid
 *   onto the export with a software compositor (rotation, bilinear sampling, source-over at the
 *   chosen opacity). One corner, or tiled diagonally over the whole picture.
 * - Noise Shield adds a faint, zero-mean, high-frequency perturbation (per-pixel hashed noise plus a
 *   block-signed checker at the finest scale). It makes the file harder to reuse directly for AI
 *   training or style mimicry; it is not a guarantee, and the help says so.
 * Both work on bands of rows (positions come from absolute coordinates), so a huge export never needs
 * one giant pixel buffer and band edges never show.
 */

export type WatermarkKind = 'text' | 'image';
export type WatermarkLayout = 'corner' | 'tile';
export const WATERMARK_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type WatermarkCorner = (typeof WATERMARK_CORNERS)[number];
export const NOISE_SHIELD_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type NoiseShieldLevel = (typeof NOISE_SHIELD_LEVELS)[number];

export interface WatermarkSettings {
  enabled: boolean;
  kind: WatermarkKind;
  text: string;
  /** PNG signature as a data URL (kept only while small enough to store) */
  imageDataUrl: string | null;
  layout: WatermarkLayout;
  corner: WatermarkCorner;
  /** Degrees, −90…90 */
  angle: number;
  /** 0.05…1 */
  opacity: number;
  /** Mark size as a share of the picture's short side (text height / image width ÷ 4), 0.02…0.5 */
  scale: number;
  color: string;
  /** Tiled: gap between marks as a multiple of the mark size, 1…4 */
  spacing: number;
}

export interface ExportProtectionSettings {
  watermark: WatermarkSettings;
  noise: NoiseShieldLevel;
}

export const WATERMARK_TEXT_MAX = 120;
export const WATERMARK_IMAGE_MAX_BYTES = 1_500_000;
export const NOISE_SHIELD_AMPLITUDE: Record<NoiseShieldLevel, number> = { off: 0, low: 2, medium: 4, high: 7 };

export const DEFAULT_WATERMARK: WatermarkSettings = {
  enabled: false,
  kind: 'text',
  text: '© Lumina Drift',
  imageDataUrl: null,
  layout: 'corner',
  corner: 'bottom-right',
  angle: 0,
  opacity: 0.55,
  scale: 0.05,
  color: '#FFFFFF',
  spacing: 2,
};

export const DEFAULT_EXPORT_PROTECTION: ExportProtectionSettings = { watermark: DEFAULT_WATERMARK, noise: 'off' };

const num = (v: unknown, fallback: number, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
const isDataPng = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith('data:image/png;base64,') && v.length <= WATERMARK_IMAGE_MAX_BYTES * 1.4;

export function normalizeWatermark(raw?: Partial<WatermarkSettings> | null): WatermarkSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_WATERMARK };
  const d = DEFAULT_WATERMARK;
  return {
    enabled: raw.enabled === true,
    kind: raw.kind === 'image' ? 'image' : 'text',
    text: typeof raw.text === 'string' ? raw.text.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, WATERMARK_TEXT_MAX) : d.text,
    imageDataUrl: isDataPng(raw.imageDataUrl) ? raw.imageDataUrl : null,
    layout: raw.layout === 'tile' ? 'tile' : 'corner',
    corner: (WATERMARK_CORNERS as readonly string[]).includes(raw.corner as string) ? raw.corner as WatermarkCorner : d.corner,
    angle: Math.round(num(raw.angle, d.angle, -90, 90)),
    opacity: num(raw.opacity, d.opacity, 0.05, 1),
    scale: num(raw.scale, d.scale, 0.02, 0.5),
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toUpperCase() : d.color,
    spacing: num(raw.spacing, d.spacing, 1, 4),
  };
}

export function normalizeExportProtection(raw?: Partial<ExportProtectionSettings> | null): ExportProtectionSettings {
  return {
    watermark: normalizeWatermark(raw?.watermark),
    noise: (NOISE_SHIELD_LEVELS as readonly string[]).includes(raw?.noise as string) ? raw!.noise as NoiseShieldLevel : 'off',
  };
}

/** A watermark that would draw something */
export function isWatermarkActive(w: WatermarkSettings): boolean {
  return w.enabled && (w.kind === 'text' ? w.text.trim().length > 0 : Boolean(w.imageDataUrl));
}

/* ───────────────────────── layout ───────────────────────── */

export interface WatermarkPlacement {
  /** Centre of the mark in picture pixels */
  cx: number;
  cy: number;
}

/**
 * Where marks go. Corner: one mark inset by a margin of 3 % of the short side (the rotated mark's
 * bounding box stays inside the picture). Tile: a brick grid in the rotated frame, wide enough to
 * cover the picture at any angle.
 */
export function computeWatermarkPlacements(
  width: number, height: number, markW: number, markH: number, settings: Pick<WatermarkSettings, 'layout' | 'corner' | 'angle' | 'spacing'>,
): WatermarkPlacement[] {
  const rad = (settings.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const boxW = markW * cos + markH * sin;
  const boxH = markW * sin + markH * cos;
  if (settings.layout === 'corner') {
    const margin = Math.round(Math.min(width, height) * 0.03);
    const left = settings.corner.endsWith('left');
    const top = settings.corner.startsWith('top');
    return [{
      cx: left ? margin + boxW / 2 : width - margin - boxW / 2,
      cy: top ? margin + boxH / 2 : height - margin - boxH / 2,
    }];
  }
  const stepX = markW * settings.spacing;
  const stepY = markH * settings.spacing * 1.6;
  const reach = Math.hypot(width, height) / 2 + Math.max(markW, markH);
  const centreX = width / 2;
  const centreY = height / 2;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const out: WatermarkPlacement[] = [];
  const rows = Math.ceil(reach / stepY);
  const cols = Math.ceil(reach / stepX) + 1;
  for (let j = -rows; j <= rows; j++) {
    const shift = (j & 1) * stepX / 2;
    for (let i = -cols; i <= cols; i++) {
      const u = i * stepX + shift;
      const v = j * stepY;
      const cx = centreX + u * c - v * s;
      const cy = centreY + u * s + v * c;
      if (cx < -boxW / 2 || cx > width + boxW / 2 || cy < -boxH / 2 || cy > height + boxH / 2) continue;
      out.push({ cx, cy });
    }
  }
  return out;
}

/* ───────────────────────── compositing ───────────────────────── */

export interface WatermarkRaster {
  /** Straight RGBA */
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** Bilinear sample of the mark: alpha (0…1) and colour × alpha (0…255), transparent outside */
function sampleMark(src: Uint8ClampedArray | Uint8Array, mw: number, mh: number, fx: number, fy: number, out: Float64Array) {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  out.fill(0);
  for (let k = 0; k < 4; k++) {
    const x = x0 + (k & 1);
    const y = y0 + (k >> 1);
    if (x < 0 || y < 0 || x >= mw || y >= mh) continue;
    const w = ((k & 1) ? tx : 1 - tx) * ((k >> 1) ? ty : 1 - ty);
    if (w <= 0) continue;
    const i = (y * mw + x) * 4;
    const a = src[i + 3] / 255;
    out[3] += a * w;
    out[0] += src[i] * a * w;
    out[1] += src[i + 1] * a * w;
    out[2] += src[i + 2] * a * w;
  }
}

/**
 * Lays the mark onto straight-RGBA pixels (a band of rows starting at `originY` of a picture
 * `fullWidth` wide), rotated by `angle`, at `opacity`, source-over. Returns pixels touched.
 */
export function compositeWatermark(
  data: Uint8ClampedArray, fullWidth: number, bandHeight: number, originY: number,
  mark: WatermarkRaster, placements: readonly WatermarkPlacement[], angle: number, opacity: number,
): number {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const hw = mark.width / 2;
  const hh = mark.height / 2;
  const boxW = Math.abs(mark.width * c) + Math.abs(mark.height * s);
  const boxH = Math.abs(mark.width * s) + Math.abs(mark.height * c);
  const texel = new Float64Array(4);
  let touched = 0;
  for (const { cx, cy } of placements) {
    const x0 = Math.max(0, Math.floor(cx - boxW / 2 - 1));
    const x1 = Math.min(fullWidth - 1, Math.ceil(cx + boxW / 2 + 1));
    const y0 = Math.max(originY, Math.floor(cy - boxH / 2 - 1));
    const y1 = Math.min(originY + bandHeight - 1, Math.ceil(cy + boxH / 2 + 1));
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        // Inverse rotation: picture pixel centre → mark texel centre
        const mx = dx * c + dy * s + hw - 0.5;
        const my = -dx * s + dy * c + hh - 0.5;
        if (mx <= -1 || my <= -1 || mx >= mark.width || my >= mark.height) continue;
        sampleMark(mark.rgba, mark.width, mark.height, mx, my, texel);
        if (texel[3] <= 0) continue;
        const alpha = texel[3] * opacity;
        const p = ((y - originY) * fullWidth + x) * 4;
        const da = data[p + 3] / 255;
        const outA = alpha + da * (1 - alpha);
        if (outA <= 0) continue;
        for (let ch = 0; ch < 3; ch++) {
          const straight = texel[ch] / texel[3];
          data[p + ch] = Math.round((straight * alpha + data[p + ch] * da * (1 - alpha)) / outA);
        }
        data[p + 3] = Math.round(outA * 255);
        touched++;
      }
    }
  }
  return touched;
}

/* ───────────────────────── Noise Shield ───────────────────────── */

/** Stateless integer hash → 0…1 (positions, not a running generator, so bands agree) */
function hash01(x: number, y: number, k: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Adds the Noise Shield to straight-RGBA pixels in place (a band starting at `originY`). Each channel
 * moves by at most the level's amplitude, zero on average; transparent pixels are left alone.
 */
export function applyNoiseShield(
  data: Uint8ClampedArray, width: number, bandHeight: number, level: NoiseShieldLevel, seed: number, originY = 0,
): boolean {
  const amp = NOISE_SHIELD_AMPLITUDE[level] ?? 0;
  if (amp <= 0) return false;
  const s = seed | 0;
  for (let row = 0; row < bandHeight; row++) {
    const y = row + originY;
    let p = row * width * 4;
    for (let x = 0; x < width; x++, p += 4) {
      if (data[p + 3] === 0) continue;
      // Finest-scale checker whose sign flips per 8×8 block, plus independent per-channel noise
      const checker = ((x + y) & 1 ? 1 : -1) * (hash01(x >> 3, y >> 3, 7, s) < 0.5 ? -1 : 1);
      for (let ch = 0; ch < 3; ch++) {
        const white = hash01(x, y, ch, s) * 2 - 1;
        const d = Math.max(-amp, Math.min(amp, Math.round(amp * (0.65 * white + 0.35 * checker * (ch === 1 ? 1 : -0.6)))));
        data[p + ch] = Math.max(0, Math.min(255, data[p + ch] + d));
      }
    }
  }
  return true;
}

/* ───────────────────────── canvas helpers (browser) ───────────────────────── */

/** Mark size in pixels for a picture (text: font size; image: a quarter of its width) */
export function watermarkPixelSize(width: number, height: number, scale: number): number {
  return Math.max(6, Math.round(Math.min(width, height) * scale));
}

function createCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

/** Text → straight-RGBA mark at its final size (a thin contrasting edge keeps it readable anywhere) */
export function rasterizeTextMark(text: string, fontPx: number, color: string): WatermarkRaster | null {
  const probe = createCanvas(1, 1).getContext('2d') as CanvasRenderingContext2D | null;
  if (!probe) return null;
  const font = `600 ${fontPx}px system-ui, "Segoe UI", "Noto Sans CJK TC", "Noto Sans JP", sans-serif`;
  probe.font = font;
  const pad = Math.ceil(fontPx * 0.25);
  const w = Math.max(1, Math.ceil(probe.measureText(text).width) + pad * 2);
  const h = Math.max(1, Math.ceil(fontPx * 1.35) + pad * 2);
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  if (!ctx) return null;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const light = parseInt(color.slice(1, 3), 16) * 0.299 + parseInt(color.slice(3, 5), 16) * 0.587 + parseInt(color.slice(5, 7), 16) * 0.114 > 140;
  ctx.lineWidth = Math.max(1, fontPx * 0.06);
  ctx.strokeStyle = light ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.35)';
  ctx.strokeText(text, pad, h / 2);
  ctx.fillStyle = color;
  ctx.fillText(text, pad, h / 2);
  const image = ctx.getImageData(0, 0, w, h);
  return { rgba: image.data, width: w, height: h };
}

/** PNG data URL → straight-RGBA mark `targetWidth` px wide */
export async function rasterizeImageMark(dataUrl: string, targetWidth: number): Promise<WatermarkRaster | null> {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const w = Math.max(1, Math.round(targetWidth));
    const h = Math.max(1, Math.round((bitmap.height / Math.max(1, bitmap.width)) * w));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const image = ctx.getImageData(0, 0, w, h);
    return { rgba: image.data, width: w, height: h };
  } finally {
    bitmap.close();
  }
}

/** The mark for a picture of this size, or null when the watermark is off / empty */
export async function prepareWatermarkMark(settings: WatermarkSettings, width: number, height: number): Promise<WatermarkRaster | null> {
  if (!isWatermarkActive(settings)) return null;
  const size = watermarkPixelSize(width, height, settings.scale);
  return settings.kind === 'text'
    ? rasterizeTextMark(settings.text.trim(), size, settings.color)
    : rasterizeImageMark(settings.imageDataUrl!, size * 4);
}

/** Watermark then Noise Shield onto a flat export canvas, a band of rows at a time */
export function applyExportProtection(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  opts: { watermark?: { settings: WatermarkSettings; mark: WatermarkRaster } | null; noise?: { level: NoiseShieldLevel; seed: number } | null },
): boolean {
  const mark = opts.watermark?.mark;
  const level = opts.noise?.level ?? 'off';
  if (!mark && NOISE_SHIELD_AMPLITUDE[level] <= 0) return false;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return false;
  const { width, height } = canvas;
  const placements = mark && opts.watermark
    ? computeWatermarkPlacements(width, height, mark.width, mark.height, opts.watermark.settings) : [];
  const band = Math.max(1, Math.floor((16 * 1024 * 1024) / Math.max(1, width * 4)));
  for (let y = 0; y < height; y += band) {
    const rows = Math.min(band, height - y);
    const image = ctx.getImageData(0, y, width, rows);
    if (mark && opts.watermark) {
      compositeWatermark(image.data, width, rows, y, mark, placements, opts.watermark.settings.angle, opts.watermark.settings.opacity);
    }
    if (opts.noise) applyNoiseShield(image.data, width, rows, level, opts.noise.seed, y);
    ctx.putImageData(image, 0, y);
  }
  return true;
}

/* ───────────────────────── presets & last settings ───────────────────────── */

export const EXPORT_PROTECTION_KEY = 'atelier_export_protection_v1';
export const WATERMARK_PRESETS_KEY = 'atelier_watermark_presets_v1';
export const WATERMARK_PRESETS_MAX = 12;

export interface WatermarkPreset {
  name: string;
  settings: WatermarkSettings;
}

const storage = () => globalThis.localStorage as Storage | undefined;

export function loadExportProtection(): ExportProtectionSettings {
  try {
    return normalizeExportProtection(JSON.parse(storage()?.getItem(EXPORT_PROTECTION_KEY) || 'null'));
  } catch {
    return normalizeExportProtection(null);
  }
}

export function saveExportProtection(settings: ExportProtectionSettings): void {
  const clean = normalizeExportProtection(settings);
  const write = (value: ExportProtectionSettings) => storage()?.setItem(EXPORT_PROTECTION_KEY, JSON.stringify(value));
  try {
    write(clean);
  } catch {
    // A big signature image does not fit: keep the rest
    try { write({ ...clean, watermark: { ...clean.watermark, imageDataUrl: null } }); } catch { /* storage blocked */ }
  }
}

export function loadWatermarkPresets(): WatermarkPreset[] {
  try {
    const raw = JSON.parse(storage()?.getItem(WATERMARK_PRESETS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && typeof p.name === 'string' && p.name.trim())
      .slice(0, WATERMARK_PRESETS_MAX)
      .map((p) => ({ name: String(p.name).trim().slice(0, 40), settings: normalizeWatermark(p.settings) }));
  } catch {
    return [];
  }
}

/** Saves (or replaces, same name) a preset; the newest first, at most WATERMARK_PRESETS_MAX */
export function saveWatermarkPreset(name: string, settings: WatermarkSettings): WatermarkPreset[] {
  const clean = name.trim().slice(0, 40);
  if (!clean) return loadWatermarkPresets();
  const next = [{ name: clean, settings: normalizeWatermark(settings) }, ...loadWatermarkPresets().filter((p) => p.name !== clean)]
    .slice(0, WATERMARK_PRESETS_MAX);
  try {
    storage()?.setItem(WATERMARK_PRESETS_KEY, JSON.stringify(next));
  } catch {
    try {
      storage()?.setItem(WATERMARK_PRESETS_KEY, JSON.stringify(next.map((p) => ({ ...p, settings: { ...p.settings, imageDataUrl: null } }))));
    } catch { /* storage blocked */ }
  }
  return next;
}

export function deleteWatermarkPreset(name: string): WatermarkPreset[] {
  const next = loadWatermarkPresets().filter((p) => p.name !== name);
  try { storage()?.setItem(WATERMARK_PRESETS_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
  return next;
}
