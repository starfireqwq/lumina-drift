import { hexToRgb, hsvToRgb, rgbToHex } from './colorWheelMath.ts';

export interface PaletteSwatch {
  hex: string;
  name?: string;
}

export interface ParsedPalette {
  name: string;
  colors: PaletteSwatch[];
}

export function normalizeHexColor(input: string): string | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!match) return null;
  const digits = match[1].toUpperCase();
  return `#${digits.length === 3 ? digits.replace(/./g, '$&$&') : digits}`;
}

function normalizeSwatches(colors: ReadonlyArray<PaletteSwatch | string>): PaletteSwatch[] {
  const swatches: PaletteSwatch[] = [];
  for (const color of colors) {
    const hex = normalizeHexColor(typeof color === 'string' ? color : color.hex);
    if (!hex) continue;
    const name = typeof color === 'string' ? undefined : color.name;
    swatches.push(name ? { hex, name } : { hex });
  }
  return swatches;
}

export function parseGplPalette(text: string): ParsedPalette {
  let name = 'Imported Palette';
  const colors: PaletteSwatch[] = [];
  for (const line of text.split(/\r\n?|\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('Name:')) {
      name = trimmed.slice('Name:'.length).trim() || name;
      continue;
    }
    if (!trimmed || trimmed.startsWith('#') || trimmed === 'GIMP Palette' || trimmed.startsWith('Columns:')) {
      continue;
    }

    const match = /^(\d+)\s+(\d+)\s+(\d+)(?:\s+(.+))?$/.exec(trimmed);
    if (!match) continue;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    if (r > 255 || g > 255 || b > 255) continue;

    const hex = rgbToHex(r, g, b);
    const swatchName = match[4]?.trim();
    colors.push(swatchName ? { hex, name: swatchName } : { hex });
  }
  return { name, colors };
}

export function serializeGplPalette(
  name: string,
  colors: ReadonlyArray<PaletteSwatch | string>,
  columns = 8,
): string {
  const toSingleLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
  const lines = ['GIMP Palette', `Name: ${toSingleLine(name)}`, `Columns: ${columns}`, '#'];
  for (const swatch of normalizeSwatches(colors)) {
    const rgb = hexToRgb(swatch.hex).map((channel) => String(channel).padStart(3, ' ')).join(' ');
    lines.push(`${rgb}\t${toSingleLine(swatch.name ?? '')}`);
  }
  return `${lines.join('\n')}\n`;
}

const ACO_HEADER_BYTES = 4;
const ACO_COLOR_BYTES = 10;
const ACO_NAME_LENGTH_BYTES = 4;
const ACO_MAX_SWATCHES = 0xffff;

function acoColorToHex(space: number, w: number, x: number, y: number, z: number): string | null {
  switch (space) {
    case 0:
      return rgbToHex(Math.round(w / 257), Math.round(x / 257), Math.round(y / 257));
    case 1:
      return rgbToHex(...hsvToRgb(w / 65535 * 360, x / 65535, y / 65535));
    case 2: {
      // ACO stores the fraction of each channel left without ink.
      const blackScale = 255 * (z / 65535);
      return rgbToHex(
        Math.round(blackScale * (w / 65535)),
        Math.round(blackScale * (x / 65535)),
        Math.round(blackScale * (y / 65535)),
      );
    }
    case 8: {
      const gray = Math.max(0, Math.round((1 - w / 10000) * 255));
      return rgbToHex(gray, gray, gray);
    }
    default:
      return null;
  }
}

function readAcoBlock(view: DataView, offset: number, version: 1 | 2) {
  const count = view.getUint16(offset + 2);
  const colors: PaletteSwatch[] = [];
  const decoder = version === 2 ? new TextDecoder('utf-16be', { ignoreBOM: true }) : undefined;
  offset += ACO_HEADER_BYTES;

  for (let index = 0; index < count; index += 1) {
    if (view.byteLength - offset < ACO_COLOR_BYTES) return { colors, offset, complete: false };
    const hex = acoColorToHex(
      view.getUint16(offset),
      view.getUint16(offset + 2),
      view.getUint16(offset + 4),
      view.getUint16(offset + 6),
      view.getUint16(offset + 8),
    );
    offset += ACO_COLOR_BYTES;

    let name: string | undefined;
    if (decoder) {
      if (view.byteLength - offset < ACO_NAME_LENGTH_BYTES) return { colors, offset, complete: false };
      const nameBytes = view.getUint32(offset) * 2;
      offset += ACO_NAME_LENGTH_BYTES;
      if (nameBytes > view.byteLength - offset) return { colors, offset, complete: false };
      if (hex && nameBytes > 0) {
        const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, nameBytes);
        name = decoder.decode(bytes).replace(/\0+$/, '');
      }
      offset += nameBytes;
    }
    if (hex) colors.push(name ? { hex, name } : { hex });
  }

  return { colors, offset, complete: true };
}

