import { crc32 } from './color/iccEmbed';

/**
 * A1 APNG export: an animated PNG keeps full 8-bit alpha (a transparent animated sticker), which GIF
 * cannot. Every frame is a full RGBA picture; frames that repeat are held by their delay instead.
 */
export interface ApngFrame {
  rgba: Uint8Array | Uint8ClampedArray;
  /** How long the frame shows, in ms (1 – 65535) */
  delayMs: number;
}

/** A list of frames, or something that makes each one when its turn comes (a long picture row need not be held at once) */
export interface ApngFrameSource {
  readonly length: number;
  at(index: number): ApngFrame | undefined | Promise<ApngFrame>;
}

export interface ApngOptions {
  /** 0 loops forever */
  loops?: number;
  /** zlib deflate; defaults to CompressionStream('deflate') */
  deflate?: (data: Uint8Array) => Promise<Uint8Array>;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function streamDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out, 4, 8 + body.length));
  return out;
}

/** Rows with a "Sub" filter byte in front (smaller than unfiltered for painted art) */
export function filterRowsSub(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const out = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const src = y * stride;
    const dst = y * (stride + 1);
    out[dst] = 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[src + x - 4] : 0;
      out[dst + 1 + x] = (rgba[src + x] - left) & 0xff;
    }
  }
  return out;
}

/** Milliseconds as an APNG delay fraction (numerator over 1000), clamped to what the format holds */
export function apngDelay(delayMs: number): { num: number; den: number } {
  const ms = Math.round(Number.isFinite(delayMs) ? delayMs : 100);
  return { num: Math.max(1, Math.min(65535, ms)), den: 1000 };
}

export async function encodeApng(frames: ApngFrameSource, width: number, height: number, options: ApngOptions = {}): Promise<Uint8Array> {
  if (frames.length === 0) throw new Error('APNG needs at least one frame');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('bad APNG size');
  const deflate = options.deflate ?? streamDeflate;
  const parts: Uint8Array[] = [Uint8Array.from(SIGNATURE)];

  const ihdr = new Uint8Array(13);
  const ih = new DataView(ihdr.buffer);
  ih.setUint32(0, width);
  ih.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  parts.push(chunk('IHDR', ihdr));

  const actl = new Uint8Array(8);
  const ac = new DataView(actl.buffer);
  ac.setUint32(0, frames.length);
  ac.setUint32(4, Math.max(0, Math.floor(options.loops ?? 0)));
  parts.push(chunk('acTL', actl));

  let seq = 0;
  for (let i = 0; i < frames.length; i++) {
    const frame = await frames.at(i);
    if (frame?.rgba.length !== width * height * 4) throw new Error(`frame ${i} has the wrong size`);
    const fctl = new Uint8Array(26);
    const fc = new DataView(fctl.buffer);
    const delay = apngDelay(frame.delayMs);
    fc.setUint32(0, seq++);
    fc.setUint32(4, width);
    fc.setUint32(8, height);
    fc.setUint32(12, 0);
    fc.setUint32(16, 0);
    fc.setUint16(20, delay.num);
    fc.setUint16(22, delay.den);
    fctl[24] = 1; // dispose: clear to transparent before the next frame
    fctl[25] = 0; // blend: replace (keeps transparent pixels transparent)
    parts.push(chunk('fcTL', fctl));
    const data = await deflate(filterRowsSub(frame.rgba, width, height));
    if (i === 0) {
      parts.push(chunk('IDAT', data));
    } else {
      const fdat = new Uint8Array(4 + data.length);
      new DataView(fdat.buffer).setUint32(0, seq++);
      fdat.set(data, 4);
      parts.push(chunk('fdAT', fdat));
    }
  }
  parts.push(chunk('IEND', new Uint8Array(0)));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
