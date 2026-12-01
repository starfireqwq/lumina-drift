/**
 * 零外部伺服器離線 SDP 邀請碼／應答碼編解碼器（v1.5.7 Phase 2.5.2）
 *
 * - 支援在沒有任何外部信令伺服器時，透過複製貼上或 QR Code 完成 WebRTC DataChannel 直連握手
 * - 格式：`<PREFIX>:<base64url(version + flags + crc32 + payload)>`
 *   - `LD1O:` = 房主發出的 Offer 邀請碼
 *   - `LD1A:` = 成員回覆的 Answer 應答碼
 * - 先針對 DataChannel SDP 精簡冗餘行，再以 MessagePack + LZ4 壓縮，大幅縮短字串與 QR 密度
 */

import {
  compressTileBuffer,
  decompressTileBuffer,
  decodePacket,
  encodePacket,
} from '@atelier/shared';

export type OfflineSignalKind = 'offer' | 'answer';

export interface OfflineSignalPayload {
  kind: OfflineSignalKind;
  roomCode: string;
  peerId: string;
  displayName?: string;
  sdp: string;
  /** 可選：若未內嵌於 SDP 中，額外攜帶的 ICE Candidates */
  candidates?: Array<{
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
  }>;
  createdAt?: number;
}

export type OfflineSdpErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_FORMAT'
  | 'UNSUPPORTED_VERSION'
  | 'CHECKSUM_MISMATCH'
  | 'CORRUPT_PAYLOAD';

export class OfflineSdpCodecError extends Error {
  public readonly code: OfflineSdpErrorCode;
  constructor(code: OfflineSdpErrorCode, message: string) {
    super(message);
    this.name = 'OfflineSdpCodecError';
    this.code = code;
  }
}

const PREFIX_OFFER = 'LD1O:';
const PREFIX_ANSWER = 'LD1A:';
const CODEC_VERSION = 1;
const FLAG_LZ4 = 1;

// 標準 IEEE 802.3 CRC32（快速查表）
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const cleaned = str.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9\-_]+$/.test(cleaned)) {
    throw new OfflineSdpCodecError('INVALID_FORMAT', 'Invalid base64url characters');
  }
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const b64 = cleaned.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * 精簡 DataChannel SDP：去除空行與不需要的延伸屬性，保留所有連線必要欄位與 ICE candidates
 */
export function minifyDataChannelSdp(sdp: string): string {
  const lines = sdp.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // 略過僅供統計/媒體用的冗餘屬性（不影響 SCTP DataChannel）
    if (line.startsWith('a=extmap-allow-mixed')) continue;
    if (line.startsWith('a=msid-semantic:')) continue;
    kept.push(line);
  }
  return kept.join('\r\n') + '\r\n';
}

interface CompactWirePayload {
  k: 0 | 1; // 0=offer, 1=answer
  r: string;
  p: string;
  n?: string;
  s: string;
  c?: Array<[string, string | null, number | null]>;
  t?: number;
}

/**
 * 將離線 Offer/Answer 編碼為短邀請碼 / 應答碼（含壓縮與 CRC32 校驗）
 */
export function encodeOfflineSignal(payload: OfflineSignalPayload): string {
  const compact: CompactWirePayload = {
    k: payload.kind === 'offer' ? 0 : 1,
    r: payload.roomCode.trim().toUpperCase(),
    p: payload.peerId,
    s: minifyDataChannelSdp(payload.sdp),
    ...(payload.displayName ? { n: payload.displayName.slice(0, 32) } : {}),
    ...(payload.candidates && payload.candidates.length > 0
      ? {
          c: payload.candidates
            .filter((c) => typeof c.candidate === 'string' && c.candidate.length > 0)
            .map((c) => [c.candidate, c.sdpMid ?? null, c.sdpMLineIndex ?? null]),
        }
      : {}),
    ...(payload.createdAt ? { t: payload.createdAt } : {}),
  };

  const rawBytes = new Uint8Array(encodePacket(compact as any));
  let body: Uint8Array = rawBytes;
  let flags = 0;

  try {
    const compressed = compressTileBuffer(rawBytes, 'lz4');
    if (compressed.compression === 'lz4' && compressed.data.byteLength + 4 < rawBytes.byteLength) {
      // 前 4 bytes 記錄原始長度以便解壓縮
      const wrapped = new Uint8Array(4 + compressed.data.byteLength);
      const dv = new DataView(wrapped.buffer);
      dv.setUint32(0, rawBytes.byteLength, true);
      wrapped.set(compressed.data, 4);
      body = wrapped;
      flags = FLAG_LZ4;
    }
  } catch {
    // 壓縮失敗時安全回退未壓縮位元組
  }

  // Envelope: [version:1B][flags:1B][crc32:4B][body:...]
  const envelope = new Uint8Array(6 + body.byteLength);
  envelope[0] = CODEC_VERSION;
  envelope[1] = flags;
  const view = new DataView(envelope.buffer);
  view.setUint32(2, crc32(body), true);
  envelope.set(body, 6);

  const prefix = payload.kind === 'offer' ? PREFIX_OFFER : PREFIX_ANSWER;
  return `${prefix}${toBase64Url(envelope)}`;
}

