/**
 * WebRTC DataChannel 64 KB 分片重組器 ＋ LZ4 壓縮 ＋ bufferedAmountLowThreshold 背壓流控
 * （v1.5.7 Phase 2.5.3）
 *
 * 突破既有 240 KB 單包上限與 JSON 位元組膨脹問題：
 * - MessagePack 二進位序列化 + LZ4 壓縮（自動於壓縮無效益時回退 raw）
 * - 每片上限 64 KB（24B Header + 最大 60 KB Payload），相容所有行動端 WebView / Chrome / Safari SCTP 限制
 * - 亂序重組、重複分片冪等忽略、殘缺封包逾時 GC、即時進度回呼
 * - 以 `bufferedAmountLowThreshold` 與高水位背壓控制，防止大畫布初始同步撐爆 DataChannel 緩衝區
 */

import {
  compressTileBuffer,
  decompressTileBuffer,
  decodePacket,
  encodePacket,
} from '@atelier/shared';

export const P2P_CHUNK_HEADER_BYTES = 24;
/** 單片 payload 上限 60 KB，連同 24B header 嚴格 <= 64 KB */
export const P2P_CHUNK_PAYLOAD_BYTES = 60 * 1024;
export const P2P_MAX_WIRE_CHUNK_BYTES = P2P_CHUNK_HEADER_BYTES + P2P_CHUNK_PAYLOAD_BYTES;

/** 背壓控制預設參數 */
export const P2P_DEFAULT_LOW_THRESHOLD_BYTES = 64 * 1024;
export const P2P_DEFAULT_HIGH_WATER_BYTES = 256 * 1024;

const CHUNK_MAGIC_0 = 0x4c; // 'L'
const CHUNK_MAGIC_1 = 0x44; // 'D'
const CHUNK_MAGIC_2 = 0x50; // 'P'
const CHUNK_MAGIC_3 = 0x32; // '2'
const CHUNK_VERSION = 1;
const FLAG_LZ4 = 1;

export interface ChunkSendResult {
  chunksSent: number;
  wireBytesSent: number;
  rawBytes: number;
  compressedBytes: number;
  usedLz4: boolean;
  backpressureWaits: number;
}

export interface ChunkedSendChannel {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: any): void;
  addEventListener?(type: string, listener: (...args: any[]) => void, opts?: any): void;
  removeEventListener?(type: string, listener: (...args: any[]) => void): void;
  onbufferedamountlow?: ((...args: any[]) => any) | null;
}

export interface ChunkProgressEvent {
  messageId: number;
  receivedChunks: number;
  totalChunks: number;
  ratio: number;
}

export interface ReassembledMessage<T = unknown> {
  messageId: number;
  payload: T;
  wireBytes: number;
  rawBytes: number;
  totalChunks: number;
  usedLz4: boolean;
}

/**
 * 將物件以 MessagePack 編碼 + LZ4 壓縮，並切分為每個 <= 64 KB 的二進位分片
 */
