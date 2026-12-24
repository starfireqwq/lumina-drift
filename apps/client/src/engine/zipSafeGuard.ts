import JSZip from 'jszip';
import { currentTranslations } from '../locales';
import { detectConstrainedDevice } from './gpuProfile';

export const DEFAULT_MAX_ZIP_ENTRIES = 10_000;
export const DEFAULT_MAX_SINGLE_FILE_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_BYTES_DESKTOP = Math.round(1.5 * 1024 * 1024 * 1024);
export const DEFAULT_MAX_TOTAL_BYTES_CONSTRAINED = 512 * 1024 * 1024;

export interface ZipSafetyOptions {
  maxEntries?: number;
  maxSingleFileBytes?: number;
  maxTotalBytes?: number;
}

export type ZipSafetyErrorCode = 'ZIP_SLIP' | 'ZIP_TOO_MANY_ENTRIES' | 'ZIP_FILE_TOO_LARGE' | 'ZIP_TOTAL_TOO_LARGE';

export class ZipSafetyError extends Error {
  constructor(readonly code: ZipSafetyErrorCode, message: string) {
    super(message);
    this.name = 'ZipSafetyError';
  }
}

export function assertSafeZipEntryPath(entryPath: string): void {
  const normalized = entryPath.replace(/\\/g, '/');
  if (!normalized || normalized.includes('\0') || normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) || normalized.split('/').includes('..')) {
    throw new ZipSafetyError('ZIP_SLIP', currentTranslations().alerts.zipSlipBlocked);
  }
}

type StreamedZipEntry = JSZip.JSZipObject & {
  _data?: { uncompressedSize?: number };
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
};

function checkByteLimits(size: number, previous: number, singleLimit: number, totalLimit: number): void {
  if (size > singleLimit) throw new ZipSafetyError('ZIP_FILE_TOO_LARGE', currentTranslations().alerts.zipFileTooLarge);
  if (previous + size > totalLimit) throw new ZipSafetyError('ZIP_TOTAL_TOO_LARGE', currentTranslations().alerts.zipTotalTooLarge);
}

function checkEntryCount(count: number, limit: number): void {
  if (count > limit) throw new ZipSafetyError('ZIP_TOO_MANY_ENTRIES', currentTranslations().alerts.zipTooManyEntries);
}

function declaredSize(entry: JSZip.JSZipObject): number {
  const size = (entry as StreamedZipEntry)._data?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 0;
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const chunkSize = 0x6000; // Multiple of three to avoid padding between chunks.
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return parts.join('');
}

export class ZipReadBudget {
  readonly maxSingleFileBytes: number;
  readonly maxTotalBytes: number;
  private bytesRead = 0;
  private pendingRead: Promise<void> = Promise.resolve();

  constructor(options: ZipSafetyOptions = {}) {
    this.maxSingleFileBytes = options.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
    this.maxTotalBytes = options.maxTotalBytes ?? (detectConstrainedDevice().isConstrained
      ? DEFAULT_MAX_TOTAL_BYTES_CONSTRAINED : DEFAULT_MAX_TOTAL_BYTES_DESKTOP);
  }

  get totalBytesRead(): number { return this.bytesRead; }

  readUint8Array(entry: JSZip.JSZipObject): Promise<Uint8Array<ArrayBuffer>> {
    const read = this.pendingRead.then(async () => {
      checkByteLimits(declaredSize(entry), this.bytesRead, this.maxSingleFileBytes, this.maxTotalBytes);
      const chunks: Uint8Array[] = [];
      let length = 0;
      await new Promise<void>((resolve, reject) => {
        // JSZip's async() accumulates the entire output before returning it.
        const stream = (entry as StreamedZipEntry).internalStream('uint8array');
        let stopped = false;
        stream.on('data', (chunk) => {
          if (stopped) return;
          try {
            checkByteLimits(length + chunk.byteLength, this.bytesRead, this.maxSingleFileBytes, this.maxTotalBytes);
            chunks.push(chunk);
            length += chunk.byteLength;
          } catch (error) {
            stopped = true;
            stream.pause();
            reject(error);
          }
        }).on('error', reject).on('end', resolve).resume();
      });
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      this.bytesRead += bytes.byteLength;
      return bytes;
    });
    this.pendingRead = read.then(() => {}, () => {});
    return read;
  }

  async readString(entry: JSZip.JSZipObject): Promise<string> {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await this.readUint8Array(entry));
  }

  async readBase64(entry: JSZip.JSZipObject): Promise<string> {
    return bytesToBase64(await this.readUint8Array(entry));
  }
}

