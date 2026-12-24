import type { BlendMode } from '@atelier/shared';
import JSZip from 'jszip';
import { zipText } from './zipSafeGuard';
import { linearizeBytes, mapHexToKraColorLabel } from './kraDecoder';

interface KraCropBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type KraPaintCrop = KraCropBounds & { data: Uint8Array | Uint8ClampedArray };
export type KraMaskCrop = KraCropBounds & { coverage: Uint8Array };

type KraCroppedSource<T> = { cropped: T | null } | { readCropped: () => Promise<T | null> };

export type KraPaintPixelSource = { rgba: Uint8Array | Uint8ClampedArray } | KraCroppedSource<KraPaintCrop>;

export interface KraAnimationRangeInput {
  fps: number;
  from: number;
  to: number;
  currentTime?: number;
}

export interface KraKeyframeInput {
  time: number;
  frameKey: string | null;
  paletteColor?: string | null;
  name?: string;
  mark?: 'key' | 'inbetween';
  note?: string;
  clipBreak?: boolean;
  isExplicitBlank?: boolean;
  isTrackEndSentinel?: boolean;
}

export type KraMaskInput = {
  inverted: boolean;
  enabled: boolean;
  name?: string;
} & ({ coverage: Uint8Array } | KraCroppedSource<KraMaskCrop>);

interface KraNodeProperties {
  name: string;
  opacity: number;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  paletteColor?: string | null;
  mask?: KraMaskInput;
}

export type KraNodeInput = KraNodeProperties & (
  | ({ kind: 'paint'; alphaLocked: boolean; clipToBelow: boolean } & KraPaintPixelSource)
  | { kind: 'group'; children: KraNodeInput[] }
  | {
      kind: 'animation';
      alphaLocked: boolean;
      clipToBelow: boolean;
      frames: Record<string, KraPaintPixelSource>;
      keyframes: KraKeyframeInput[];
    }
);

interface KraPngPreviews {
  mergedPng: Uint8Array;
  previewPng: Uint8Array;
}

export type KraDocumentInput = {
  width: number;
  height: number;
  dpi: number;
  title: string;
  bgColor: string | null;
  roots: KraNodeInput[];
  animation?: KraAnimationRangeInput;
  uuid?: () => string;
} & (KraPngPreviews | { renderImages: () => Promise<KraPngPreviews> });

export type KraLayerFilePlan = ReadonlyMap<KraNodeInput, string>;

export const KRA_MIMETYPE = 'application/x-krita';
const IMAGE_NAME = 'Lumina';
const TILE_SIZE = 64;
const TILE_PIXELS = TILE_SIZE * TILE_SIZE;
const utf8 = new TextEncoder();

const blendModes = new Map<string, string>([
  ['normal', 'normal'],
  ['multiply', 'multiply'],
  ['screen', 'screen'],
  ['overlay', 'overlay'],
  ['darken', 'darken'],
  ['lighten', 'lighten'],
  ['color_dodge', 'dodge'],
  ['color_burn', 'burn'],
  ['hard_light', 'hard_light'],
  ['soft_light', 'soft_light'],
  ['difference', 'diff'],
  ['exclusion', 'exclusion'],
  ['hue', 'hue'],
  ['saturation', 'saturation'],
  ['color', 'color'],
  ['luminosity', 'luminize'],
  ['add', 'add'],
  ['glow', 'luminosity_sai'],
  ['linear_burn', 'linear_burn'],
  ['darker_color', 'darker color'],
  ['lighter_color', 'lighter color'],
  ['vivid_light', 'vivid_light'],
  ['linear_light', 'linear light'],
  ['pin_light', 'pin_light'],
  ['hard_mix', 'hard_mix_photoshop'],
  ['subtract', 'subtract'],
  ['divide', 'divide'],
]);

export function mapLuminaBlendModeToKra(mode: BlendMode): string {
  return blendModes.get(mode) ?? 'normal';
}