export function encodeAndChunkMessage(
  messageId: number,
  message: unknown,
  maxPayloadBytes: number = P2P_CHUNK_PAYLOAD_BYTES
): {
  chunks: Uint8Array[];
  rawBytes: number;
  compressedBytes: number;
  usedLz4: boolean;
} {
  const safePayloadLimit = Math.max(256, Math.min(maxPayloadBytes, P2P_CHUNK_PAYLOAD_BYTES));
  const raw = new Uint8Array(encodePacket(message as any));
  let body: Uint8Array = raw;
  let flags = 0;

  if (raw.byteLength >= 128) {
    try {
      const compressed = compressTileBuffer(raw, 'lz4');
      if (compressed.compression === 'lz4' && compressed.data.byteLength < raw.byteLength) {
        body = compressed.data;
        flags = FLAG_LZ4;
      }
    } catch {
      // 壓縮失敗時使用未壓縮 payload
    }
  }

  const totalChunks = Math.max(1, Math.ceil(body.byteLength / safePayloadLimit));
  const chunks: Uint8Array[] = [];
  const msgIdUint32 = messageId >>> 0;

  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * safePayloadLimit;
    const end = Math.min(body.byteLength, start + safePayloadLimit);
    const slice = body.subarray(start, end);
    const frame = new Uint8Array(P2P_CHUNK_HEADER_BYTES + slice.byteLength);
    frame[0] = CHUNK_MAGIC_0;
    frame[1] = CHUNK_MAGIC_1;
    frame[2] = CHUNK_MAGIC_2;
    frame[3] = CHUNK_MAGIC_3;
    frame[4] = CHUNK_VERSION;
    frame[5] = flags;
    frame[6] = 0;
    frame[7] = 0;

    const dv = new DataView(frame.buffer, frame.byteOffset, P2P_CHUNK_HEADER_BYTES);
    dv.setUint32(8, msgIdUint32, true);
    dv.setUint32(12, idx >>> 0, true);
    dv.setUint32(16, totalChunks >>> 0, true);
    dv.setUint32(20, raw.byteLength >>> 0, true);

    frame.set(slice, P2P_CHUNK_HEADER_BYTES);
    chunks.push(frame);
  }

  return {
    chunks,
    rawBytes: raw.byteLength,
    compressedBytes: body.byteLength,
    usedLz4: (flags & FLAG_LZ4) !== 0,
  };
}

/**
 * 檢查一個二進位 frame 是否為 Phase 2.5 分片格式（magic === 'LDP2'）
 */
export function isChunkedP2PFrame(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= P2P_CHUNK_HEADER_BYTES &&
    bytes[0] === CHUNK_MAGIC_0 &&
    bytes[1] === CHUNK_MAGIC_1 &&
    bytes[2] === CHUNK_MAGIC_2 &&
    bytes[3] === CHUNK_MAGIC_3
  );
}

/**
 * 等待 DataChannel 緩衝區降至低水位（支援標準 addEventListener 與 onbufferedamountlow）
 */
function waitForBufferedAmountLow(
  dc: ChunkedSendChannel,
  highWaterBytes: number,
  timeoutMs: number
): Promise<void> {
  if (dc.readyState !== 'open') {
    return Promise.reject(new Error('DataChannel is not open'));
  }
  if (dc.bufferedAmount <= highWaterBytes) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (typeof dc.removeEventListener === 'function') {
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', onClosed);
      }
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onLow = () => {
      if (dc.readyState !== 'open') {
        fail(new Error('DataChannel closed during backpressure wait'));
        return;
      }
      if (dc.bufferedAmount <= highWaterBytes) done();
    };

    const onClosed = () => fail(new Error('DataChannel closed during backpressure wait'));

    if (typeof dc.addEventListener === 'function') {
      dc.addEventListener('bufferedamountlow', onLow);
      dc.addEventListener('close', onClosed, { once: true });
    } else {
      const prevHandler = dc.onbufferedamountlow;
      dc.onbufferedamountlow = () => {
        prevHandler?.();
        onLow();
      };
    }

    // 保險輪詢（某些 WebView 實作在極端情況下可能延遲觸發 bufferedamountlow）
    pollTimer = setInterval(() => {
      if (dc.readyState !== 'open') {
        fail(new Error('DataChannel closed during backpressure wait'));
      } else if (dc.bufferedAmount <= highWaterBytes) {
        done();
      }
    }, 25);

    timeoutTimer = setTimeout(() => {
      if (dc.readyState !== 'open') {
        fail(new Error('DataChannel closed during backpressure wait'));
      } else if (dc.bufferedAmount <= highWaterBytes) {
        done();
      } else {
        fail(new Error(`DataChannel backpressure timeout after ${timeoutMs}ms`));
      }
    }, timeoutMs);
  });
}

/**
 * 透過背壓控制逐片發送所有分片，保護行動端 SCTP 緩衝區
 */
