/**
 * Video files as far as this device is concerned: which one a work means (a fingerprint), the big ones
 * that do not fit into a work, their sound, and a small copy for the others in a room.
 */
import { sha256Hex } from '@atelier/shared';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { readMp4Sound } from './mp4Demux';
import { paintVideoPicture, type VideoClip } from './videoClip';

const DB_NAME = 'lumina-videos';
const STORE = 'files';
const PIECE = 1024 * 1024;

type Handle = FileSystemFileHandle & {
  queryPermission?: (opts: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (opts: { mode: 'read' }) => Promise<PermissionState>;
};
interface Kept {
  name: string;
  size: number;
  file?: Blob;
  handle?: Handle;
}

/** Tells one file from another without reading all of a long video */
export async function videoFingerprint(file: Blob): Promise<string> {
  const at = [...new Set([0, Math.max(0, Math.floor(file.size / 2) - PIECE / 2), Math.max(0, file.size - PIECE)])];
  const parts = await Promise.all(at.map((start) => file.slice(start, start + PIECE).arrayBuffer()));
  const bytes = new Uint8Array(await new Blob([String(file.size), ...parts]).arrayBuffer());
  if (!globalThis.crypto?.subtle?.digest) return sha256Hex(bytes).slice(0, 40);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

async function inStore<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = act(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
    });
  } finally {
    db.close();
  }
}

/** This session's files: no need to read them back */
const here = new Map<string, Blob>();

/** Remembers the file on this device: where it is, else a copy. Throws when there is no room for the copy */
export async function rememberVideo(hash: string, file: File, handle?: FileSystemFileHandle | null): Promise<void> {
  here.set(hash, file);
  const kept: Kept = { name: file.name, size: file.size, ...(handle ? { handle: handle as Handle } : { file }) };
  await inStore('readwrite', (store) => store.put(kept, hash));
}

/** `ask`: right after a click, when the browser may ask for permission */
export async function recallVideo(hash: string, ask = false): Promise<Blob | 'permission' | null> {
  const known = here.get(hash);
  if (known) return known;
  const kept = await inStore('readonly', (store) => store.get(hash) as IDBRequest<Kept | undefined>).catch(() => undefined);
  if (!kept) return null;
  if (kept.file) return kept.file;
  const { handle } = kept;
  if (!handle) return null;
  const state = await handle.queryPermission?.({ mode: 'read' }) ?? 'granted';
  if (state !== 'granted' && (!ask || await handle.requestPermission?.({ mode: 'read' }) !== 'granted')) return 'permission';
  const file = await handle.getFile().catch(() => null);
  // Another video under the same name is not the one the work means
  if (!file || file.size !== kept.size || await videoFingerprint(file) !== hash) return null;
  here.set(hash, file);
  return file;
}

const MAX_WHOLE_SOUND = 200 * 1024 * 1024;

async function readSamples(file: Blob, samples: readonly { offset: number; size: number }[], use: (data: Uint8Array, index: number) => void): Promise<void> {
  let start = 0, block = new Uint8Array(0);
  for (let i = 0; i < samples.length; i++) {
    const { offset, size } = samples[i];
    if (offset < start || offset + size > start + block.length) {
      start = offset;
      block = new Uint8Array(await file.slice(offset, offset + Math.max(size, 4 * PIECE)).arrayBuffer());
    }
    use(block.subarray(offset - start, offset - start + size), i);
  }
}

/** The sound of a video as a file a decoder reads; only the sound is taken out of an MP4. null = too big to try */
export async function soundOfVideo(file: File): Promise<File | null> {
  const sound = await readMp4Sound(file);
  if (!sound) return file.size <= MAX_WHOLE_SOUND ? file : null;
  // Every packet gets the header a plain AAC file has
  const rate = (sound.config[0] & 7) << 1 | sound.config[1] >> 7;
  const pieces: Uint8Array[] = [];
  const step = sound.duration / sound.samples.length;
  const samples = sound.samples.filter(({ time }) => time > -step / 2);
  await readSamples(file, samples, (data) => {
    const size = data.length + 7;
    const packet = new Uint8Array(size);
    packet.set([0xff, 0xf1, 1 << 6 | rate << 2 | sound.channels >> 2, (sound.channels & 3) << 6 | size >> 11, size >> 3 & 255, (size & 7) << 5 | 0x1f, 0xfc]);
    packet.set(data, 7);
    pieces.push(packet);
  });
  return new File(pieces as BlobPart[], `${file.name.replace(/\.[^.]+$/, '')}.aac`, { type: 'audio/aac' });
}

const COPY_SIDE = 640;
const COPY_FPS = 24;

/** A small copy, sound included, that everyone in a room can be sent. null = this device cannot make one */
export async function smallCopy(clip: VideoClip, maxBytes: number, onProgress: (done: number) => void, stopped: () => boolean): Promise<Blob | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const { width, height, duration } = clip.info;
  const scale = Math.min(1, COPY_SIDE / Math.max(width, height));
  const w = Math.max(2, Math.round(width * scale / 2) * 2), h = Math.max(2, Math.round(height * scale / 2) * 2);
  const fps = Math.min(COPY_FPS, clip.info.fps || COPY_FPS);
  const sound = await readMp4Sound(clip.file);
  const soundBytes = sound?.samples.reduce((sum, { size }) => sum + size, 0) ?? 0;
  const withSound = sound && soundBytes < maxBytes / 2 ? sound : null;
  const bitrate = Math.min(1_200_000, Math.floor((maxBytes - (withSound ? soundBytes : 0)) * 8 * 0.85 / duration));
  if (bitrate < 40_000) return null;
  const config: VideoEncoderConfig = { codec: 'avc1.42001f', width: w, height: h, bitrate, framerate: fps };
  if (!(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) return null;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target, fastStart: 'in-memory', firstTimestampBehavior: 'offset', video: { codec: 'avc', width: w, height: h, frameRate: fps },
    ...(withSound && { audio: { codec: 'aac', numberOfChannels: withSound.channels, sampleRate: withSound.sampleRate } }),
  });
  let failed: unknown = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (error) => { failed = error; } });
  encoder.configure(config);
  const canvas = document.createElement('canvas');
  try {
    const count = Math.max(1, Math.round(duration * fps));
    for (let i = 0; i < count; i++) {
      if (failed || stopped()) return null;
      await clip.picture((i + 0.5) / fps, (picture) => paintVideoPicture(canvas, picture, w, h));
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i / fps * 1e6), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: i % 48 === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 8) await new Promise((resolve) => setTimeout(resolve, 5));
      if (i % 12 === 0) onProgress(i / count);
    }
    await encoder.flush();
    if (failed) return null;
    if (withSound) {
      const step = withSound.duration / withSound.samples.length;
      const samples = withSound.samples.filter(({ time }) => time > -step / 2);
      await readSamples(clip.file, samples, (data, i) => muxer.addAudioChunkRaw(data, 'key', Math.max(0, Math.round(samples[i].time * 1e6)), Math.round(step * 1e6), i ? undefined : {
        decoderConfig: { codec: 'mp4a.40.2', numberOfChannels: withSound.channels, sampleRate: withSound.sampleRate, description: withSound.config },
      }));
    }
    muxer.finalize();
    return target.buffer.byteLength <= maxBytes ? new Blob([target.buffer], { type: 'video/mp4' }) : null;
  } catch (error) {
    console.warn('[video] small copy', error);
    return null;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    canvas.width = canvas.height = 0;
  }
}