export function parseAcoPalette(data: ArrayBuffer | Uint8Array): PaletteSwatch[] {
  const view = data instanceof Uint8Array
    ? new DataView(data.buffer, data.byteOffset, data.byteLength)
    : new DataView(data);
  if (view.byteLength < ACO_HEADER_BYTES) return [];

  const version = view.getUint16(0);
  if (version === 2) return readAcoBlock(view, 0, 2).colors;
  if (version !== 1) return [];

  const first = readAcoBlock(view, 0, 1);
  if (!first.complete || view.byteLength - first.offset < ACO_HEADER_BYTES || view.getUint16(first.offset) !== 2) {
    return first.colors;
  }

  const second = readAcoBlock(view, first.offset, 2);
  return second.complete || first.colors.length === 0 ? second.colors : first.colors;
}

export function serializeAcoPalette(colors: ReadonlyArray<PaletteSwatch | string>): Uint8Array {
  const swatches = normalizeSwatches(colors);
  if (swatches.length > ACO_MAX_SWATCHES) throw new RangeError('ACO palettes support up to 65535 swatches');

  const namesSize = swatches.reduce((size, swatch) => size + ((swatch.name?.length ?? 0) + 1) * 2, 0);
  const bytes = new Uint8Array(
    ACO_HEADER_BYTES * 2 + (ACO_COLOR_BYTES * 2 + ACO_NAME_LENGTH_BYTES) * swatches.length + namesSize,
  );
  const view = new DataView(bytes.buffer);
  let offset = 0;

  for (const version of [1, 2]) {
    view.setUint16(offset, version);
    view.setUint16(offset + 2, swatches.length);
    offset += ACO_HEADER_BYTES;

    for (const swatch of swatches) {
      const [r, g, b] = hexToRgb(swatch.hex);
      // The zero-filled buffer supplies the RGB color space and unused component.
      view.setUint16(offset + 2, r * 257);
      view.setUint16(offset + 4, g * 257);
      view.setUint16(offset + 6, b * 257);
      offset += ACO_COLOR_BYTES;

      if (version === 2) {
        const name = swatch.name ?? '';
        view.setUint32(offset, name.length + 1);
        offset += ACO_NAME_LENGTH_BYTES;
        for (let index = 0; index < name.length; index += 1) {
          view.setUint16(offset, name.charCodeAt(index));
          offset += 2;
        }
        offset += 2; // Null terminator
      }
    }
  }

  return bytes;
}

// ============================================================================
// Adobe Swatch Exchange (.ase) Binary Parser (RGB / CMYK / GRAY / LAB -> sRGB)
// ============================================================================

const ASE_HEADER_BYTES = 12;
const ASE_BLOCK_GROUP_START = 0xc001;
const ASE_BLOCK_COLOR_ENTRY = 0x0001;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function linearToSrgbByte(linear: number): number {
  const c = clamp01(linear);
  const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(srgb * 255)));
}

/**
 * Converts CIE Lab (D65/D50 approximation) to sRGB #RRGGBB.
 * Adobe ASE stores L in [0..1] (some tools write [0..100]); a, b in [-128..127].
 */
function labToHex(rawL: number, a: number, b: number): string {
  const L = rawL >= 0 && rawL <= 1.001 ? rawL * 100 : Math.max(0, Math.min(100, rawL));
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;

  const delta = 6 / 29;
  const invF = (t: number) => (t > delta ? t * t * t : 3 * delta * delta * (t - 4 / 29));

  // D65 reference white
  const X = 0.95047 * invF(fx);
  const Y = 1.0 * invF(fy);
  const Z = 1.08883 * invF(fz);

  // XYZ -> linear sRGB
  const rLin = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const gLin = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  const bLin = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

  return rgbToHex(linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin));
}