export async function sendChunkedWithBackpressure(
  dc: ChunkedSendChannel,
  messageId: number,
  message: unknown,
  opts?: {
    maxPayloadBytes?: number;
    lowThresholdBytes?: number;
    highWaterBytes?: number;
    backpressureTimeoutMs?: number;
    onChunkSent?: (chunkIndex: number, totalChunks: number) => void;
  }
): Promise<ChunkSendResult> {
  if (dc.readyState !== 'open') {
    throw new Error('DataChannel is not open');
  }
  const lowThreshold = opts?.lowThresholdBytes ?? P2P_DEFAULT_LOW_THRESHOLD_BYTES;
  const highWater = Math.max(lowThreshold, opts?.highWaterBytes ?? P2P_DEFAULT_HIGH_WATER_BYTES);
  const timeoutMs = opts?.backpressureTimeoutMs ?? 15_000;

  try {
    dc.bufferedAmountLowThreshold = lowThreshold;
  } catch {
    // 忽略唯讀實作
  }

  const encoded = encodeAndChunkMessage(messageId, message, opts?.maxPayloadBytes);
  let wireBytesSent = 0;
  let backpressureWaits = 0;

  for (let i = 0; i < encoded.chunks.length; i++) {
    if (dc.readyState !== 'open') {
      throw new Error('DataChannel closed while streaming chunks');
    }
    if (dc.bufferedAmount > highWater) {
      backpressureWaits++;
      await waitForBufferedAmountLow(dc, highWater, timeoutMs);
    }
    const chunk = encoded.chunks[i];
    dc.send(chunk);
    wireBytesSent += chunk.byteLength;
    opts?.onChunkSent?.(i + 1, encoded.chunks.length);
  }

  return {
    chunksSent: encoded.chunks.length,
    wireBytesSent,
    rawBytes: encoded.rawBytes,
    compressedBytes: encoded.compressedBytes,
    usedLz4: encoded.usedLz4,
    backpressureWaits,
  };
}

interface PendingAssembly {
  messageId: number;
  totalChunks: number;
  flags: number;
  uncompressedLen: number;
  chunks: Array<Uint8Array | null>;
  receivedCount: number;
  wireBytes: number;
  updatedAt: number;
}

/**
 * 接收端 64 KB 分片重組器（支援亂序、重複分片冪等、逾時清理與進度回報）
 */
export class P2PChunkReassembler {
  private assemblies = new Map<number, PendingAssembly>();
  private recentlyCompleted = new Map<number, number>();
  private readonly staleTimeoutMs: number;
  private readonly maxConcurrentAssemblies: number;
  private readonly maxMessageBytes: number;

  constructor(opts?: {
    staleTimeoutMs?: number;
    maxConcurrentAssemblies?: number;
    maxMessageBytes?: number;
  }) {
    this.staleTimeoutMs = opts?.staleTimeoutMs ?? 30_000;
    this.maxConcurrentAssemblies = opts?.maxConcurrentAssemblies ?? 64;
    this.maxMessageBytes = opts?.maxMessageBytes ?? 32 * 1024 * 1024; // 32 MiB 上限防惡意 OOM
  }

  public get pendingCount(): number {
    return this.assemblies.size;
  }

  public clear(): void {
    this.assemblies.clear();
    this.recentlyCompleted.clear();
  }

  public pruneStale(now: number = Date.now()): number {
    let removed = 0;
    for (const [id, entry] of this.assemblies) {
      if (now - entry.updatedAt > this.staleTimeoutMs) {
        this.assemblies.delete(id);
        removed++;
      }
    }
    for (const [id, doneAt] of this.recentlyCompleted) {
      if (now - doneAt > this.staleTimeoutMs) {
        this.recentlyCompleted.delete(id);
      }
    }
    return removed;
  }

