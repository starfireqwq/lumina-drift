import { expandSelectionMask, floodFillMagicWand, type Point2D, type TileData } from '@atelier/shared';
import { computeWrappedFloodFillMask } from './wrapAround';
import { gapClosedFloodMask } from './gapClosingFill';
import {
  applyEdgeMode,
  buildGradientLut,
  parseColorStringToRgba,
  type GradientBlendMode,
  type GradientEdgeMode,
  type GradientShape,
  type ResolvedGradientStop,
} from './gradientTool';

export function bucketMask(
  pixels: Uint8Array, width: number, height: number, seeds: Point2D[], tolerance: number, expand: number, wrap = false,
  /** ColorDrop: close line gaps up to 2 × gap px (ignored with wrap-around) */
  gap = 0,
) {
  const validSeeds = wrap ? seeds : seeds.filter(({ x, y }) => x >= 0 && x < width && y >= 0 && y < height);
  if (!validSeeds.length) return null;
  const fullBounds = { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
  const colors = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  const first = colors[0];
  let index = 1;
  while (index < colors.length && colors[index] === first) index++;
  if (index === colors.length) return { data: null, bounds: fullBounds };
  if (wrap) {
    const fill = computeWrappedFloodFillMask(pixels, width, height, validSeeds, tolerance, expand);
    if (fill && fill.bounds.minX === 0 && fill.bounds.minY === 0 &&
      fill.bounds.maxX === fullBounds.maxX && fill.bounds.maxY === fullBounds.maxY &&
      fill.data.every((coverage) => coverage === 255)) return { data: null, bounds: fullBounds };
    return fill;
  }

  let combined: Uint8Array | null = null;
  const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
  for (const { x, y } of validSeeds) {
    const mask = (gap > 0 ? gapClosedFloodMask(pixels, width, height, x, y, tolerance, gap) : null) ??
      floodFillMagicWand(pixels, width, height, x, y, tolerance, true);
    if (mask.activePixelCount === width * height) return { data: null, bounds: fullBounds };
    if (!mask.activePixelCount) continue;
    const data = expand ? expandSelectionMask(mask.data, width, height, expand) : mask.data;
    const minX = Math.max(0, mask.bounds.minX - expand);
    const minY = Math.max(0, mask.bounds.minY - expand);
    const maxX = Math.min(width - 1, mask.bounds.maxX + expand);
    const maxY = Math.min(height - 1, mask.bounds.maxY + expand);
    if (!combined) combined = data;
    else for (let row = minY; row <= maxY; row++) {
      for (let i = row * width + minX; i <= row * width + maxX; i++) combined[i] = Math.max(combined[i], data[i]);
    }
    bounds.minX = Math.min(bounds.minX, minX);
    bounds.minY = Math.min(bounds.minY, minY);
    bounds.maxX = Math.max(bounds.maxX, maxX);
    bounds.maxY = Math.max(bounds.maxY, maxY);
  }
  if (!combined) return null;
  const coversCanvas = bounds.minX === 0 && bounds.minY === 0 &&
    bounds.maxX === fullBounds.maxX && bounds.maxY === fullBounds.maxY &&
    combined.every((coverage) => coverage === 255);
  return { data: coversCanvas ? null : combined, bounds };
}

export interface GradientPaint {
  rays: Array<{ start: Point2D; end: Point2D }>;
  type: GradientShape;
  /** Legacy 2-stop colour strings (used if `stops` is omitted). */
  fg?: string;
  bg?: string;
  /** Multi-stop gradient specification (preferred). */
  stops?: ResolvedGradientStop[];
  edgeMode?: GradientEdgeMode;
  blendMode?: GradientBlendMode;
  alphaLocked?: boolean;
  opacity: number;
  tileSize: number;
  canvasWidth: number;
  mask?: Uint8Array;
  replace?: boolean;
}

function blendChannel(mode: GradientBlendMode, d: number, s: number): number {
  switch (mode) {
    case 'multiply':
      return d * s;
    case 'screen':
      return 1 - (1 - d) * (1 - s);
    case 'overlay':
      return d < 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
    default:
      return s;
  }
}

function resolvePaintStops(options: GradientPaint): ResolvedGradientStop[] {
  if (options.stops && options.stops.length >= 2) return options.stops;
  const [r0, g0, b0, a0] = parseColorStringToRgba(options.fg ?? '#000000');
  const [r1, g1, b1, a1] = parseColorStringToRgba(options.bg ?? '#ffffff');
  return [
    { offset: 0, r: r0, g: g0, b: b0, a: a0 },
    { offset: 1, r: r1, g: g1, b: b1, a: a1 },
  ];
}

export function paintGradientTiles(
  tiles: TileData[], options: GradientPaint, _canvas?: HTMLCanvasElement | OffscreenCanvas,
): TileData[] {
  const lut = buildGradientLut(resolvePaintStops(options), 1024);
  const edgeMode: GradientEdgeMode = options.edgeMode ?? 'clamp';
  const blendMode: GradientBlendMode = options.blendMode ?? 'normal';
  const alphaLocked = Boolean(options.alphaLocked);
  const baseOpacity = Math.max(0, Math.min(1, Number.isFinite(options.opacity) ? options.opacity : 1));
  const mask = options.mask;
  const rays = options.rays;

  if (blendMode === 'erase' && alphaLocked) {
    return tiles.map((tile) => {
      const data = tile.data instanceof Uint8Array ? new Uint8Array(tile.data) : new Uint8Array(tile.width * tile.height * 4);
      return { ...tile, compression: 'raw', data, byteLength: data.byteLength };
    });
  }

  const rayGeom = rays.map(({ start, end }) => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lenSq = dx * dx + dy * dy;
    const len = Math.sqrt(lenSq);
    const invLen = len > 1e-6 ? 1 / len : 0;
    const invLenSq = lenSq > 1e-6 ? 1 / lenSq : 0;
    return {
      sx: start.x,
      sy: start.y,
      dx,
      dy,
      ux: dx * invLen,
      uy: dy * invLen,
      invLen,
      invLenSq,
      invMinorLen: invLen * 2,
    };
  });

  const fastReplace = Boolean(
    options.replace &&
    !mask &&
    !alphaLocked &&
    blendMode === 'normal' &&
    edgeMode !== 'none' &&
    rayGeom.length === 1 &&
    baseOpacity >= 0.999,
  );

  return tiles.map((tile) => {
    const { width, height } = tile;
    if (!width || !height) return tile;
    const tileX = tile.col * options.tileSize;
    const tileY = tile.row * options.tileSize;

    if (fastReplace) {
      const output = new Uint8Array(width * height * 4);
      const rg = rayGeom[0];
      for (let row = 0; row < height; row++) {
        const py = tileY + row + 0.5;
        const dy = py - rg.sy;
        const rowOffset = row * width * 4;
        for (let col = 0; col < width; col++) {
          const px = tileX + col + 0.5;
          const dx = px - rg.sx;
          let rawT: number;
          if (options.type === 'radial') {
            rawT = Math.hypot(dx, dy) * rg.invLen;
          } else if (options.type === 'ellipse') {
            const u = (dx * rg.ux + dy * rg.uy) * rg.invLen;
            const v = (-dx * rg.uy + dy * rg.ux) * rg.invMinorLen;
            rawT = Math.hypot(u, v);
          } else {
            rawT = (dx * rg.dx + dy * rg.dy) * rg.invLenSq;
          }
          const t = applyEdgeMode(rawT, edgeMode);
          if (t === null) continue;
          const lutIdx = Math.min(1023, Math.max(0, (t * 1023 + 0.5) | 0)) * 4;
          const outIdx = rowOffset + col * 4;
          const a255 = lut[lutIdx + 3];
          if (a255 === 255) {
            output[outIdx] = lut[lutIdx];
            output[outIdx + 1] = lut[lutIdx + 1];
            output[outIdx + 2] = lut[lutIdx + 2];
            output[outIdx + 3] = 255;
          } else if (a255 > 0) {
            const a = a255 / 255;
            output[outIdx] = Math.min(a255, Math.round(lut[lutIdx] * a));
            output[outIdx + 1] = Math.min(a255, Math.round(lut[lutIdx + 1] * a));
            output[outIdx + 2] = Math.min(a255, Math.round(lut[lutIdx + 2] * a));
            output[outIdx + 3] = a255;
          }
        }
      }
      return { ...tile, compression: 'raw', data: output, byteLength: output.byteLength };
    }

    const srcBuf = tile.data instanceof Uint8Array && tile.data.length === width * height * 4
      ? tile.data
      : new Uint8Array(width * height * 4);
    const output = new Uint8Array(srcBuf);

    for (let rIdx = 0; rIdx < rayGeom.length; rIdx++) {
      const rg = rayGeom[rIdx];
      for (let row = 0; row < height; row++) {
        const py = tileY + row + 0.5;
        const dy = py - rg.sy;
        const maskStart = (tileY + row) * options.canvasWidth + tileX;
        const rowOffset = row * width * 4;
        for (let col = 0; col < width; col++) {
          const maskFactor = mask ? mask[maskStart + col] / 255 : 1;
          if (maskFactor <= 0) continue;
          const outIdx = rowOffset + col * 4;
          const dstA255 = output[outIdx + 3];
          if (alphaLocked && dstA255 === 0) continue;

          const px = tileX + col + 0.5;
          const dx = px - rg.sx;
          let rawT: number;
          if (options.type === 'radial') {
            rawT = Math.hypot(dx, dy) * rg.invLen;
          } else if (options.type === 'ellipse') {
            const u = (dx * rg.ux + dy * rg.uy) * rg.invLen;
            const v = (-dx * rg.uy + dy * rg.ux) * rg.invMinorLen;
            rawT = Math.hypot(u, v);
          } else {
            rawT = (dx * rg.dx + dy * rg.dy) * rg.invLenSq;
          }
          const t = applyEdgeMode(rawT, edgeMode);
          if (t === null) continue;

          const lutIdx = Math.min(1023, Math.max(0, (t * 1023 + 0.5) | 0)) * 4;
          const effA = (lut[lutIdx + 3] / 255) * baseOpacity * maskFactor;
          if (effA <= 0) continue;

          if (blendMode === 'erase') {
            if (dstA255 === 0) continue;
            const nextA = Math.round(dstA255 * (1 - effA));
            if (nextA === 0) {
              output[outIdx] = 0;
              output[outIdx + 1] = 0;
              output[outIdx + 2] = 0;
              output[outIdx + 3] = 0;
            } else {
              const scale = nextA / dstA255;
              output[outIdx] = Math.min(nextA, Math.round(output[outIdx] * scale));
              output[outIdx + 1] = Math.min(nextA, Math.round(output[outIdx + 1] * scale));
              output[outIdx + 2] = Math.min(nextA, Math.round(output[outIdx + 2] * scale));
              output[outIdx + 3] = nextA;
            }
            continue;
          }

          const sr = lut[lutIdx] / 255;
          const sg = lut[lutIdx + 1] / 255;
          const sb = lut[lutIdx + 2] / 255;
          const da = dstA255 / 255;
          // Tile buffers store premultiplied RGBA; unpremultiply dst for blend math, then re-premultiply.
          const dr = dstA255 > 0 ? Math.min(1, output[outIdx] / dstA255) : 0;
          const dg = dstA255 > 0 ? Math.min(1, output[outIdx + 1] / dstA255) : 0;
          const db = dstA255 > 0 ? Math.min(1, output[outIdx + 2] / dstA255) : 0;

          const br = blendMode === 'normal' ? sr : blendChannel(blendMode, dr, sr);
          const bg = blendMode === 'normal' ? sg : blendChannel(blendMode, dg, sg);
          const bb = blendMode === 'normal' ? sb : blendChannel(blendMode, db, sb);

          if (alphaLocked) {
            output[outIdx] = Math.min(dstA255, Math.max(0, Math.round((dr * (1 - effA) + br * effA) * dstA255)));
            output[outIdx + 1] = Math.min(dstA255, Math.max(0, Math.round((dg * (1 - effA) + bg * effA) * dstA255)));
            output[outIdx + 2] = Math.min(dstA255, Math.max(0, Math.round((db * (1 - effA) + bb * effA) * dstA255)));
            continue;
          }

          const outA = effA + da * (1 - effA);
          if (outA <= 0) continue;
          const outA255 = Math.min(255, Math.max(0, Math.round(outA * 255)));
          const both = da * effA;
          const srcOnly = effA * (1 - da);
          const dstOnly = da * (1 - effA);
          output[outIdx] = Math.min(outA255, Math.max(0, Math.round((br * both + sr * srcOnly + dr * dstOnly) * 255)));
          output[outIdx + 1] = Math.min(outA255, Math.max(0, Math.round((bg * both + sg * srcOnly + dg * dstOnly) * 255)));
          output[outIdx + 2] = Math.min(outA255, Math.max(0, Math.round((bb * both + sb * srcOnly + db * dstOnly) * 255)));
          output[outIdx + 3] = outA255;
        }
      }
    }

    return { ...tile, compression: 'raw', data: output, byteLength: output.byteLength };
  });
}