export function compressLzf(input: Uint8Array): Uint8Array {
  const maxLiteral = 32;
  const maxDistance = 8192;
  const maxMatch = 264;
  const positions = new Uint32Array(8192);
  const output = new Uint8Array(input.length + Math.ceil(input.length / maxLiteral));
  let written = 0;
  let offset = 0;
  let literalStart = 0;

  const hashAt = (i: number) => {
    const key = (input[i] << 16) | (input[i + 1] << 8) | input[i + 2];
    return Math.imul(key, 0x9e3779b1) >>> 19;
  };
  const flushLiterals = () => {
    if (literalStart === offset) return;
    output[written++] = offset - literalStart - 1;
    output.set(input.subarray(literalStart, offset), written);
    written += offset - literalStart;
    literalStart = offset;
  };

  while (offset < input.length) {
    if (offset + 2 < input.length) {
      const hash = hashAt(offset);
      const match = positions[hash] - 1;
      positions[hash] = offset + 1;
      const distance = offset - match;
      if (match >= 0 && distance <= maxDistance &&
          input[match] === input[offset] && input[match + 1] === input[offset + 1] &&
          input[match + 2] === input[offset + 2]) {
        let length = 3;
        const limit = Math.min(maxMatch, input.length - offset);
        while (length < limit && input[match + length] === input[offset + length]) length++;
        flushLiterals();

        const lengthCode = length - 2;
        const distanceCode = distance - 1;
        output[written++] = (Math.min(lengthCode, 7) << 5) | (distanceCode >>> 8);
        if (lengthCode >= 7) output[written++] = lengthCode - 7;
        output[written++] = distanceCode & 0xff;

        offset += length;
        literalStart = offset;
        for (let i = offset - 2; i < offset && i + 2 < input.length; i++) {
          positions[hashAt(i)] = i + 1;
        }
        continue;
      }
    }
    offset++;
    if (offset - literalStart === maxLiteral) flushLiterals();
  }
  flushLiterals();
  return output.slice(0, written);
}

export function rgbaToKritaBgra(rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const bgra = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    bgra[i] = rgba[i + 2];
    bgra[i + 1] = rgba[i + 1];
    bgra[i + 2] = rgba[i];
    bgra[i + 3] = rgba[i + 3];
  }
  return bgra;
}

type KraTileInput = {
  pixelSize: 1 | 4;
  defaultPixel: Uint8Array;
} & ({ data: Uint8Array } | { cropped: KraPaintCrop | KraMaskCrop | null; invertMask?: boolean });

export function encodeKraTileStream(opts: KraTileInput & { width: number; height: number }): Uint8Array {
  const { width, height, pixelSize, defaultPixel } = opts;
  const crop = 'cropped' in opts ? opts.cropped : { left: 0, top: 0, width, height };
  const data = 'data' in opts ? opts.data : opts.cropped && (
    'coverage' in opts.cropped ? opts.cropped.coverage : opts.cropped.data
  );
  const header = (count: number) =>
    utf8.encode(`VERSION 2\nTILEWIDTH ${TILE_SIZE}\nTILEHEIGHT ${TILE_SIZE}\nPIXELSIZE ${pixelSize}\nDATA ${count}\n`);
  if (defaultPixel.length !== pixelSize || (crop && data?.length !== crop.width * crop.height * pixelSize)) {
    throw new RangeError('KRA tile data does not match its dimensions or pixel size');
  }
  if (!crop || !data) return header(0);

  const tile = new Uint8Array(TILE_PIXELS * pixelSize);
  const defaultTile = new Uint8Array(tile.length);
  for (let i = 0; i < defaultTile.length; i += pixelSize) defaultTile.set(defaultPixel, i);
  const chunks: Uint8Array[] = [];
  let count = 0;
  const packed = 'data' in opts;
  const invert = 'invertMask' in opts && opts.invertMask;
  const startX = Math.max(0, crop.left);
  const startY = Math.max(0, crop.top);
  const endX = Math.min(width, crop.left + crop.width);
  const endY = Math.min(height, crop.top + crop.height);
  if (startX >= endX || startY >= endY) return header(0);

  for (let top = Math.floor(startY / TILE_SIZE) * TILE_SIZE; top < endY; top += TILE_SIZE) {
    const bottom = Math.min(top + TILE_SIZE, endY);
    for (let left = Math.floor(startX / TILE_SIZE) * TILE_SIZE; left < endX; left += TILE_SIZE) {
      const fromX = Math.max(left, startX);
      const right = Math.min(left + TILE_SIZE, endX);
      tile.set(defaultTile);
      for (let y = Math.max(top, startY); y < bottom; y++) {
        const src = ((y - crop.top) * crop.width + fromX - crop.left) * pixelSize;
        const dst = ((y - top) * TILE_SIZE + fromX - left) * pixelSize;
        if (packed || (pixelSize === 1 && !invert)) {
          tile.set(data.subarray(src, src + (right - fromX) * pixelSize), dst);
        } else if (pixelSize === 1) {
          for (let x = 0; x < right - fromX; x++) tile[dst + x] = 255 - data[src + x];
        } else {
          for (let offset = 0; offset < (right - fromX) * 4; offset += 4) {
            const alpha = data[src + offset + 3];
            if (!alpha) continue;
            tile[dst + offset] = data[src + offset + 2];
            tile[dst + offset + 1] = data[src + offset + 1];
            tile[dst + offset + 2] = data[src + offset];
            tile[dst + offset + 3] = alpha;
          }
        }
      }
      if (tile.every((value, i) => value === defaultTile[i])) continue;

      const planar = pixelSize === 1 ? tile : linearizeBytes(tile, TILE_PIXELS, pixelSize);
      const compressed = compressLzf(planar);
      const useCompressed = compressed.length < tile.length;
      const payload = useCompressed ? compressed : tile.slice();
      chunks.push(
        utf8.encode(`${left},${top},LZF,${payload.length + 1}\n`),
        Uint8Array.of(useCompressed ? 1 : 0),
        payload,
      );
      count++;
    }
  }

  const streamHeader = header(count);
  const output = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, streamHeader.length));
  output.set(streamHeader);
  let offset = streamHeader.length;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

