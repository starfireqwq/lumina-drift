import { crc32 } from './color/iccEmbed';

export type RasterImage = { width: number; height: number; data: Uint8ClampedArray };

/** Writes a picture as PNG with its colours untouched, also where it is see-through. Slow for a large one: use the project file worker */
export async function encodeRasterPng({ width, height, data }: RasterImage): Promise<Uint8Array> {
  const stride = width * 4;
  let row = 0;
  const rows = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const count = Math.min(64, height - row);
      const bytes = new Uint8Array((stride + 1) * count);
      for (let i = 0; i < count; i++, row++) {
        bytes.set(data.subarray(row * stride, (row + 1) * stride), i * (stride + 1) + 1);
      }
      controller.enqueue(bytes);
      if (row === height) controller.close();
    },
  });
  const idat = new Uint8Array(await new Response(rows.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const header = new Uint8Array(13);
  const dimensions = new DataView(header.buffer);
  dimensions.setUint32(0, width);
  dimensions.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const png = new Uint8Array(8 + 3 * 12 + header.length + idat.length);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(png.buffer);
  let offset = 8;
  const chunk = (type: string, bytes: Uint8Array) => {
    view.setUint32(offset, bytes.length);
    png.set(new TextEncoder().encode(type), offset + 4);
    png.set(bytes, offset + 8);
    view.setUint32(offset + 8 + bytes.length, crc32(png, offset + 4, offset + 8 + bytes.length));
    offset += 12 + bytes.length;
  };
  chunk('IHDR', header);
  chunk('IDAT', idat);
  chunk('IEND', new Uint8Array());
  return png;
}

export type RasterImage16 = {
  width: number;
  height: number;
  /** Straight, interleaved RGBA samples. */
  data: Uint16Array;
  colorSpace?: 'srgb' | 'display-p3';
};

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const displayP3 = Uint8Array.of(12, 13, 0, 1);

function checkDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width * height > 0x1fffffff) throw new Error('Invalid PNG dimensions');
}

