/**
 * Reads .asbrush / .asbrushpack JSON a piece at a time.
 *
 * A pack exported before images were shared repeats every grain in every brush: one real set is
 * 217 MB of JSON. Decoding that into one string (two bytes per character once any CJK name is in
 * it) and then parsing it needs close to 1 GB, which closes the app on an older tablet. Here the
 * file is read in chunks, each large data URL is keyed from its bytes, decoded only the first time
 * it is seen, and replaced by a short reference before JSON.parse ever sees the text.
 */
import {
  BRUSH_ASSET_MIN_LENGTH,
  BRUSH_ASSET_PREFIX,
  createBrushAssetHasher,
  resolveBrushFileAssets,
} from './brush-assets';

export interface BrushFileSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const DATA_PREFIX = [0x64, 0x61, 0x74, 0x61, 0x3a]; // "data:"
const DEFAULT_CHUNK = 4 * 1024 * 1024;

class EscapedImage extends Error {}

function startsData(buf: Uint8Array, at: number) {
  for (let i = 0; i < DATA_PREFIX.length; i += 1) if (buf[at + i] !== DATA_PREFIX[i]) return false;
  return true;
}

function concat(pieces: Uint8Array[], length: number) {
  if (pieces.length === 1) return pieces[0];
  const out = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

async function readShared(source: BrushFileSource, chunkSize: number) {
  const plain = new TextDecoder('utf-8');
  const ascii = new TextDecoder('utf-8');
  const parts: string[] = [];
  const images = new Map<string, string>();
  let carry: Uint8Array | null = null;
  let inImage = false;
  let previous = 0; // last byte emitted as plain text, for the escaped-quote check
  let pieces: Uint8Array[] = [];
  let hasher = createBrushAssetHasher();
  let imageLength = 0;

  const emitPlain = (buf: Uint8Array, from: number, to: number) => {
    if (to <= from) return;
    parts.push(plain.decode(buf.subarray(from, to), { stream: true }));
    previous = buf[to - 1];
  };
  const finishImage = () => {
    const bytes = concat(pieces, imageLength);
    if (imageLength < BRUSH_ASSET_MIN_LENGTH) {
      parts.push(`"${ascii.decode(bytes)}"`);
    } else {
      const key = hasher.key();
      // Only the first copy of an image is decoded; later copies cost a hash and nothing else.
      if (!images.has(key)) images.set(key, ascii.decode(bytes));
      parts.push(`"${BRUSH_ASSET_PREFIX}${key}"`);
    }
    previous = QUOTE;
    pieces = [];
    imageLength = 0;
  };

  for (let start = 0; start < source.size; start += chunkSize) {
    const last = start + chunkSize >= source.size;
    const chunk = await source.read(start, Math.min(source.size, start + chunkSize));
    let buf: Uint8Array = chunk;
    if (carry) {
      buf = new Uint8Array(carry.length + chunk.length);
      buf.set(carry);
      buf.set(chunk, carry.length);
      carry = null;
    }
    let pos = 0;
    while (pos < buf.length) {
      if (inImage) {
        const quote = buf.indexOf(QUOTE, pos);
        const end = quote < 0 ? buf.length : quote;
        const piece = buf.subarray(pos, end);
        // Base64 data URLs never hold a backslash; anything else is left to the plain parser.
        if (piece.indexOf(BACKSLASH) >= 0) throw new EscapedImage();
        hasher.bytes(piece);
        pieces.push(piece);
        imageLength += piece.length;
        if (quote < 0) break;
        inImage = false;
        finishImage();
        pos = quote + 1;
        continue;
      }
      const quote = buf.indexOf(QUOTE, pos);
      if (quote < 0) {
        emitPlain(buf, pos, buf.length);
        break;
      }
      if (quote + 1 + DATA_PREFIX.length > buf.length && !last) {
        // Too close to the end of the chunk to tell whether a data URL starts here.
        emitPlain(buf, pos, quote);
        carry = buf.slice(quote);
        break;
      }
      const before = quote > pos ? buf[quote - 1] : previous;
      if (before === BACKSLASH || !startsData(buf, quote + 1)) {
        emitPlain(buf, pos, quote + 1);
        pos = quote + 1;
        continue;
      }
      emitPlain(buf, pos, quote);
      inImage = true;
      hasher = createBrushAssetHasher();
      pos = quote + 1;
    }
  }
  if (inImage) throw new SyntaxError('Unterminated string in brush file');
  parts.push(plain.decode());
  return { text: parts.join(''), images };
}

/** Parses a brush file's JSON with every image held once, however often the file repeats it. */
export async function readBrushJson(source: BrushFileSource, chunkSize = DEFAULT_CHUNK): Promise<unknown> {
  let shared: Awaited<ReturnType<typeof readShared>>;
  try {
    shared = await readShared(source, chunkSize);
  } catch (error) {
    if (!(error instanceof EscapedImage)) throw error;
    const bytes = await source.read(0, source.size);
    return resolveBrushFileAssets(JSON.parse(new TextDecoder('utf-8').decode(bytes)));
  }
  return resolveBrushFileAssets(JSON.parse(shared.text), shared.images);
}

/** Wraps a File or Blob for readBrushJson. */
export function blobBrushFileSource(blob: Blob): BrushFileSource {
  return {
    size: blob.size,
    read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
  };
}