export function inspectZipArchive(zip: JSZip, options: ZipSafetyOptions = {}): ZipReadBudget {
  const budget = new ZipReadBudget(options);
  const names = Object.keys(zip.files);
  checkEntryCount(names.length, options.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES);
  let total = 0;
  for (const name of names) {
    const entry = zip.files[name];
    assertSafeZipEntryPath(name);
    if (entry.unsafeOriginalName !== undefined) assertSafeZipEntryPath(entry.unsafeOriginalName);
    const size = declaredSize(entry);
    checkByteLimits(size, total, budget.maxSingleFileBytes, budget.maxTotalBytes);
    total += size;
  }
  return budget;
}

/** Where one file of the archive lies in its bytes */
interface ZipDirectoryEntry { name: string; flags: number; method: number; packed: number; size: number; start: number }

// JSZip normalizes names and merges duplicate entries before exposing zip.files.
// Validate the original directory and local names before handing it the archive.
function inspectZipHeaders(bytes: Uint8Array, options: ZipSafetyOptions): ZipDirectoryEntry[] {
  const entries: ZipDirectoryEntry[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  const matches = (at: number, sig: number) => at >= 0 && at + 4 <= bytes.length && u32(at) === sig;
  const invalid = () => new Error(currentTranslations().alerts.zipInvalidArchive);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const checkPath = (start: number, length: number) => assertSafeZipEntryPath(decoder.decode(bytes.subarray(start, start + length)));
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const budget = new ZipReadBudget(options);

  const minEnd = Math.max(0, bytes.length - 22 - 0xffff);
  // Match JSZip's last-signature lookup, then require a complete end record.
  let end = bytes.length - 4;
  for (; end >= minEnd && !matches(end, 0x06054b50); end--) { /* scan ZIP comment */ }
  if (end < minEnd || end + 22 > bytes.length || end + 22 + u16(end + 20) !== bytes.length) throw invalid();
  let count = u16(end + 10);
  let directorySize = u32(end + 12);
  let directoryOffset = u32(end + 16);
  if ([u16(end + 4), u16(end + 6), u16(end + 8), count].includes(0xffff) ||
      directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    const locator = end - 20;
    if (!matches(locator, 0x07064b50)) throw invalid();
    for (let at = bytes.length - 4; at > locator; at--) {
      if (matches(at, 0x07064b50)) throw invalid();
    }
    let zip64 = u64(locator + 8);
    if (zip64 > 0x7fffffff) throw invalid(); // JSZip reads ZIP64 offsets as signed 32-bit integers.
    if (!matches(zip64, 0x06064b50)) {
      zip64 = locator - 56;
      for (let at = bytes.length - 4; at > zip64; at--) {
        if (matches(at, 0x06064b50)) throw invalid();
      }
    }
    if (!matches(zip64, 0x06064b50) || zip64 + 56 > locator || zip64 + 12 + u64(zip64 + 4) !== locator) throw invalid();
    count = u64(zip64 + 32);
    directorySize = u64(zip64 + 40);
    directoryOffset = u64(zip64 + 48);
    end = zip64;
  }
  checkEntryCount(count, maxEntries);
  const start = end - directorySize;
  const prefix = start - directoryOffset;
  if (start < 0 || prefix < 0) throw invalid();

  let seen = 0;
  let total = 0;
  let cursor = start;
  for (; cursor < end && matches(cursor, 0x02014b50); seen++) {
    checkEntryCount(seen + 1, maxEntries);
    if (cursor + 46 > end) throw invalid();
    const nameLength = u16(cursor + 28);
    const extraStart = cursor + 46 + nameLength;
    const extraEnd = extraStart + u16(cursor + 30);
    const next = extraEnd + u16(cursor + 32);
    if (next > end) throw invalid();
    checkPath(cursor + 46, nameLength);

    let size = u32(cursor + 24);
    let packed = u32(cursor + 20);
    let localOffset = u32(cursor + 42);
    const zip64Size = size === 0xffffffff;
    const zip64Packed = packed === 0xffffffff;
    const zip64Offset = localOffset === 0xffffffff;
    for (let extra = extraStart; extra + 4 <= extraEnd;) {
      const id = u16(extra);
      const length = u16(extra + 2);
      const payload = extra + 4;
      extra = payload + length;
      if (extra > extraEnd) throw invalid();
      if (id === 0x7075 && length >= 5 && bytes[payload] === 1) checkPath(payload + 5, length - 5);
      if (id === 1 && (zip64Size || zip64Packed || zip64Offset)) {
        const packedField = payload + (zip64Size ? 8 : 0);
        const offsetField = packedField + (zip64Packed ? 8 : 0);
        if ((zip64Offset ? offsetField : zip64Packed ? packedField : payload) + 8 > extra) throw invalid();
        if (zip64Size) size = u64(payload);
        if (zip64Packed) packed = u64(packedField);
        if (zip64Offset) localOffset = u64(offsetField);
      }
    }
    checkByteLimits(size, total, budget.maxSingleFileBytes, budget.maxTotalBytes);
    total += size;

    const local = prefix + localOffset;
    if (local + 30 > start || !matches(local, 0x04034b50)) throw invalid();
    const localNameLength = u16(local + 26);
    const dataStart = local + 30 + localNameLength + u16(local + 28);
    if (dataStart > start) throw invalid();
    checkPath(local + 30, localNameLength);
    entries.push({
      name: decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)),
      flags: u16(cursor + 8), method: u16(cursor + 10), packed, size, start: dataStart,
    });
    cursor = next;
  }
  if (seen !== count || (cursor !== end && !(matches(cursor, 0x05054b50) && cursor + 6 <= end &&
      cursor + 6 + u16(cursor + 4) === end))) throw invalid();
  return entries;
}

