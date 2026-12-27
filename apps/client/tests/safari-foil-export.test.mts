import assert from 'node:assert/strict';
import test from 'node:test';
import { FoilCard } from '../src/engine/foilCard.ts';
import {
  getFoilExportFormatAvailability, replaceReadyFoilExport, resolveDefaultFoilExportFormat,
} from '../src/engine/foilMotionExport.ts';
import {
  buildVideoRecorderCandidates, buildWebCodecsCandidates, isSafariWebKit, isVideoContainerLikelySupported,
} from '../src/engine/videoExport.ts';

const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';

test('Safari and iOS WebKit include mobile wrappers but exclude desktop alternatives', () => {
  assert.ok(isSafariWebKit(safari, 'Apple Computer, Inc.'));
  for (const device of ['iPhone', 'iPad', 'Macintosh']) {
    for (const browser of ['Version/18.0', 'CriOS/130', 'FxiOS/130', 'EdgiOS/130']) {
      assert.ok(isSafariWebKit('Mozilla/5.0 (' + device + ') AppleWebKit/605.1.15 ' + browser + ' Mobile/15E148 Safari/604.1', ''));
    }
  }
  for (const browser of ['Chrome/130 Safari/537.36', 'Chrome/130 Safari/537.36 Edg/130', 'Firefox/130']) {
    assert.equal(isSafariWebKit('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 ' + browser, ''), false);
  }
  assert.equal(isSafariWebKit('Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/130', ''), false);
});

test('Safari rejects WebM even with WebCodecs and resolves stale preferences safely', () => {
  const env = { userAgent: safari, vendor: 'Apple Computer, Inc.', webCodecs: true };
  const formats = getFoilExportFormatAvailability(env);
  assert.deepEqual(formats.webm, { supported: false, reason: 'safari-no-webm' });
  for (const id of ['mp4', 'gif', 'apng'] as const) {
    assert.ok(formats[id].supported);
    assert.equal(resolveDefaultFoilExportFormat(id, formats), id);
  }
  assert.equal(resolveDefaultFoilExportFormat('webm', formats), 'mp4');
  assert.ok(isVideoContainerLikelySupported('mp4', { ...env, webCodecs: false, isTypeSupported: (m) => m === 'video/mp4' }));
  assert.equal(resolveDefaultFoilExportFormat('mp4', getFoilExportFormatAvailability({ ...env, webCodecs: false })), 'gif');
  assert.ok(isVideoContainerLikelySupported('webm', { userAgent: 'Chrome/130', webCodecs: true }));
});

test('AVC profiles and MP4 recorder MIME types cover stepped resolutions', () => {
  const codecs = buildWebCodecsCandidates(3840, 2160, 'mp4', '4k');
  for (const profile of ['avc1.64002a', 'avc1.4d4028', 'avc1.42E028', 'avc1.42E01F']) {
    assert.ok(codecs.some((c) => c.width === 1920 && c.webCodecsCodec === profile));
  }
  assert.ok(codecs.some((c) => c.width === 3840 && c.webCodecsCodec === 'avc1.4d4033'));
  for (const type of ['video/mp4;codecs=avc1', 'video/mp4;codecs=avc1.42E01E', 'video/mp4']) {
    const candidates = buildVideoRecorderCandidates(3840, 2160, 'mp4', '4k', (mime) => mime === type);
    assert.deepEqual(candidates.map((c) => [c.width, c.height]), [[3840, 2160], [2560, 1440], [1920, 1080]]);
  }
});

