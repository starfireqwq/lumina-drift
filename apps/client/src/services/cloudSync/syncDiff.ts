import { isSafeSyncFileName } from './environmentGuard.ts';
import type { CloudSyncIndexEntry, CloudSyncIndexFile, CloudSyncStatus, LocalSyncStateRecord } from './types.ts';

const K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];

function rotate(x: number, n: number) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Fallback(data: Uint8Array): string {
  const state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
    0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const w = new Uint32Array(64);
  const input = new DataView(data.buffer, data.byteOffset, data.length);
  // Only copy the last partial block and padding, even for large projects.
  const remainder = data.length % 64;
  const tail = new Uint8Array(remainder < 56 ? 64 : 128);
  tail.set(data.subarray(data.length - remainder));
  tail[remainder] = 0x80;
  const padding = new DataView(tail.buffer);
  padding.setUint32(tail.length - 8, Math.floor(data.length / 0x20000000));
  padding.setUint32(tail.length - 4, data.length * 8);

  for (const view of [input, padding]) {
    for (let offset = 0; offset + 64 <= view.byteLength; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
      }
      let [a,b,c,d,e,f,g,h] = state;
      for (let i = 0; i < 64; i++) {
        const t1 = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25))
          + ((e & f) ^ (~e & g)) + K[i] + w[i];
        const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      state[0] += a; state[1] += b; state[2] += c; state[3] += d;
      state[4] += e; state[5] += f; state[6] += g; state[7] += h;
    }
  }
  return Array.from(state, word => word.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle?.digest) {
    try {
      const bytes = data.buffer instanceof ArrayBuffer
        ? new Uint8Array(data.buffer, data.byteOffset, data.length) : new Uint8Array(data);
      const digest = await subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { /* Some older implementations expose digest without SHA-256 support. */ }
  }
  return sha256Fallback(data);
}

type Snapshot = { hash?: string; modifiedAt: number };

export function computeSyncStatus({ local, remote, baseline }: {
  local?: Snapshot | null;
  remote?: Snapshot | null;
  baseline?: Pick<LocalSyncStateRecord, 'hash' | 'remoteModifiedAt'> | null;
}): CloudSyncStatus {
  if (!local) return remote ? 'remote-only' : 'synced';
  if (!remote) return 'local-only';
  if (local.hash && local.hash === remote.hash) return 'synced';
  // No local timestamp was recorded in the baseline. Never infer local equality from remote time.
  if (!baseline?.hash || !local.hash) return 'conflict';
  const localChanged = local.hash !== baseline.hash;
  if (!remote.hash && (!remote.modifiedAt || !baseline.remoteModifiedAt)) return 'conflict';
  const remoteChanged = remote.hash ? remote.hash !== baseline.hash : remote.modifiedAt !== baseline.remoteModifiedAt;
  if (localChanged) return remoteChanged ? 'conflict' : 'local-newer';
  return remoteChanged ? 'remote-newer' : 'synced';
}

function cleanStem(value: string, limit: number) {
  return value.replace(/[<>:"/\\|?*%\x00-\x1f\x7f-\x9f]/g, '_').replace(/\.{2,}/g, '_')
    .replace(/^[.\s]+/, '').slice(0, limit).replace(/[\ud800-\udbff]$/, '').replace(/[.\s]+$/, '');
}

export function buildProjectFileName(title: string, canvasId = ''): string {
  const stem = cleanStem(title, 173) || cleanStem(canvasId, 173) || 'Untitled';
  return (isSafeSyncFileName(stem + '.lumina') ? stem : '_' + stem.slice(0, 172)) + '.lumina';
}

export function buildConflictFileName(originalFileName: string, deviceId: string, timestampMs = Date.now()): string {
  if (!isSafeSyncFileName(originalFileName)) throw new Error('Unsafe sync filename');
  const date = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = String(date.getFullYear()).padStart(4, '0') + pad(date.getMonth() + 1) + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
  const device = deviceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'device';
  const dot = originalFileName.lastIndexOf('.');
  const ext = originalFileName.slice(dot);
  const suffix = '.conflict-' + stamp + '-' + device + ext;
  const base = originalFileName.slice(0, dot);
  const stem = ext === '.json' ? base.split('.conflict-')[0] : cleanStem(base, 180 - suffix.length) || 'Untitled';
  const result = stem + suffix;
  if (!isSafeSyncFileName(result)) throw new Error('Invalid conflict filename');
  return result;
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validatedIndex(input: CloudSyncIndexFile): CloudSyncIndexFile {
  const index: CloudSyncIndexFile = { version: 1, updatedAt: 0, items: {} };
  if (input?.version !== 1 || !validTime(input.updatedAt) || !input.items
    || typeof input.items !== 'object' || Array.isArray(input.items)) return index;
  index.updatedAt = input.updatedAt;
  for (const [name, item] of Object.entries(input.items)) {
    if (!isSafeSyncFileName(name) || !item || typeof item.hash !== 'string' || !item.hash.trim()
      || !validTime(item.modifiedAt)) continue;
    const entry: CloudSyncIndexEntry = { hash: item.hash, modifiedAt: item.modifiedAt };
    for (const key of ['etag', 'title', 'deviceId', 'canvasId'] as const) {
      if (typeof item[key] === 'string') entry[key] = item[key];
    }
    if (validTime(item.size)) entry.size = item.size;
    if (item.kind === 'project' || item.kind === 'bundle' || item.kind === 'index') entry.kind = item.kind;
    index.items[name] = entry;
  }
  return index;
}

export function parseSyncIndexJson(raw: string): CloudSyncIndexFile {
  try { return validatedIndex(JSON.parse(raw)); }
  catch { return { version: 1, updatedAt: 0, items: {} }; }
}

export function serializeSyncIndexJson(index: CloudSyncIndexFile): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(validatedIndex(index)));
}
