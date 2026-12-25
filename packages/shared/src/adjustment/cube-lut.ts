/**
 * 3D `.cube` LUT parser, validator, compact binary codec, evaluator, 2D atlas packer and exporter.
 * Supports industry-standard 17, 33, and 65 cube lattice sizes.
 */
import { applyCompiledAdjustmentRgb, compileAdjustment, type LayerAdjustment } from './adjustment-layer';

export const SUPPORTED_CUBE_LUT_SIZES = [17, 33, 65] as const;
export type CubeLutSize = typeof SUPPORTED_CUBE_LUT_SIZES[number];

export interface CubeLutData {
  title: string;
  size: CubeLutSize;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** RGB triples in R-fastest, G-middle, B-slowest order. Length = size^3 * 3. */
  table: Float32Array;
}

export type CubeLutParseErrorCode =
  | 'unsupported_1d'
  | 'unsupported_size'
  | 'missing_size'
  | 'invalid_header'
  | 'invalid_domain'
  | 'invalid_entry'
  | 'entry_count_mismatch';

export type CubeLutParseResult =
  | { ok: true; lut: CubeLutData }
  | { ok: false; line: number; code: CubeLutParseErrorCode; detail: string };

const SIZE_SET = new Set<number>(SUPPORTED_CUBE_LUT_SIZES);

function parseTriplet(tokens: string[]): [number, number, number] | null {
  if (tokens.length !== 3) return null;
  const r = Number(tokens[0]);
  const g = Number(tokens[1]);
  const b = Number(tokens[2]);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return [r, g, b];
}

/** Parses a `.cube` 3D LUT text file with strict 1-based line numbers on every error. */
export function parseCubeLut(rawText: string): CubeLutParseResult {
  const text = rawText.replace(/^\uFEFF/, '');
  const lines = text.split(/\r\n|\n|\r/);
  let title = '';
  let size: CubeLutSize | null = null;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  let dataStarted = false;
  let dataIndex = 0;
  let table: Float32Array | null = null;
  let expectedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const stripped = lines[i].replace(/#.*$/, '').trim();
    if (!stripped) continue;
    const tokens = stripped.split(/\s+/);
    const head = tokens[0].toUpperCase();

    if (head === 'TITLE') {
      const m = stripped.match(/^TITLE\s+(?:"([^"]*)"|(.*))$/i);
      title = (m?.[1] ?? m?.[2] ?? '').trim();
      continue;
    }
    if (head === 'LUT_1D_SIZE') {
      return { ok: false, line: lineNo, code: 'unsupported_1d', detail: 'Only 3D .cube LUTs are supported' };
    }
    if (head === 'LUT_3D_SIZE') {
      if (dataStarted) {
        return { ok: false, line: lineNo, code: 'invalid_header', detail: 'LUT_3D_SIZE must appear before data entries' };
      }
      const parsedSize = Number(tokens[1]);
      if (tokens.length !== 2 || !Number.isInteger(parsedSize) || !SIZE_SET.has(parsedSize)) {
        return {
          ok: false,
          line: lineNo,
          code: 'unsupported_size',
          detail: `LUT_3D_SIZE must be 17, 33, or 65 (got ${tokens[1] ?? 'empty'})`,
        };
      }
      size = parsedSize as CubeLutSize;
      expectedCount = size * size * size;
      table = new Float32Array(expectedCount * 3);
      continue;
    }
    if (head === 'DOMAIN_MIN' || head === 'DOMAIN_MAX') {
      const tri = parseTriplet(tokens.slice(1));
      if (!tri) {
        return { ok: false, line: lineNo, code: 'invalid_domain', detail: `Invalid ${head} triplet` };
      }
      if (head === 'DOMAIN_MIN') domainMin = tri;
      else domainMax = tri;
      continue;
    }
    if (head === 'LUT_1D_INPUT_RANGE' || head === 'LUT_3D_INPUT_RANGE') {
      if (tokens.length !== 3 || !Number.isFinite(Number(tokens[1])) || !Number.isFinite(Number(tokens[2]))) {
        return { ok: false, line: lineNo, code: 'invalid_domain', detail: `Invalid ${head}` };
      }
      const lo = Number(tokens[1]);
      const hi = Number(tokens[2]);
      domainMin = [lo, lo, lo];
      domainMax = [hi, hi, hi];
      continue;
    }

    // Numeric RGB triplet row
    if (!table || size === null) {
      return { ok: false, line: lineNo, code: 'missing_size', detail: 'Missing LUT_3D_SIZE before data rows' };
    }
    const rgb = parseTriplet(tokens);
    if (!rgb) {
      return { ok: false, line: lineNo, code: 'invalid_entry', detail: `Expected 3 finite numbers, got "${stripped}"` };
    }
    dataStarted = true;
    if (dataIndex >= expectedCount) {
      return {
        ok: false,
        line: lineNo,
        code: 'entry_count_mismatch',
        detail: `Too many LUT entries (expected ${expectedCount})`,
      };
    }
    const base = dataIndex * 3;
    table[base] = rgb[0];
    table[base + 1] = rgb[1];
    table[base + 2] = rgb[2];
    dataIndex += 1;
  }

  if (size === null || !table) {
    return { ok: false, line: 1, code: 'missing_size', detail: 'Missing LUT_3D_SIZE header' };
  }
  if (domainMax[0] <= domainMin[0] || domainMax[1] <= domainMin[1] || domainMax[2] <= domainMin[2]) {
    return { ok: false, line: 1, code: 'invalid_domain', detail: 'DOMAIN_MAX must be greater than DOMAIN_MIN' };
  }
  if (dataIndex !== expectedCount) {
    return {
      ok: false,
      line: lines.length,
      code: 'entry_count_mismatch',
      detail: `Expected ${expectedCount} LUT entries, got ${dataIndex}`,
    };
  }
  return { ok: true, lut: { title, size, domainMin, domainMax, table } };
}

