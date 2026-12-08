export class BplistError extends Error {
  constructor(
    readonly code: 'INVALID_MAGIC' | 'TRUNCATED' | 'INVALID_TRAILER' | 'INVALID_OFFSET'
      | 'UNSUPPORTED_MARKER' | 'LIMIT_EXCEEDED' | 'CIRCULAR_REF' | 'INVALID_ARCHIVER',
    message: string,
  ) {
    super(message);
    this.name = 'BplistError';
  }
}

export interface BplistUid {
  readonly $uid: number;
}

export function isBplistUid(value: unknown): value is BplistUid {
  if (!isDictionary(value) || !Object.hasOwn(value, '$uid')) return false;
  return typeof value.$uid === 'number' && Number.isSafeInteger(value.$uid) && value.$uid >= 0;
}

function isDictionary(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function checkedLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BplistError('LIMIT_EXCEEDED', 'Invalid binary plist limit.');
  }
  return value;
}

interface DecodedNode {
  value: unknown;
  height: number;
}

// Cache subtree heights too, so a shared reference cannot bypass the depth limit.
function boundedGraph<Key>(
  maxDepth: number | undefined,
  decode: (key: Key, child: (key: Key) => unknown) => unknown,
): (key: Key) => unknown {
  const limit = Math.min(checkedLimit(maxDepth, 64), 512);
  const active = new Set<Key>();
  const memo = new Map<Key, DecodedNode>();
  function checkDepth(depth: number): void {
    if (depth > limit) throw new BplistError('LIMIT_EXCEEDED', 'Binary plist nesting limit exceeded.');
  }
  function visit(key: Key, depth: number): DecodedNode {
    checkDepth(depth);
    if (active.has(key)) throw new BplistError('CIRCULAR_REF', 'Circular binary plist reference.');
    const cached = memo.get(key);
    if (cached) {
      checkDepth(depth + cached.height);
      return cached;
    }
    active.add(key);
    try {
      let height = 0;
      const value = decode(key, (childKey) => {
        const child = visit(childKey, depth + 1);
        height = Math.max(height, child.height + 1);
        return child.value;
      });
      const node = { value, height };
      memo.set(key, node);
      return node;
    } finally {
      active.delete(key);
    }
  }
  return (key) => visit(key, 0).value;
}

const HEADER = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74, 0x30, 0x30];
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