  /**
   * 餵入一個二進位分片；若所有分片已齊全，立即解壓並回傳完整還原物件，否則回傳 null
   */
  public pushChunk<T = unknown>(
    frame: Uint8Array,
    onProgress?: (progress: ChunkProgressEvent) => void,
    now: number = Date.now()
  ): ReassembledMessage<T> | null {
    if (!isChunkedP2PFrame(frame)) {
      throw new Error('Not a valid LDP2 chunk frame');
    }
    const version = frame[4];
    if (version !== CHUNK_VERSION) {
      throw new Error(`Unsupported chunk version: ${version}`);
    }

    const flags = frame[5];
    const dv = new DataView(frame.buffer, frame.byteOffset, P2P_CHUNK_HEADER_BYTES);
    const messageId = dv.getUint32(8, true);
    const chunkIndex = dv.getUint32(12, true);
    const totalChunks = dv.getUint32(16, true);
    const uncompressedLen = dv.getUint32(20, true);

    if (totalChunks === 0 || chunkIndex >= totalChunks) {
      throw new Error(`Invalid chunk index ${chunkIndex}/${totalChunks}`);
    }
    if (uncompressedLen > this.maxMessageBytes) {
      throw new Error(`Message exceeds max allowed size (${uncompressedLen} bytes)`);
    }

    // 遲到的已完成封包重複分片直接冪等忽略，不重新開啟殘缺 assembly
    const completedAt = this.recentlyCompleted.get(messageId);
    if (completedAt !== undefined) {
      if (now - completedAt <= this.staleTimeoutMs) {
        return null;
      }
      this.recentlyCompleted.delete(messageId);
    }

    let entry = this.assemblies.get(messageId);
    if (!entry) {
      if (this.assemblies.size >= this.maxConcurrentAssemblies) {
        this.pruneStale(now);
        // 若依然滿載，移除最舊一筆
        if (this.assemblies.size >= this.maxConcurrentAssemblies) {
          let oldestId: number | null = null;
          let oldestAt = Infinity;
          for (const [id, item] of this.assemblies) {
            if (item.updatedAt < oldestAt) {
              oldestAt = item.updatedAt;
              oldestId = id;
            }
          }
          if (oldestId !== null) this.assemblies.delete(oldestId);
        }
      }
      entry = {
        messageId,
        totalChunks,
        flags,
        uncompressedLen,
        chunks: new Array<Uint8Array | null>(totalChunks).fill(null),
        receivedCount: 0,
        wireBytes: 0,
        updatedAt: now,
      };
      this.assemblies.set(messageId, entry);
    }

    if (entry.totalChunks !== totalChunks) {
      throw new Error(`Chunk total mismatch for message ${messageId}`);
    }

    entry.updatedAt = now;

    // 重複分片冪等忽略
    if (entry.chunks[chunkIndex] === null) {
      // 複製 slice 避免外部 ArrayBuffer 被重用
      entry.chunks[chunkIndex] = frame.slice(P2P_CHUNK_HEADER_BYTES);
      entry.receivedCount++;
      entry.wireBytes += frame.byteLength;
    }

    if (onProgress) {
      onProgress({
        messageId,
        receivedChunks: entry.receivedCount,
        totalChunks: entry.totalChunks,
        ratio: entry.receivedCount / entry.totalChunks,
      });
    }

    if (entry.receivedCount < entry.totalChunks) {
      return null;
    }

    // 全部收齊：依序合併並登記近期已完成表以防遲到重複分片重建殘缺封包
    this.assemblies.delete(messageId);
    this.recentlyCompleted.set(messageId, now);
    if (this.recentlyCompleted.size > 256) {
      this.pruneStale(now);
    }
    let totalBodyBytes = 0;
    for (const part of entry.chunks) {
      if (!part) throw new Error('Missing chunk during assembly');
      totalBodyBytes += part.byteLength;
    }

    const body = new Uint8Array(totalBodyBytes);
    let offset = 0;
    for (const part of entry.chunks) {
      body.set(part!, offset);
      offset += part!.byteLength;
    }

    const usedLz4 = (entry.flags & FLAG_LZ4) !== 0;
    const rawBytes = usedLz4
      ? decompressTileBuffer(body, 'lz4', entry.uncompressedLen)
      : body;

    const payload = decodePacket(rawBytes) as unknown as T;
    return {
      messageId,
      payload,
      wireBytes: entry.wireBytes,
      rawBytes: rawBytes.byteLength,
      totalChunks: entry.totalChunks,
      usedLz4,
    };
  }
}
