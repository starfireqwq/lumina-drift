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
