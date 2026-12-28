const LZ4_SIMD_WASM_BASE64 = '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';

interface TileWasmExports {
  memory: WebAssembly.Memory;
  getInputPtr(): number;
  getOutputPtr(): number;
  getInputCap(): number;
  getOutputCap(): number;
  lz4CompressFrame(length: number): number;
  lz4DecompressFrame(length: number, expected: number): number;
  filterRgbaSubSimd(length: number): number;
  unfilterRgbaSubSimd(length: number): number;
}

let wasmEnabled = true;
let wasmExports: TileWasmExports | null = null;
let initPromise: Promise<boolean> | null = null;

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  const { Buffer } = globalThis as typeof globalThis & {
    Buffer?: { from(value: string, encoding: 'base64'): Uint8Array };
  };
  return Buffer ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0);
}

export function initTileWasmSimd(): Promise<boolean> {
  return initPromise ??= (async () => {
    if (typeof WebAssembly === 'undefined') return false;
    const bytes = decodeBase64ToBytes(LZ4_SIMD_WASM_BASE64);
    if (!bytes.length) return false;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    wasmExports = instance.exports as unknown as TileWasmExports;
    return true;
  })().catch(() => false);
}

export function isTileWasmSimdReady(): boolean {
  return wasmEnabled && wasmExports !== null;
}

export function setTileWasmSimdEnabled(enabled: boolean): void {
  wasmEnabled = enabled;
}

void initTileWasmSimd().catch(() => false);

// Both tile encoders emit a single block with a fixed descriptor. Check its
// extent explicitly since the Zig decoder also returns op at an early EOF.
function isTileFrame(src: Uint8Array): boolean {
  if (src.length < 15 || src[5] !== 0x70) return false;
  if (!(src[4] === 0x40 && src[6] === 0xdf) && !(src[4] === 0x60 && src[6] === 0x73)) return false;
  const view = new DataView(src.buffer, src.byteOffset, src.length);
  return view.getUint32(0, true) === 0x184d2204
    && (view.getUint32(7, true) & 0x7fffffff) === src.length - 15
    && view.getUint32(src.length - 4, true) === 0;
}

type Operation = 'lz4CompressFrame' | 'lz4DecompressFrame' | 'filterRgbaSubSimd' | 'unfilterRgbaSubSimd';

function runCodec(op: Operation, src: Uint8Array, expected?: number, out?: Uint8Array): Uint8Array | null {
  const ex = wasmExports;
  if (!wasmEnabled || !ex) return null;
  try {
    const len = src.length;
    if (!len || len > ex.getInputCap()) return null;
    const cap = ex.getOutputCap();
    if (expected !== undefined && (!Number.isInteger(expected) || expected <= 0 || expected > cap)) return null;
    if (op === 'lz4DecompressFrame' && !isTileFrame(src)) return null;

    const input = ex.getInputPtr();
    const output = ex.getOutputPtr();
    let mem = new Uint8Array(ex.memory.buffer);
    mem.set(src, input);
    const n = ex[op](len, expected ?? 0);
    if (n <= 0 || n > cap || (expected !== undefined && n !== expected)) return null;
    if (mem.buffer !== ex.memory.buffer) mem = new Uint8Array(ex.memory.buffer);

    // Zig restores complete RGBA pixels only. Finish any partial pixel before
    // copying back, including when the caller reuses the input as destination.
    if (op === 'unfilterRgbaSubSimd') {
      for (let i = n - (n % 4); i < n; i++) mem[output + i] = mem[input + i] + mem[output + i - 4];
    }
    if (!out || out.length < n) return mem.slice(output, output + n);
    out.set(mem.subarray(output, output + n));
    return op === 'lz4DecompressFrame' && out.length > n ? out.subarray(0, n) : out;
  } catch {
    return null;
  }
}

export function wasmLz4CompressFrame(src: Uint8Array): Uint8Array | null {
  return runCodec('lz4CompressFrame', src);
}

export function wasmLz4DecompressFrame(src: Uint8Array, expectedLength: number, out?: Uint8Array): Uint8Array | null {
  return runCodec('lz4DecompressFrame', src, expectedLength, out);
}

export function wasmFilterRgbaSub(rgba: Uint8Array): Uint8Array | null {
  return rgba.length < 4096 ? null : runCodec('filterRgbaSubSimd', rgba, rgba.length);
}

export function wasmUnfilterRgbaSub(filtered: Uint8Array, dst: Uint8Array): Uint8Array | null {
  if (filtered.length < 4096 || dst.length < filtered.length) return null;
  return runCodec('unfilterRgbaSubSimd', filtered, filtered.length, dst);
}