/** Creates an exact identity 3D LUT of the requested size. */
export function createIdentityCubeLut(size: CubeLutSize = 17, title = 'Identity'): CubeLutData {
  const table = new Float32Array(size * size * size * 3);
  const denom = size - 1;
  let o = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        table[o++] = r / denom;
        table[o++] = g / denom;
        table[o++] = b / denom;
      }
    }
  }
  return { title, size, domainMin: [0, 0, 0], domainMax: [1, 1, 1], table };
}

const MAGIC = [0x4c, 0x4c, 0x55, 0x54]; // "LLUT"
const HEADER_BYTES = 4 + 1 + 1 + 2 + 24; // magic + version + size + reserved + 6*f32

/** Packs a 3D LUT into a compact Uint16 binary attachment (65^3 ≈ 1.65 MB, well under 6 MB limit). */
export function packCubeLutBinary(lut: CubeLutData): Uint8Array {
  const count = lut.size * lut.size * lut.size * 3;
  const out = new Uint8Array(HEADER_BYTES + count * 2);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < 4; i++) out[i] = MAGIC[i];
  out[4] = 1; // version
  out[5] = lut.size;
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, lut.domainMin[i], true);
  for (let i = 0; i < 3; i++) view.setFloat32(20 + i * 4, lut.domainMax[i], true);
  let pos = HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const v = Math.max(0, Math.min(1, lut.table[i]));
    view.setUint16(pos, Math.round(v * 65535), true);
    pos += 2;
  }
  return out;
}

/** Unpacks a binary `.cube` attachment created by `packCubeLutBinary`. */
export function unpackCubeLutBinary(bytes: Uint8Array, title = ''): CubeLutData | null {
  if (bytes.byteLength < HEADER_BYTES) return null;
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) return null;
  if (bytes[4] !== 1) return null;
  const size = bytes[5];
  if (!SIZE_SET.has(size)) return null;
  const count = size * size * size * 3;
  if (bytes.byteLength !== HEADER_BYTES + count * 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const domainMin: [number, number, number] = [
    view.getFloat32(8, true),
    view.getFloat32(12, true),
    view.getFloat32(16, true),
  ];
  const domainMax: [number, number, number] = [
    view.getFloat32(20, true),
    view.getFloat32(24, true),
    view.getFloat32(28, true),
  ];
  const table = new Float32Array(count);
  let pos = HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    table[i] = view.getUint16(pos, true) / 65535;
    pos += 2;
  }
  return { title, size: size as CubeLutSize, domainMin, domainMax, table };
}