export async function encodeRasterPng16({ width, height, data, colorSpace }: RasterImage16): Promise<Uint8Array> {
  checkDimensions(width, height);
  if (data.length !== width * height * 4) throw new Error('Invalid RGBA16 length');
  const stride = width * 8 + 1;
  let y = 0;
  const rows = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const count = Math.min(32, height - y);
      const block = new Uint8Array(count * stride);
      const view = new DataView(block.buffer);
      for (let r = 0; r < count; r++, y++) {
        const start = r * stride + 1;
        block[start - 1] = 1;
        for (let i = 0; i < width * 4; i++) view.setUint16(start + i * 2, data[y * width * 4 + i]);
        // Sub operates on bytes. Work backwards to keep the left pixel intact.
        for (let i = start + stride - 2; i >= start + 8; i--) block[i] -= block[i - 8];
      }
      controller.enqueue(block);
      if (y === height) controller.close();
    },
  });
  const idat = new Uint8Array(await new Response(rows.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([16, 6], 8);
  const chunks: [string, Uint8Array][] = [['IHDR', header]];
  if (colorSpace === 'display-p3') chunks.push(['cICP', displayP3]);
  chunks.push(['IDAT', idat], ['IEND', new Uint8Array()]);
  const png = new Uint8Array(chunks.reduce((n, [, part]) => n + part.length + 12, signature.length));
  png.set(signature);
  const output = new DataView(png.buffer);
  let pos = signature.length;
  for (const [name, part] of chunks) {
    output.setUint32(pos, part.length);
    png.set(new TextEncoder().encode(name), pos + 4);
    png.set(part, pos + 8);
    output.setUint32(pos + 8 + part.length, crc32(png, pos + 4, pos + 8 + part.length));
    pos += part.length + 12;
  }
  return png;
}

function paeth(a: number, b: number, c: number) {
  const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

export async function decodeRasterPng16(bytes: Uint8Array): Promise<{
  width: number; height: number; bitDepth: 8 | 16; colorSpace?: RasterImage16['colorSpace'];
  data16?: Uint16Array; data8?: Uint8Array;
}> {
  if (!signature.every((v, i) => bytes[i] === v)) throw new Error('Invalid PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let width = 0, height = 0, type = 0, channels = 0;
  let bitDepth: 8 | 16 = 8;
  let colorSpace: RasterImage16['colorSpace'] = 'srgb';
  let palette: Uint8Array | undefined, transparency: Uint8Array | undefined;
  const parts: Uint8Array[] = [];
  let ended = false;
  for (let pos = 8; pos < bytes.length;) {
    if (bytes.length - pos < 12) throw new Error('Truncated PNG chunk');
    const length = view.getUint32(pos);
    const end = pos + 8 + length;
    if (length > 0x7fffffff || end + 4 > bytes.length || crc32(bytes, pos + 4, end) !== view.getUint32(end))
      throw new Error('Invalid PNG chunk');
    const name = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const part = bytes.subarray(pos + 8, end);
    if (!width && name !== 'IHDR') throw new Error('Missing IHDR');
    if (name === 'IHDR') {
      if (width || length !== 13) throw new Error('Invalid IHDR');
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      checkDimensions(width, height);
      type = part[9];
      channels = [1, 0, 3, 1, 2, 0, 4][type];
      if (!channels || (part[8] !== 8 && part[8] !== 16) || (type === 3 && part[8] !== 8) ||
          part[10] || part[11] || part[12]) throw new Error('Unsupported PNG format');
      bitDepth = part[8];
    } else if (name === 'cICP') {
      if (length === 4 && displayP3.every((v, i) => part[i] === v)) colorSpace = 'display-p3';
    } else if (name === 'PLTE') palette = part;
    else if (name === 'tRNS') transparency = part;
    else if (name === 'IDAT') parts.push(part);
    else if (name === 'IEND') {
      if (length || end + 4 !== bytes.length) throw new Error('Invalid IEND');
      ended = true;
    } else if (!(bytes[pos + 4] & 32)) throw new Error('Unknown critical PNG chunk');
    pos = end + 4;
  }
  if (!ended || !parts.length) throw new Error('Incomplete PNG');
  const bpp = Math.max(1, Math.ceil(channels * bitDepth / 8));
  const stride = width * bpp + 1;
  const raw = new Uint8Array(stride * height);
  let index = 0, offset = 0;
  const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (index === parts.length) controller.close();
      else controller.enqueue(new Uint8Array(parts[index++]));
    },
  });
  const reader = compressed.pipeThrough(new DecompressionStream('deflate')).getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > raw.length) {
      await reader.cancel();
      throw new Error('Excess PNG data');
    }
    raw.set(value, offset);
    offset += value.length;
  }
  if (offset !== raw.length) throw new Error('Truncated PNG data');
  const data = bitDepth === 16 ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
  const samples = new DataView(raw.buffer);
  const step = bitDepth / 8;
  const sample = (i: number) => step === 2 ? samples.getUint16(i) : raw[i];
  const max = bitDepth === 16 ? 65535 : 255;
  const key = transparency && new DataView(transparency.buffer, transparency.byteOffset, transparency.length);
  for (let y = 0, dst = 0; y < height; y++) {
    const start = y * stride + 1, end = start + stride - 1;
    const filter = raw[start - 1];
    if (filter > 4) throw new Error('Invalid PNG filter');
    for (let i = start; filter && i < end; i++) {
      const a = i >= start + bpp ? raw[i - bpp] : 0;
      const b = y ? raw[i - stride] : 0;
      const c = y && i >= start + bpp ? raw[i - stride - bpp] : 0;
      raw[i] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c);
    }
    for (let i = start; i < end; i += bpp, dst += 4) {
      const r = sample(i);
      if (type === 3) {
        if (!palette || r * 3 + 3 > palette.length) throw new Error('Invalid PNG palette');
        data.set(palette.subarray(r * 3, r * 3 + 3), dst);
        data[dst + 3] = transparency?.[r] ?? max;
        continue;
      }
      const gray = type === 0 || type === 4;
      data[dst] = r;
      data[dst + 1] = gray ? r : sample(i + step);
      data[dst + 2] = gray ? r : sample(i + 2 * step);
      if (type === 4 || type === 6) data[dst + 3] = sample(i + bpp - step);
      else data[dst + 3] = key && key.getUint16(0) === r &&
        (gray || (key.getUint16(2) === data[dst + 1] && key.getUint16(4) === data[dst + 2])) ? 0 : max;
    }
  }
  return { width, height, bitDepth, colorSpace, ...(data instanceof Uint16Array ? { data16: data } : { data8: data }) };
}