function readAscii4(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

export function isValidAseHeader(data: ArrayBuffer | Uint8Array): boolean {
  const view = data instanceof Uint8Array
    ? new DataView(data.buffer, data.byteOffset, data.byteLength)
    : new DataView(data);
  if (view.byteLength < ASE_HEADER_BYTES) return false;
  return readAscii4(view, 0) === 'ASEF';
}

export function parseAsePalette(data: ArrayBuffer | Uint8Array): ParsedPalette {
  const view = data instanceof Uint8Array
    ? new DataView(data.buffer, data.byteOffset, data.byteLength)
    : new DataView(data);
  if (!isValidAseHeader(data)) {
    return { name: '', colors: [] };
  }

  const blockCount = view.getUint32(8, false);
  const decoder = new TextDecoder('utf-16be', { ignoreBOM: true });
  const colors: PaletteSwatch[] = [];
  let groupName = '';
  let offset = ASE_HEADER_BYTES;

  for (let b = 0; b < blockCount; b += 1) {
    if (offset + 6 > view.byteLength) break;
    const blockType = view.getUint16(offset, false);
    const blockLength = view.getUint32(offset + 2, false);
    offset += 6;
    const blockEnd = offset + blockLength;
    if (blockEnd > view.byteLength) break;

    if (blockType === ASE_BLOCK_GROUP_START) {
      if (offset + 2 <= blockEnd) {
        const nameChars = view.getUint16(offset, false);
        const nameBytes = nameChars * 2;
        if (offset + 2 + nameBytes <= blockEnd && nameBytes > 0) {
          const decoded = decoder
            .decode(new Uint8Array(view.buffer, view.byteOffset + offset + 2, nameBytes))
            .replace(/\0+$/, '')
            .trim();
          if (decoded && !groupName) groupName = decoded;
        }
      }
    } else if (blockType === ASE_BLOCK_COLOR_ENTRY) {
      let cursor = offset;
      if (cursor + 2 <= blockEnd) {
        const nameChars = view.getUint16(cursor, false);
        cursor += 2;
        const nameBytes = nameChars * 2;
        let swatchName: string | undefined;
        if (cursor + nameBytes <= blockEnd) {
          if (nameBytes > 0) {
            const decoded = decoder
              .decode(new Uint8Array(view.buffer, view.byteOffset + cursor, nameBytes))
              .replace(/\0+$/, '')
              .trim();
            if (decoded) swatchName = decoded;
          }
          cursor += nameBytes;

          if (cursor + 4 <= blockEnd) {
            const colorModel = readAscii4(view, cursor).toUpperCase();
            cursor += 4;
            let hex: string | null = null;

            if (colorModel === 'RGB ' && cursor + 12 <= blockEnd) {
              const r = Math.round(clamp01(view.getFloat32(cursor, false)) * 255);
              const g = Math.round(clamp01(view.getFloat32(cursor + 4, false)) * 255);
              const bl = Math.round(clamp01(view.getFloat32(cursor + 8, false)) * 255);
              hex = rgbToHex(r, g, bl);
            } else if (colorModel === 'CMYK' && cursor + 16 <= blockEnd) {
              const c = clamp01(view.getFloat32(cursor, false));
              const m = clamp01(view.getFloat32(cursor + 4, false));
              const y = clamp01(view.getFloat32(cursor + 8, false));
              const k = clamp01(view.getFloat32(cursor + 12, false));
              const r = Math.round((1 - c) * (1 - k) * 255);
              const g = Math.round((1 - m) * (1 - k) * 255);
              const bl = Math.round((1 - y) * (1 - k) * 255);
              hex = rgbToHex(r, g, bl);
            } else if (colorModel === 'GRAY' && cursor + 4 <= blockEnd) {
              const gray = Math.round(clamp01(view.getFloat32(cursor, false)) * 255);
              hex = rgbToHex(gray, gray, gray);
            } else if (colorModel === 'LAB ' && cursor + 12 <= blockEnd) {
              const L = view.getFloat32(cursor, false);
              const a = view.getFloat32(cursor + 4, false);
              const bv = view.getFloat32(cursor + 8, false);
              hex = labToHex(L, a, bv);
            }

            if (hex) {
              colors.push(swatchName ? { hex, name: swatchName } : { hex });
            }
          }
        }
      }
    }

    offset = blockEnd;
  }

  return { name: groupName, colors };
}