/**
 * A `.lumina` archive read in place: opening it only reads the directory, and a file's bytes are looked
 * up (stored files, which layers are) or inflated when they are asked for. The same limits as
 * loadSafeZipArchive apply. Archives this browser cannot inflate go through JSZip.
 */
export class ZipInPlace {
  private readonly entries: Map<string, ZipDirectoryEntry>;
  private readonly budget: ZipReadBudget;
  private bytesRead = 0;
  private slow: Promise<{ zip: JSZip; budget: ZipReadBudget }> | null = null;

  constructor(private readonly bytes: Uint8Array, private readonly options: ZipSafetyOptions = {}) {
    this.budget = new ZipReadBudget(options);
    this.entries = new Map(inspectZipHeaders(bytes, options).filter((entry) => !entry.name.endsWith('/')).map((entry) => [entry.name, entry]));
  }

  get names(): string[] { return [...this.entries.keys()]; }

  has(name: string): boolean { return this.entries.has(name); }

  /** A file's bytes: a view of the archive when it is stored, so copy what has to outlive it */
  async read(name: string): Promise<Uint8Array> {
    const entry = this.entries.get(name);
    if (!entry || entry.flags & 1 || (entry.method === 0 && entry.packed !== entry.size) ||
        entry.start + entry.packed > this.bytes.length) throw new Error(currentTranslations().alerts.zipInvalidArchive);
    const packed = this.bytes.subarray(entry.start, entry.start + entry.packed);
    const plain = entry.method === 0 ? packed : await this.inflate(entry, packed);
    this.count(plain.byteLength);
    return plain;
  }

  async readString(name: string): Promise<string> {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await this.read(name));
  }

  async readBase64(name: string): Promise<string> {
    return bytesToBase64(await this.read(name));
  }

  private count(size: number) {
    checkByteLimits(size, this.bytesRead, this.budget.maxSingleFileBytes, this.budget.maxTotalBytes);
    this.bytesRead += size;
  }

  private async inflate(entry: ZipDirectoryEntry, packed: Uint8Array): Promise<Uint8Array> {
    let stream: DecompressionStream | null = null;
    try {
      if (entry.method === 8) stream = new DecompressionStream('deflate-raw');
    } catch { /* an older browser */ }
    if (!stream) {
      const { zip, budget } = await (this.slow ??= JSZip.loadAsync(this.bytes).then((loaded) => ({ zip: loaded, budget: inspectZipArchive(loaded, this.options) })));
      const file = zip.file(entry.name);
      if (!file) throw new Error(currentTranslations().alerts.zipInvalidArchive);
      return budget.readUint8Array(file);
    }
    const writer = stream.writable.getWriter();
    // A damaged file is reported by the reader below
    writer.write(packed as Uint8Array<ArrayBuffer>).then(() => writer.close()).catch(() => {});
    const reader = stream.readable.getReader();
    // What the directory says is only a claim: never keep more than that, and never more than the limits
    const out = new Uint8Array(entry.size);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      checkByteLimits(length + value.byteLength, this.bytesRead, this.budget.maxSingleFileBytes, this.budget.maxTotalBytes);
      if (length + value.byteLength > out.length) {
        void reader.cancel().catch(() => {});
        throw new Error(currentTranslations().alerts.zipInvalidArchive);
      }
      out.set(value, length);
      length += value.byteLength;
    }
    if (length !== entry.size) throw new Error(currentTranslations().alerts.zipInvalidArchive);
    return out;
  }
}

/**
 * Text for JSZip to pack. Given a string it encodes 16,384 characters at a time, and an emoji
 * lying across two such pieces is stored as two broken characters.
 */
export const zipText = (text: string): Uint8Array => new TextEncoder().encode(text);

export async function loadSafeZipArchive(
  input: Blob | ArrayBuffer | Uint8Array,
  options: ZipSafetyOptions = {},
): Promise<{ zip: JSZip; budget: ZipReadBudget }> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input instanceof ArrayBuffer ? input : await input.arrayBuffer());
  inspectZipHeaders(bytes, options);
  const zip = await JSZip.loadAsync(bytes);
  return { zip, budget: inspectZipArchive(zip, options) };
}