/**
 * 解碼離線邀請碼 / 應答碼
 */
export function decodeOfflineSignal(
  rawInput: string,
  expectedKind?: OfflineSignalKind
): OfflineSignalPayload {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    throw new OfflineSdpCodecError('EMPTY_INPUT', 'Signal code is empty');
  }

  let kind: OfflineSignalKind;
  let encodedBody: string;
  if (trimmed.startsWith(PREFIX_OFFER)) {
    kind = 'offer';
    encodedBody = trimmed.slice(PREFIX_OFFER.length);
  } else if (trimmed.startsWith(PREFIX_ANSWER)) {
    kind = 'answer';
    encodedBody = trimmed.slice(PREFIX_ANSWER.length);
  } else {
    throw new OfflineSdpCodecError(
      'INVALID_FORMAT',
      'Code must start with LD1O: (offer) or LD1A: (answer)'
    );
  }

  if (expectedKind && kind !== expectedKind) {
    throw new OfflineSdpCodecError(
      'INVALID_FORMAT',
      `Expected ${expectedKind} code, got ${kind}`
    );
  }

  const envelope = fromBase64Url(encodedBody);
  if (envelope.byteLength < 7) {
    throw new OfflineSdpCodecError('CORRUPT_PAYLOAD', 'Envelope too short');
  }

  const version = envelope[0];
  if (version !== CODEC_VERSION) {
    throw new OfflineSdpCodecError('UNSUPPORTED_VERSION', `Unsupported codec version: ${version}`);
  }

  const flags = envelope[1];
  const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  const expectedCrc = view.getUint32(2, true);
  const body = envelope.subarray(6);
  const actualCrc = crc32(body);
  if (expectedCrc !== actualCrc) {
    throw new OfflineSdpCodecError('CHECKSUM_MISMATCH', 'Signal code checksum mismatch');
  }

  let msgpackBytes: Uint8Array;
  try {
    if ((flags & FLAG_LZ4) !== 0) {
      if (body.byteLength < 5) {
        throw new Error('Truncated LZ4 body');
      }
      const bdv = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const rawLen = bdv.getUint32(0, true);
      if (rawLen <= 0 || rawLen > 512 * 1024) {
        throw new Error('Invalid uncompressed length');
      }
      msgpackBytes = decompressTileBuffer(body.subarray(4), 'lz4', rawLen);
    } else {
      msgpackBytes = body;
    }
  } catch (err) {
    throw new OfflineSdpCodecError(
      'CORRUPT_PAYLOAD',
      `Failed to decompress signal payload: ${(err as Error)?.message ?? String(err)}`
    );
  }

  let decoded: CompactWirePayload;
  try {
    decoded = decodePacket(msgpackBytes) as unknown as CompactWirePayload;
  } catch (err) {
    throw new OfflineSdpCodecError(
      'CORRUPT_PAYLOAD',
      `Failed to decode signal payload: ${(err as Error)?.message ?? String(err)}`
    );
  }

  if (!decoded || typeof decoded.s !== 'string' || !decoded.s.includes('v=0') || typeof decoded.r !== 'string' || typeof decoded.p !== 'string') {
    throw new OfflineSdpCodecError('CORRUPT_PAYLOAD', 'Missing required SDP fields');
  }

  const wireKind: OfflineSignalKind = decoded.k === 0 ? 'offer' : 'answer';
  if (wireKind !== kind) {
    throw new OfflineSdpCodecError('CORRUPT_PAYLOAD', 'Signal kind mismatch');
  }

  return {
    kind,
    roomCode: decoded.r,
    peerId: decoded.p,
    ...(typeof decoded.n === 'string' ? { displayName: decoded.n } : {}),
    sdp: decoded.s,
    ...(Array.isArray(decoded.c)
      ? {
          candidates: decoded.c.map(([candidate, sdpMid, sdpMLineIndex]) => ({
            candidate,
            sdpMid,
            sdpMLineIndex,
          })),
        }
      : {}),
    ...(typeof decoded.t === 'number' ? { createdAt: decoded.t } : {}),
  };
}