const xmlEntities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  '\t': '&#9;', '\n': '&#10;', '\r': '&#13;',
};

function escapeXml(text: string): string {
  return text
    .replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"'\t\n\r]/g, (char) => xmlEntities[char]);
}

function backgroundColorData(bgColor: string | null): string {
  const hex = bgColor?.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (!hex) return btoa('\0\0\0\0');
  const rgb = Number.parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16);
  return btoa(String.fromCharCode(rgb & 0xff, (rgb >> 8) & 0xff, rgb >> 16, 255));
}

function makeUuid(): string {
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const digit = Math.floor(Math.random() * 16);
    return (char === 'x' ? digit : 8 | (digit & 3)).toString(16);
  });
}

export function buildKraMainDoc(doc: KraDocumentInput, plan: KraLayerFilePlan): string {
  const uuid = doc.uuid ?? makeUuid;
  const { fps, from, to, currentTime = 0 } = doc.animation ?? { fps: 24, from: 0, to: 100, currentTime: 0 };
  const uuidAttr = () => escapeXml(`{${uuid().replace(/^\{|\}$/g, '')}}`);
  const layersXml = (nodes: KraNodeInput[]): string => [...nodes].reverse().map((node) => {
    const filename = plan.get(node);
    if (!filename) throw new Error('Missing KRA layer filename');
    const compositeOp = mapLuminaBlendModeToKra(node.blendMode);
    const opacity = Math.round(node.opacity * 255);
    const precision = 1_000_000;
    let preciseOpacity = Math.round(node.opacity * precision) / precision;
    const byteDelta = preciseOpacity * 255 - opacity;
    // Keep the six-place decimal consistent even just beside an 8-bit rounding boundary.
    if (Math.abs(byteDelta) > 0.5 + 1e-6) {
      preciseOpacity = (Math.round(preciseOpacity * precision) - Math.sign(byteDelta)) / precision;
    }
    const colorLabel = mapHexToKraColorLabel(node.paletteColor);
    const clipping = (node.kind === 'paint' || node.kind === 'animation') && node.clipToBelow;
    const alphaLocked = (node.kind === 'paint' || node.kind === 'animation') && node.alphaLocked;
    const inTimeline = node.kind === 'animation' ? 1 : 0;
    const common = `name="${escapeXml(node.name)}" filename="${escapeXml(filename)}" x="0" y="0" opacity="${opacity}" lumina-opacity="${preciseOpacity}" visible="${Number(node.visible)}" locked="${Number(node.locked)}" collapsed="0" colorlabel="${colorLabel}" compositeop="${compositeOp}" channelflags="${clipping ? '1110' : ''}" channellockflags="${alphaLocked ? '1110' : ''}" inheritalpha="${Number(clipping)}" colorspacename="RGBA" uuid="${uuidAttr()}" selected="false" intimeline="${inTimeline}" onionskin="0"`;

    const mask = node.mask;
    const maskXml = mask
      ? `<mask nodetype="transparencymask" name="${escapeXml(mask.name ?? 'Transparency Mask')}" filename="${escapeXml(filename)}-mask" x="0" y="0" visible="${Number(mask.enabled)}" locked="0" colorlabel="0" compositeop="normal" opacity="255" uuid="${uuidAttr()}" lumina-maskinverted="${Number(mask.inverted)}"/>`
      : '';
    const masks = maskXml ? `<masks>${maskXml}</masks>` : '';
    if (node.kind === 'group') {
      // Krita loads only a layer's first child container, so a group's mask lives beside its layers.
      return `<layer nodetype="grouplayer" ${common} passthrough="${Number(compositeOp === 'normal')}"><layers>${maskXml}${layersXml(node.children)}</layers></layer>`;
    }
    if (node.kind === 'animation') {
      return `<layer nodetype="paintlayer" ${common} keyframes="${escapeXml(filename)}.keyframes.xml">${masks}</layer>`;
    }
    return `<layer nodetype="paintlayer" ${common}>${masks}</layer>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DOC PUBLIC '-//KDE//DTD krita 2.0//EN' 'http://www.calligra.org/DTD/krita-2.0.dtd'>
<DOC xmlns="http://www.calligra.org/DTD/krita" syntaxVersion="2.0" editor="Krita" kritaVersion="5.2.2">
  <IMAGE name="${IMAGE_NAME}" mime="application/x-kra" width="${doc.width}" height="${doc.height}" x-res="${doc.dpi}" y-res="${doc.dpi}" colorspacename="RGBA" profile="sRGB-elle-V2-srgbtrc.icc" description="">
    <layers>${layersXml(doc.roots)}</layers>
    <ProjectionBackgroundColor ColorData="${backgroundColorData(doc.bgColor)}"/>
    <GlobalAssistantsColor SimpleColorData="176,176,176,255"/>
    <Palettes/><resources/>
    <animation><framerate type="value" value="${fps}"/><range type="timerange" from="${from}" to="${to}"/><currentTime type="value" value="${currentTime}"/></animation>
  </IMAGE>
</DOC>`;
}

function chooseMaskDefault(data: Uint8Array, width: number, height: number): number {
  let score = 0;
  for (let top = 0; top < height; top += TILE_SIZE) {
    for (let left = 0; left < width; left += TILE_SIZE) {
      const first = data[top * width + left];
      if (first !== 0 && first !== 255) continue;
      const right = Math.min(left + TILE_SIZE, width);
      const bottom = Math.min(top + TILE_SIZE, height);
      let uniform = true;
      for (let y = top; y < bottom && uniform; y++) {
        const end = y * width + right;
        for (let i = y * width + left; i < end; i++) {
          if (data[i] !== first) {
            uniform = false;
            break;
          }
        }
      }
      if (uniform) score += first === 255 ? 1 : -1;
    }
  }
  return score > 0 ? 255 : 0;
}

function buildKraKeyframesXml(frames: { keyframe: KraKeyframeInput; filename: string }[]): string {
  const elements = frames.map(({ keyframe: kf, filename }) => {
    const attrs = [
      `time="${Math.max(0, Math.round(kf.time))}"`,
      `frame="${escapeXml(filename)}"`,
      `color-label="${mapHexToKraColorLabel(kf.paletteColor)}"`,
    ];
    if (kf.isTrackEndSentinel) attrs.push('lumina-end="1"');
    attrs.push(`lumina-blank="${Number(Boolean(kf.isTrackEndSentinel || kf.isExplicitBlank || !kf.frameKey))}"`);
    if (kf.name) attrs.push(`lumina-name="${escapeXml(kf.name)}"`);
    if (kf.mark) attrs.push(`lumina-mark="${kf.mark}"`);
    if (kf.note) attrs.push(`lumina-note="${escapeXml(kf.note)}"`);
    if (kf.clipBreak) attrs.push('lumina-clipbreak="1"');
    return `    <keyframe ${attrs.join(' ')}/>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE keyframes-info>
<keyframes xmlns="http://www.calligra.org/DTD/krita">
  <channel name="content">
${elements.join('\n')}
  </channel>
</keyframes>`;
}

export async function encodeKraDocument(doc: KraDocumentInput): Promise<Uint8Array> {
  const { width, height } = doc;
  const plan = new Map<KraNodeInput, string>();
  const planLayers = (nodes: KraNodeInput[]) => {
    for (const node of nodes) {
      if (plan.has(node)) continue;
      plan.set(node, `layer${plan.size + 1}`);
      if (node.kind === 'group') planLayers(node.children);
    }
  };
  planLayers(doc.roots);

  const zip = new JSZip();
  zip.file('mimetype', KRA_MIMETYPE, { compression: 'STORE' });
  zip.file('maindoc.xml', zipText(buildKraMainDoc(doc, plan)), { compression: 'DEFLATE' });
  const date = new Date().toISOString();
  zip.file('documentinfo.xml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE document-info PUBLIC '-//KDE//DTD document-info 1.1//EN' 'http://www.calligra.org/DTD/document-info-1.1.dtd'>
<document-info xmlns="http://www.calligra.org/DTD/document-info">
  <about><title>${escapeXml(doc.title)}</title><initial-creator>Lumina Drift</initial-creator><editing-cycles>1</editing-cycles><creation-date>${date}</creation-date><date>${date}</date></about>
  <author/>
</document-info>`, { compression: 'DEFLATE' });
  const deferredImages = 'renderImages' in doc;
  // Reserve the preview entries before the layer files, including for deferred images.
  zip.file('mergedimage.png', deferredImages ? new Uint8Array() : doc.mergedPng);
  zip.file('preview.png', deferredImages ? new Uint8Array() : doc.previewPng);
  const addTiles = (filename: string, params: KraTileInput) => {
    const path = `${IMAGE_NAME}/layers/${filename}`;
    zip.file(path, encodeKraTileStream({ width, height, ...params }), { createFolders: false });
    zip.file(`${path}.defaultpixel`, params.defaultPixel, { createFolders: false });
  };
  const addPaintTiles = async (filename: string, source: KraPaintPixelSource) => {
    const cropped = 'rgba' in source ? { left: 0, top: 0, width, height, data: source.rgba }
      : 'readCropped' in source ? await source.readCropped() : source.cropped;
    addTiles(filename, { pixelSize: 4, cropped, defaultPixel: new Uint8Array(4) });
  };
  for (const [node, filename] of plan) {
    if (node.kind === 'paint') {
      await addPaintTiles(filename, node);
    } else if (node.kind === 'animation') {
      const files = new Map<string, string>();
      const frames: Parameters<typeof buildKraKeyframesXml>[0] = [];
      let blankSeq = 1;
      for (const keyframe of node.keyframes) {
        const key = keyframe.frameKey;
        let frameFile = key ? files.get(key) : undefined;
        if (!frameFile) {
          frameFile = key ? (files.size ? `${filename}.f${files.size}` : filename) : `${filename}.b${blankSeq++}`;
          const source = key && Object.prototype.hasOwnProperty.call(node.frames, key) ? node.frames[key] : undefined;
          await addPaintTiles(frameFile, source ?? { cropped: null });
          if (key) files.set(key, frameFile);
        }
        frames.push({ keyframe, filename: frameFile });
      }
      if (!files.size) await addPaintTiles(filename, { cropped: null });
      zip.file(`${IMAGE_NAME}/layers/${filename}.keyframes.xml`, buildKraKeyframesXml(frames), { compression: 'DEFLATE' });
    }
    const mask = node.mask;
    if (mask) {
      const path = `${filename}-mask.pixelselection`;
      if ('coverage' in mask) {
        const data = mask.inverted ? mask.coverage.map((value) => 255 - value) : mask.coverage;
        const defaultPixel = Uint8Array.of(chooseMaskDefault(data, width, height));
        addTiles(path, { pixelSize: 1, data, defaultPixel });
      } else {
        const cropped = 'readCropped' in mask ? await mask.readCropped() : mask.cropped;
        const defaultPixel = Uint8Array.of(mask.inverted ? 255 : 0);
        addTiles(path, { pixelSize: 1, cropped, defaultPixel, invertMask: mask.inverted });
      }
    }
  }

  if (deferredImages) {
    const { mergedPng, previewPng } = await doc.renderImages();
    zip.file('mergedimage.png', mergedPng);
    zip.file('preview.png', previewPng);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}