export function parseBplist(
  bytes: Uint8Array,
  options?: { maxObjects?: number; maxDepth?: number; maxStringBytes?: number },
): unknown {
  const maxObjects = checkedLimit(options?.maxObjects, 200_000);
  const maxStringBytes = checkedLimit(options?.maxStringBytes, 16 * 1024 * 1024);
  if (bytes.length < HEADER.length) throw new BplistError('TRUNCATED', 'Incomplete binary plist header.');
  if (HEADER.some((byte, i) => bytes[i] !== byte)) throw new BplistError('INVALID_MAGIC', 'Expected bplist00.');
  if (bytes.length < HEADER.length + 32) throw new BplistError('TRUNCATED', 'Missing binary plist trailer.');

  const trailer = bytes.length - 32;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offsetSize = bytes[trailer + 6];
  const refSize = bytes[trailer + 7];
  if (![1, 2, 4, 8].includes(offsetSize) || ![1, 2, 4, 8].includes(refSize)) {
    throw new BplistError('INVALID_TRAILER', 'Invalid binary plist offset or reference width.');
  }

  function readInteger(start: number, width: number, signed = false): number {
    if (width === 1) return bytes[start];
    if (width === 2) return view.getUint16(start);
    if (width === 4) return view.getUint32(start);
    let value = signed ? view.getBigInt64(start) : view.getBigUint64(start);
    for (let i = 8; i < width; i++) value = (value << 8n) | BigInt(bytes[start + i]);
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new BplistError('LIMIT_EXCEEDED', 'Binary plist integer exceeds safe precision.');
    return number;
  }

  const count = readInteger(trailer + 8, 8);
  const top = readInteger(trailer + 16, 8);
  const table = readInteger(trailer + 24, 8);
  if (count === 0 || top >= count || table < HEADER.length || table > trailer
    || count > Math.floor((trailer - table) / offsetSize)) {
    throw new BplistError('INVALID_TRAILER', 'Invalid binary plist object table.');
  }
  if (count > maxObjects) throw new BplistError('LIMIT_EXCEEDED', 'Too many binary plist objects.');

  const offsets = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const offset = readInteger(table + i * offsetSize, offsetSize);
    if (offset < HEADER.length || offset >= table) {
      throw new BplistError('INVALID_OFFSET', 'Binary plist object offset is outside the object table.');
    }
    offsets[i] = offset;
  }
  const orderedOffsets = offsets.slice().sort();
  const ends = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const end = i + 1 < count ? orderedOffsets[i + 1] : table;
    if (end <= orderedOffsets[i]) throw new BplistError('INVALID_OFFSET', 'Duplicate binary plist object offset.');
    ends.set(orderedOffsets[i], end);
  }

  const ascii = new TextDecoder('utf-8', { ignoreBOM: true });
  const utf16 = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true });
  let remainingRefs = Math.min(Number.MAX_SAFE_INTEGER, maxObjects * 16);
  const parseObject = boundedGraph<number>(options?.maxDepth, (index, child) => {
    const start = offsets[index];
    const end = ends.get(start)!;
    let position = start;
    function take(length: number): number {
      if (length > end - position) throw new BplistError('TRUNCATED', 'Incomplete binary plist object payload.');
      const offset = position;
      position += length;
      return offset;
    }
    function unsupported(): never {
      throw new BplistError('UNSUPPORTED_MARKER', 'Unsupported binary plist object marker.');
    }
    function readCount(inline: number): number {
      if (inline !== 15) return inline;
      const marker = bytes[take(1)];
      if (marker < 0x10 || marker > 0x14) return unsupported();
      const width = 2 ** (marker & 15);
      return readInteger(take(width), width);
    }
    function readReferences(length: number): number {
      if (length > remainingRefs) throw new BplistError('LIMIT_EXCEEDED', 'Too many binary plist references.');
      remainingRefs -= length;
      return take(length * refSize);
    }
    function readReference(at: number): unknown {
      const index = readInteger(at, refSize);
      if (index >= count) throw new BplistError('INVALID_OFFSET', 'Invalid binary plist object reference.');
      return child(index);
    }

    const marker = bytes[take(1)];
    const info = marker & 15;
    switch (marker >> 4) {
      case 0:
        if (marker === 0x00) return null;
        if (marker === 0x08) return false;
        if (marker === 0x09) return true;
        return unsupported();
      case 1: {
        if (info > 4) return unsupported();
        const width = 2 ** info;
        return readInteger(take(width), width, width >= 8);
      }
      case 2:
        if (info === 2) return view.getFloat32(take(4));
        if (info === 3) return view.getFloat64(take(8));
        return unsupported();
      case 3:
        if (marker !== 0x33) return unsupported();
        return new Date(APPLE_EPOCH_MS + view.getFloat64(take(8)) * 1000);
      case 4: {
        const length = readCount(info);
        const at = take(length);
        return bytes.subarray(at, at + length);
      }
      case 5:
      case 6: {
        const wide = (marker >> 4) === 6;
        const length = readCount(info) * (wide ? 2 : 1);
        if (length > maxStringBytes) throw new BplistError('LIMIT_EXCEEDED', 'Binary plist string is too large.');
        const at = take(length);
        const data = bytes.subarray(at, at + length);
        if (!wide && data.some((byte) => byte > 0x7f)) {
          throw new BplistError('UNSUPPORTED_MARKER', 'Invalid binary plist ASCII string.');
        }
        try {
          return (wide ? utf16 : ascii).decode(data);
        } catch {
          throw new BplistError('UNSUPPORTED_MARKER', 'Invalid binary plist UTF-16 string.');
        }
      }
      case 8: {
        const width = info + 1;
        const at = take(width);
        let uid = 0;
        for (let i = 0; i < width; i++) uid = uid * 256 + bytes[at + i];
        if (!Number.isSafeInteger(uid)) throw new BplistError('LIMIT_EXCEEDED', 'Binary plist UID exceeds safe precision.');
        return { $uid: uid } satisfies BplistUid;
      }
      case 0xa:
      case 0xc: {
        const length = readCount(info);
        const at = readReferences(length);
        const values: unknown[] = [];
        for (let i = 0; i < length; i++) values.push(readReference(at + i * refSize));
        return (marker >> 4) === 0xc ? new Set(values) : values;
      }
      case 0xd: {
        const length = readCount(info);
        const at = readReferences(length * 2);
        const dict: Record<string, unknown> = Object.create(null);
        for (let i = 0; i < length; i++) {
          const key = readReference(at + i * refSize);
          if (typeof key !== 'string') return unsupported();
          dict[key] = readReference(at + (i + length) * refSize);
        }
        return dict;
      }
      default:
        return unsupported();
    }
  });
  return parseObject(top);
}