/** Trilinearly evaluates a 3D LUT at linear/sRGB coordinates in [0, 1]. */
export function evalCubeLut3D(lut: CubeLutData, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const max = n - 1;
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const nr = clamp01((r - lut.domainMin[0]) / (lut.domainMax[0] - lut.domainMin[0])) * max;
  const ng = clamp01((g - lut.domainMin[1]) / (lut.domainMax[1] - lut.domainMin[1])) * max;
  const nb = clamp01((b - lut.domainMin[2]) / (lut.domainMax[2] - lut.domainMin[2])) * max;

  const r0 = Math.floor(nr), r1 = Math.min(max, r0 + 1), fr = nr - r0;
  const g0 = Math.floor(ng), g1 = Math.min(max, g0 + 1), fg = ng - g0;
  const b0 = Math.floor(nb), b1 = Math.min(max, b0 + 1), fb = nb - b0;

  const t = lut.table;
  const idx = (ri: number, gi: number, bi: number) => ((bi * n + gi) * n + ri) * 3;
  const i000 = idx(r0, g0, b0), i100 = idx(r1, g0, b0);
  const i010 = idx(r0, g1, b0), i110 = idx(r1, g1, b0);
  const i001 = idx(r0, g0, b1), i101 = idx(r1, g0, b1);
  const i011 = idx(r0, g1, b1), i111 = idx(r1, g1, b1);

  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c00 = t[i000 + c] + (t[i100 + c] - t[i000 + c]) * fr;
    const c10 = t[i010 + c] + (t[i110 + c] - t[i010 + c]) * fr;
    const c01 = t[i001 + c] + (t[i101 + c] - t[i001 + c]) * fr;
    const c11 = t[i011 + c] + (t[i111 + c] - t[i011 + c]) * fr;
    const c0 = c00 + (c10 - c00) * fg;
    const c1 = c01 + (c11 - c01) * fg;
    out[c] = clamp01(c0 + (c1 - c0) * fb);
  }
  return out;
}

export interface CubeLutAtlas {
  size: CubeLutSize;
  cols: number;
  rows: number;
  width: number;
  height: number;
  /** RGBA8 atlas with each B-slice placed in a grid cell (safe under 4096px GPU limit even at size=65). */
  data: Uint8Array;
}

/** Packs a 3D LUT into a compact 2D RGBA8 texture atlas suitable for WebGL2/PixiJS. */
export function buildCubeLutAtlas(lut: CubeLutData): CubeLutAtlas {
  const n = lut.size;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const width = cols * n;
  const height = rows * n;
  const data = new Uint8Array(width * height * 4);
  for (let b = 0; b < n; b++) {
    const cellX = (b % cols) * n;
    const cellY = Math.floor(b / cols) * n;
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const src = ((b * n + g) * n + r) * 3;
        const dst = ((cellY + g) * width + cellX + r) * 4;
        data[dst] = Math.round(Math.max(0, Math.min(1, lut.table[src])) * 255);
        data[dst + 1] = Math.round(Math.max(0, Math.min(1, lut.table[src + 1])) * 255);
        data[dst + 2] = Math.round(Math.max(0, Math.min(1, lut.table[src + 2])) * 255);
        data[dst + 3] = 255;
      }
    }
  }
  return { size: n, cols, rows, width, height, data };
}

/** Serializes a 3D LUT into standard `.cube` text format. */
export function serializeCubeLut(lut: CubeLutData): string {
  const lines: string[] = [];
  if (lut.title) lines.push(`TITLE "${lut.title.replace(/"/g, "'")}"`);
  lines.push(`LUT_3D_SIZE ${lut.size}`);
  lines.push(`DOMAIN_MIN ${lut.domainMin.join(' ')}`);
  lines.push(`DOMAIN_MAX ${lut.domainMax.join(' ')}`);
  const count = lut.size * lut.size * lut.size;
  for (let i = 0; i < count; i++) {
    const base = i * 3;
    const r = Math.max(0, Math.min(1, lut.table[base])).toFixed(6);
    const g = Math.max(0, Math.min(1, lut.table[base + 1])).toFixed(6);
    const b = Math.max(0, Math.min(1, lut.table[base + 2])).toFixed(6);
    lines.push(`${r} ${g} ${b}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Samples one or more adjustment layers (bottom-to-top) into a standard `.cube` file string. */
export function exportAdjustmentsToCube(
  adjustments: readonly LayerAdjustment[],
  size: CubeLutSize = 33,
  title = 'Lumina Drift LUT',
): string {
  const compiled = adjustments.map(compileAdjustment).filter((c) => !c.identity);
  const table = new Float32Array(size * size * size * 3);
  const denom = size - 1;
  let o = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        let rgb: [number, number, number] = [
          Math.round((r / denom) * 255),
          Math.round((g / denom) * 255),
          Math.round((b / denom) * 255),
        ];
        for (const c of compiled) {
          rgb = applyCompiledAdjustmentRgb(c, rgb[0], rgb[1], rgb[2]);
        }
        table[o++] = rgb[0] / 255;
        table[o++] = rgb[1] / 255;
        table[o++] = rgb[2] / 255;
      }
    }
  }
  return serializeCubeLut({ title, size, domainMin: [0, 0, 0], domainMax: [1, 1, 1], table });
}