test('without WebGL the tilted card paints source pixels on transparent output', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const contexts: string[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext(kind: string) { contexts.push(kind); return null; } }),
  } });
  try {
    const card = new FoilCard();
    const pixels = new Uint32Array(32 * 32);
    const source = { width: 32, height: 32, pixels: new Uint32Array(1024).fill(0xffcc8811) };
    let matrix = [1, 0, 0, 1, 0, 0];
    // Rasterize source samples through the actual affine transform used by the fallback.
    const ctx = {
      save() {}, restore() {}, clearRect() { pixels.fill(0); },
      transform(...values: number[]) { matrix = values; },
      drawImage(image: typeof source, left: number, top: number, w: number, h: number) {
        const [a, b, c, d, e, f] = matrix;
        for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
          const u = left + (x + 0.5) * w / image.width, v = top + (y + 0.5) * h / image.height;
          const i = Math.floor(a * u + c * v + e), j = Math.floor(b * u + d * v + f);
          if (i >= 0 && i < 32 && j >= 0 && j < 32) pixels[j * 32 + i] = image.pixels[y * image.width + x];
        }
      },
    };
    const out = { width: 32, height: 32, getContext: () => ctx };
    card.draw(source as unknown as HTMLCanvasElement, { x: 1, y: 0.7, shineOnly: false, background: null }, out as unknown as HTMLCanvasElement);
    assert.deepEqual(contexts, ['webgl', 'webgl2']);
    assert.ok(Math.abs(matrix[1]) > 0.01);
    assert.equal(pixels[16 * 32 + 16], 0xffcc8811);
    assert.equal(pixels[0], 0);
    card.close();
    card.close();
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('WebGL2 downsizes both buffers, flushes before reading and recovers from context loss', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const events: string[] = [];
  let lost = false;
  const gl = {
    getParameter: () => 4096, getProgramParameter: () => true, getAttribLocation: () => 0,
    createProgram: () => ({}), createShader: () => ({}), createBuffer: () => ({}), createTexture: () => ({}),
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, useProgram() {},
    bindBuffer() {}, enableVertexAttribArray() {}, vertexAttribPointer() {}, bindTexture() {},
    texParameteri() {}, pixelStorei() {}, viewport() {}, clearColor() {}, clear() {}, bufferData() {},
    texImage2D(...args: unknown[]) {
      const texture = args.at(-1) as HTMLCanvasElement;
      events.push('upload ' + texture.width + 'x' + texture.height);
    },
    drawArrays() { events.push('draw'); }, flush() { events.push('flush'); },
    isContextLost: () => lost, getError: () => 0, NO_ERROR: 0, getExtension: () => null,
  };
  const surface = {
    width: 0, height: 0,
    getContext(kind: string, options: WebGLContextAttributes) {
      events.push(kind + ' ' + options.preserveDrawingBuffer);
      return kind === 'webgl2' ? gl : null;
    },
  };
  const scaled = { width: 0, height: 0, getContext: () => ({ clearRect() {}, drawImage() {} }) };
  const pool = [surface, scaled];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => pool.shift() } });
  try {
    const card = new FoilCard();
    const image = { width: 8192, height: 4096 } as HTMLCanvasElement;
    const ctx = {
      save() {}, restore() {}, clearRect() {}, transform() { events.push('affine'); },
      drawImage(input: unknown) { events.push(input === surface ? 'surface' : 'source'); },
    };
    const out = { width: 6000, height: 3000, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const look = { x: 0.2, y: 0.5, shineOnly: false, background: null };
    card.draw(image, look, out);
    assert.deepEqual(events, ['webgl true', 'webgl2 true', 'upload 4096x2048', 'draw', 'flush', 'surface']);
    assert.deepEqual([surface.width, surface.height, out.width, out.height], [4096, 2048, 6000, 3000]);
    lost = true;
    card.draw(image, look, out);
    assert.deepEqual(events.slice(-2), ['affine', 'source']);
    card.close();
    assert.deepEqual([surface.width, surface.height, scaled.width, scaled.height], [0, 0, 0, 0]);
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('ready URL stays valid until replacement or unmount', async () => {
  const blob = new Blob(['video'], { type: 'video/mp4;codecs=avc1' });
  const first = replaceReadyFoilExport(null, { blob, filename: 'first.mp4' })!;
  assert.equal(first.sizeBytes, 5);
  assert.equal(first.mimeType, 'video/mp4');
  assert.equal(await (await fetch(first.url)).text(), 'video');
  const next = replaceReadyFoilExport(first, { blob, filename: 'next.mp4' })!;
  await assert.rejects(fetch(first.url));
  assert.equal(await (await fetch(next.url)).text(), 'video');
  assert.equal(replaceReadyFoilExport(next, null), null);
  await assert.rejects(fetch(next.url));
});