function invalidArchiver(message: string): never {
  throw new BplistError('INVALID_ARCHIVER', message);
}

export function resolveKeyedArchive(root: unknown, options?: { maxDepth?: number }): unknown {
  if (!isDictionary(root) || root.$archiver !== 'NSKeyedArchiver'
    || !Array.isArray(root.$objects) || !isDictionary(root.$top) || !isBplistUid(root.$top.root)) {
    return invalidArchiver('Expected an NSKeyedArchiver root and object table.');
  }
  const objects: unknown[] = root.$objects;
  // Canonical UID tokens ensure every reference to the same archived object shares its result.
  const uids = new Map<number, BplistUid>();
  function uidKey(index: number): BplistUid {
    let key = uids.get(index);
    if (!key) {
      if (index >= objects.length || !Object.hasOwn(objects, index)) {
        return invalidArchiver('NSKeyedArchiver UID is outside the object table.');
      }
      key = { $uid: index };
      uids.set(index, key);
    }
    return key;
  }
  function objectKey(value: unknown): unknown {
    return isBplistUid(value) ? uidKey(value.$uid) : value;
  }
  let remainingMembers = 3_200_000;
  function countMembers(count: number): void {
    if (count > remainingMembers) {
      throw new BplistError('LIMIT_EXCEEDED', 'Too many resolved NSKeyedArchiver collection members.');
    }
    remainingMembers -= count;
  }
  const resolve = boundedGraph<unknown>(options?.maxDepth, (value, child) => {
    const read = (entry: unknown) => child(objectKey(entry));
    if (isBplistUid(value)) return read(objects[value.$uid]);
    if (Array.isArray(value)) {
      countMembers(value.length);
      return value.map(read);
    }
    if (value instanceof Set) {
      countMembers(value.size);
      return new Set(Array.from(value, read));
    }
    if (!isDictionary(value)) return value === '$null' ? null : value;

    let className: string | undefined;
    if (Object.hasOwn(value, '$class')) {
      const descriptor = read(value.$class);
      if (!isDictionary(descriptor) || typeof descriptor.$classname !== 'string') {
        return invalidArchiver('Invalid NSKeyedArchiver class descriptor.');
      }
      className = descriptor.$classname;
    }
    if (Object.hasOwn(value, 'NS.string')) {
      const string = read(value['NS.string']);
      return typeof string === 'string' ? string : invalidArchiver('Invalid archived string.');
    }
    if (Object.hasOwn(value, 'NS.data')) {
      const data = read(value['NS.data']);
      if (!(data instanceof Uint8Array)) return invalidArchiver('Invalid archived data.');
      if (!className) return data;
      return Object.defineProperty(data.subarray(), '__class', { value: className });
    }
    const result: Record<string, unknown> = Object.create(null);
    if (Object.hasOwn(value, 'NS.objects') || Object.hasOwn(value, 'NS.keys')) {
      const members = read(value['NS.objects']);
      if (!Array.isArray(members) && !(members instanceof Set)) return invalidArchiver('Invalid archived collection.');
      countMembers(Array.isArray(members) ? members.length : members.size);
      const items: unknown[] = Array.isArray(members) ? members : [...members];
      if (!Object.hasOwn(value, 'NS.keys')) {
        if (!className) return items;
        return Object.defineProperty(items.slice(), '__class', { value: className });
      }
      const keys = read(value['NS.keys']);
      if (!Array.isArray(keys) || keys.length !== items.length) return invalidArchiver('Invalid archived dictionary.');
      for (let i = 0; i < keys.length; i++) {
        const key: unknown = keys[i];
        if (typeof key !== 'string') return invalidArchiver('Invalid archived dictionary key.');
        result[key] = items[i];
      }
    } else {
      const entries = Object.entries(value);
      countMembers(entries.length);
      for (const [key, entry] of entries) {
        if (key !== '$class') result[key] = read(entry);
      }
    }
    if (className !== undefined) result.__class = className;
    return result;
  });
  return resolve(uidKey(root.$top.root.$uid));
}
