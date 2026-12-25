import {
  AudioTrackMeta,
  computeAudioPlaybackWindow,
  computeRecommendedWaveformBuckets,
  computeWaveformPeaks,
  mixPcmChannels,
  planExportAudioMix,
  resolveAudioClipFrameRange,
  type PcmClipInput,
} from '@atelier/shared';
import {
  cycleStartCtxTime,
  resolveAudibleContextTime,
  sampleAudioClock,
  type AudioClockAnchor,
  type AudioClockSample,
  type AudioPlaybackLoopConfig,
} from './audioClock';
import type { MixedAudioPcm } from './videoExport';

/**
 * Phase E3: Local-only IndexedDB audio storage + Web Audio playback & scrubbing engine.
 * Audio binaries stay strictly on the user's device and are NEVER uploaded automatically to the server.
 */

const DB_NAME = 'atelier_audio_assets';
const DB_VERSION = 1;
const STORE_NAME = 'audio_tracks';
const MAX_AUDIO_BYTES = 50 * 1024 * 1024; // 50MB local file safety cap

export interface StoredAudioAsset {
  id: string;
  fileName: string;
  mimeType: string;
  durationSec: number;
  peaks: number[];
  blob: Blob;
  createdAt: number;
}

export interface AudioAssetSummary {
  id: string;
  linked: boolean;
  peaks: number[];
  durationSec: number;
  fileName?: string;
}

export interface PlayableAudioTrackItem {
  layerId: string;
  meta: AudioTrackMeta;
}

const memoryStore = new Map<string, StoredAudioAsset>();
const decodedBuffers = new Map<string, AudioBuffer>();
const pendingDecodes = new Map<string, Promise<AudioBuffer | null>>();
const waveformCache = new Map<string, number[]>();
const listeners = new Set<() => void>();

function notifyAssetListeners() {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeAudioAssets(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let sharedAudioCtx: AudioContext | null = null;
function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

async function decodeBlob(blob: Blob): Promise<AudioBuffer> {
  const ctx = getAudioContext();
  if (!ctx) throw new Error('Web Audio API is unavailable');
  const arr = await blob.arrayBuffer();
  return await ctx.decodeAudioData(arr.slice(0));
}

function extractMonoSamples(buffer: AudioBuffer): Float32Array {
  const ch0 = buffer.getChannelData(0);
  if (buffer.numberOfChannels <= 1) return ch0;
  const ch1 = buffer.getChannelData(1);
  const len = Math.min(ch0.length, ch1.length);
  const mixed = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    mixed[i] = (ch0[i] + ch1[i]) * 0.5;
  }
  return mixed;
}

async function persistAsset(asset: StoredAudioAsset): Promise<void> {
  memoryStore.set(asset.id, asset);
  waveformCache.set(asset.id, asset.peaks);
  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(asset);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  notifyAssetListeners();
}

export async function importLocalAudioFile(
  file: File,
  fixedAssetId?: string
): Promise<StoredAudioAsset> {
  if (file.size > MAX_AUDIO_BYTES) {
    throw new Error('Audio file exceeds 50MB limit');
  }
  const buffer = await decodeBlob(file);
  const bucketCount = computeRecommendedWaveformBuckets(buffer.duration);
  const peaks = computeWaveformPeaks(extractMonoSamples(buffer), bucketCount);
  const id =
    fixedAssetId && fixedAssetId.trim().length > 0
      ? fixedAssetId.trim().slice(0, 128)
      : `aud_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  decodedBuffers.set(id, buffer);
  const asset: StoredAudioAsset = {
    id,
    fileName: file.name || 'audio',
    mimeType: file.type || 'audio/wav',
    durationSec: Math.round(buffer.duration * 1000) / 1000,
    peaks,
    blob: file,
    createdAt: Date.now(),
  };
  await persistAsset(asset);
  return asset;
}

/** Stores a directly recorded audio Blob (e.g. 16-bit PCM WAV) into local IndexedDB. */
export async function importRecordedAudioBlob(
  blob: Blob,
  fileName: string,
  fixedAssetId?: string
): Promise<StoredAudioAsset> {
  const safeName = (fileName || 'recording.wav').replace(/[^\w.\-\u4e00-\u9fff]+/g, '_');
  const file = new File([blob], safeName.endsWith('.wav') ? safeName : `${safeName}.wav`, {
    type: blob.type || 'audio/wav',
  });
  return importLocalAudioFile(file, fixedAssetId);
}

export async function getStoredAudioAsset(id: string): Promise<StoredAudioAsset | null> {
  if (!id) return null;
  const mem = memoryStore.get(id);
  if (mem) return mem;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const val = (req.result as StoredAudioAsset | undefined) ?? null;
        if (val) {
          memoryStore.set(id, val);
          waveformCache.set(id, val.peaks);
        }
        resolve(val);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function ensureAudioBufferLoaded(id: string): Promise<AudioBuffer | null> {
  if (!id) return null;
  const cached = decodedBuffers.get(id);
  if (cached) return cached;
  const pending = pendingDecodes.get(id);
  if (pending) return pending;
  const decode = getStoredAudioAsset(id).then(async (asset) => {
    if (!asset) return null;
    try {
      const buffer = await decodeBlob(asset.blob);
      if (pendingDecodes.get(id) !== decode) return null;
      decodedBuffers.set(id, buffer);
      const recommendedBuckets = computeRecommendedWaveformBuckets(buffer.duration);
      const existingPeaks = waveformCache.get(id) ?? asset.peaks;
      const needsUpgrade = !existingPeaks?.length || existingPeaks.length < recommendedBuckets;
      if (needsUpgrade) {
        const cachePeaks = () => {
          if (decodedBuffers.get(id) !== buffer) return;
          const nextPeaks = computeWaveformPeaks(extractMonoSamples(buffer), recommendedBuckets);
          waveformCache.set(id, nextPeaks);
          asset.peaks = nextPeaks;
          memoryStore.set(id, asset);
          notifyAssetListeners();
        };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(cachePeaks);
        else setTimeout(cachePeaks, 50);
      }
      return buffer;
    } catch {
      return null;
    }
  });
  pendingDecodes.set(id, decode);
  try {
    return await decode;
  } finally {
    if (pendingDecodes.get(id) === decode) pendingDecodes.delete(id);
  }
}

export async function loadAudioAssetSummaries(assetIds: string[]): Promise<Record<string, AudioAssetSummary>> {
  const out: Record<string, AudioAssetSummary> = {};
  await Promise.all(
    [...new Set(assetIds.filter(Boolean))].map(async (id) => {
      const asset = await getStoredAudioAsset(id);
      if (asset) {
        out[id] = {
          id,
          linked: true,
          peaks: asset.peaks,
          durationSec: asset.durationSec,
          fileName: asset.fileName,
        };
      } else {
        out[id] = { id, linked: false, peaks: [], durationSec: 0 };
      }
    })
  );
  return out;
}

export async function deleteLocalAudioAsset(id: string): Promise<void> {
  if (!id) return;
  memoryStore.delete(id);
  decodedBuffers.delete(id);
  pendingDecodes.delete(id);
  waveformCache.delete(id);
  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const rw = db.transaction(STORE_NAME, 'readwrite');
        rw.objectStore(STORE_NAME).delete(id);
        rw.oncomplete = () => resolve();
        rw.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  notifyAssetListeners();
}

export function getDecodedAudioBuffer(assetId: string): AudioBuffer | null {
  return decodedBuffers.get(assetId) ?? null;
}

/**
 * Offline stereo PCM renderer for animation MP4/WebM export.
 * Loads decoded local buffers for all active audio tracks overlapping `[exportStartFrame, exportEndFrame]`,
 * applies trim offset, timeline offset, volume, and mute, and returns mixed stereo Float32 PCM.
 */
export async function renderMixedAudioTrack(
  tracks: ReadonlyArray<PlayableAudioTrackItem>,
  exportStartFrame: number,
  exportEndFrame: number,
  fps: number,
  targetSampleRate: number = 48000
): Promise<MixedAudioPcm | null> {
  const plan = planExportAudioMix(tracks, exportStartFrame, exportEndFrame, fps);
  if (!plan.hasActiveAudio || plan.totalDurationSec <= 0) return null;

  const missingAssetIds: string[] = [];
  const pcmClips: PcmClipInput[] = [];

  for (const clip of plan.clips) {
    const buffer = await ensureAudioBufferLoaded(clip.localAssetId);
    if (!buffer) {
      missingAssetIds.push(clip.localAssetId);
      continue;
    }
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    pcmClips.push({
      left,
      right,
      sampleRate: buffer.sampleRate,
      sourceOffsetSec: clip.sourceOffsetSec,
      timelineStartSec: clip.timelineStartSec,
      playDurationSec: clip.playDurationSec,
      gain: clip.gain,
      speed: clip.speed,
    });
  }

  if (pcmClips.length === 0) {
    return {
      left: new Float32Array(0),
      right: new Float32Array(0),
      sampleRate: targetSampleRate,
      frameCount: 0,
      durationSec: plan.totalDurationSec,
      mixedTrackCount: 0,
      missingAssetIds,
      peakAmplitude: 0,
      clippedSamples: 0,
    };
  }

  const mixed = mixPcmChannels(targetSampleRate, plan.totalDurationSec, pcmClips);
  return {
    left: mixed.left,
    right: mixed.right,
    sampleRate: mixed.sampleRate,
    frameCount: mixed.frameCount,
    durationSec: mixed.durationSec,
    mixedTrackCount: mixed.mixedClipCount,
    missingAssetIds,
    peakAmplitude: mixed.peakAmplitude,
    clippedSamples: mixed.clippedSamples,
  };
}

const SCRUB_THROTTLE_MS = 45;
const SCRUB_FADE_IN_SEC = 0.005;
const SCRUB_FADE_OUT_SEC = 0.008;
const LOOP_LOOKAHEAD_SEC = 0.25;
const SLOW_DECODE_RESYNC_SEC = 0.05;
const MAX_LOOKAHEAD_CYCLES_PER_TICK = 8;

interface ActiveAudioNode {
  layerId: string;
  cycleIndex: number;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

interface ActiveAudioSession {
  tracks: PlayableAudioTrackItem[];
  fps: number;
  anchor: AudioClockAnchor;
  buffers: Map<string, AudioBuffer>;
  scheduledCycles: Set<number>;
  maxScheduledCycle: number;
}

export interface AudioSyncDiagnostics {
  active: boolean;
  audioFrame: number | null;
  fractionalFrame: number | null;
  loopCount: number;
  ctxTime: number | null;
  audibleCtxTime: number | null;
  outputLatencySec: number;
  activeNodeCount: number;
  loop: boolean;
}

function getContextLatencySec(ctx: AudioContext): number {
  const outLat = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
  if (typeof outLat === 'number' && Number.isFinite(outLat) && outLat > 0) return Math.min(0.5, outLat);
  const baseLat = (ctx as AudioContext & { baseLatency?: number }).baseLatency;
  if (typeof baseLat === 'number' && Number.isFinite(baseLat) && baseLat > 0) return Math.min(0.5, baseLat);
  return 0;
}

export class AudioTrackPlayer {
  private activeNodes: ActiveAudioNode[] = [];
  private scrubNodes: Array<{ source: AudioBufferSourceNode; gain: GainNode }> = [];
  private clockAnchor: AudioClockAnchor | null = null;
  private activeSession: ActiveAudioSession | null = null;
  private lastScrubMs = 0;
  private playbackRevision = 0;
  private scrubRevision = 0;
  private trailingScrubTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTrailingScrub: {
    tracks: ReadonlyArray<PlayableAudioTrackItem>;
    frame: number;
    fps: number;
  } | null = null;

  public stopPlayback(): void {
    this.playbackRevision++;
    this.clockAnchor = null;
    this.activeSession = null;
    const nodes = this.activeNodes;
    this.activeNodes = [];
    for (const node of nodes) {
      this.disposeActiveNode(node);
    }
  }

  private disposeActiveNode(node: ActiveAudioNode): void {
    try {
      node.source.onended = null;
      node.source.stop();
    } catch {
      // 節點可能尚未啟動或已結束
    }
    try {
      node.source.disconnect();
      node.gain.disconnect();
    } catch {
      // 忽略已斷線的節點
    }
  }

  private clearTrailingScrub(): void {
    if (this.trailingScrubTimer !== null) {
      clearTimeout(this.trailingScrubTimer);
      this.trailingScrubTimer = null;
    }
    this.pendingTrailingScrub = null;
  }

  public stopScrub(clearTrailing = true): void {
    if (clearTrailing) this.clearTrailingScrub();
    this.scrubRevision++;
    const ctx = sharedAudioCtx;
    const now = ctx?.currentTime ?? 0;
    for (const node of this.scrubNodes) {
      try {
        if (ctx && ctx.state === 'running') {
          node.gain.gain.cancelScheduledValues(now);
          node.gain.gain.setValueAtTime(Math.max(0.0001, node.gain.gain.value), now);
          node.gain.gain.linearRampToValueAtTime(0.0001, now + 0.004);
          node.source.stop(now + 0.005);
        } else {
          node.source.stop();
          node.source.disconnect();
          node.gain.disconnect();
        }
      } catch {
        try {
          node.source.stop();
          node.source.disconnect();
          node.gain.disconnect();
        } catch {
          // ignore
        }
      }
    }
    this.scrubNodes = [];
  }

  /**
   * 啟動音訊播放並建立硬體音訊主時鐘錨點。
   * 當 AudioContext 已 running 且所有緩衝區已在記憶體快取中時，走同步快路徑以避免啟動延遲偏斜。
   */
  public async startPlayback(
    tracks: ReadonlyArray<PlayableAudioTrackItem>,
    currentFrame: number,
    fps: number,
    playbackEndFrame?: number,
    loopConfig?: AudioPlaybackLoopConfig
  ): Promise<void> {
    this.stopPlayback();
    this.stopScrub();
    const revision = this.playbackRevision;
    const safeFps = Math.max(1, Math.min(60, fps || 12));
    const audibleTracks = tracks.filter((item) => !item.meta.muted && item.meta.volume > 0 && item.meta.durationSec > 0);
    if (!audibleTracks.length) return;

    const ctx = getAudioContext();
    if (!ctx) return;

    const rawStartFrame = Math.max(0, Number.isFinite(currentFrame) ? currentFrame : 0);
    const rangeStart = loopConfig ? Math.max(0, Math.round(loopConfig.rangeStart)) : 0;
    let maxTrackEnd = rawStartFrame;
    for (const item of audibleTracks) {
      const r = resolveAudioClipFrameRange(item.meta, safeFps);
      if (r.endFrame > maxTrackEnd) maxTrackEnd = r.endFrame;
    }
    const rangeEnd = loopConfig
      ? Math.max(rangeStart, Math.round(loopConfig.rangeEnd))
      : (playbackEndFrame !== undefined ? Math.max(rawStartFrame, Math.round(playbackEndFrame)) : maxTrackEnd);
    const loop = Boolean(loopConfig?.loop);
    // 播放中縮小區間時，若起播格超出 rangeEnd，循環模式須先折回區間內，避免 cycleStartCtxTime 與 sampleAudioClock 脫鉤造成無聲
    const span = Math.max(1, rangeEnd - rangeStart + 1);
    const startFrame = loop && rawStartFrame > rangeEnd
      ? rangeStart + ((((rawStartFrame - rangeStart) % span) + span) % span)
      : rawStartFrame;

    // 篩選區間內可能發聲的音軌（循環時整個區間內的音軌都要載入）
    const activeCandidates = audibleTracks.filter((item) => {
      const win = loop
        ? computeAudioPlaybackWindow(item.meta, rangeStart, safeFps, rangeEnd)
        : computeAudioPlaybackWindow(item.meta, startFrame, safeFps, rangeEnd);
      return Boolean(win);
    });
    if (!activeCandidates.length) return;

    const cachedBuffers = new Map<string, AudioBuffer>();
    let allCached = true;
    for (const item of activeCandidates) {
      const buf = decodedBuffers.get(item.meta.localAssetId);
      if (buf) cachedBuffers.set(item.meta.localAssetId, buf);
      else allCached = false;
    }

    // 同步快路徑：零 microtask 延遲，直接對齊硬體時鐘
    if (ctx.state === 'running' && allCached) {
      this.beginSession(ctx, activeCandidates, cachedBuffers, startFrame, safeFps, rangeStart, rangeEnd, loop);
      return;
    }

    const startedPerfMs = performance.now();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return;
      }
    }
    if (revision !== this.playbackRevision) return;

    const loaded = new Map<string, AudioBuffer>();
    await Promise.all(activeCandidates.map(async (item) => {
      const id = item.meta.localAssetId;
      if (loaded.has(id)) return;
      const buf = await ensureAudioBufferLoaded(id);
      if (buf && revision === this.playbackRevision) loaded.set(id, buf);
    }));
    if (revision !== this.playbackRevision) return;

    const readyTracks = activeCandidates.filter((item) => loaded.has(item.meta.localAssetId));
    if (!readyTracks.length) return;

    // 首次解碼耗時超過 50ms 時，將音訊錨點推進至目前時間軸對應的連續影格，避免畫面往回跳
    const waitSec = Math.max(0, (performance.now() - startedPerfMs) / 1000);
    let anchorFrame = startFrame;
    if (waitSec > SLOW_DECODE_RESYNC_SEC) {
      const advanced = startFrame + waitSec * safeFps;
      const span = Math.max(1, rangeEnd - rangeStart + 1);
      if (loop && advanced > rangeEnd + 1) {
        anchorFrame = rangeStart + ((((advanced - rangeStart) % span) + span) % span);
      } else if (!loop) {
        anchorFrame = Math.min(rangeEnd, advanced);
      } else {
        anchorFrame = advanced;
      }
    }

    this.beginSession(ctx, readyTracks, loaded, anchorFrame, safeFps, rangeStart, rangeEnd, loop);
  }

  private beginSession(
    ctx: AudioContext,
    tracks: ReadonlyArray<PlayableAudioTrackItem>,
    buffers: Map<string, AudioBuffer>,
    anchorFrame: number,
    fps: number,
    rangeStart: number,
    rangeEnd: number,
    loop: boolean
  ): void {
    const anchor: AudioClockAnchor = {
      ctxTimeSec: ctx.currentTime,
      anchorFrame,
      fps,
      speed: 1,
      rangeStart,
      rangeEnd,
      loop,
    };
    const session: ActiveAudioSession = {
      tracks: tracks.map((item) => ({ layerId: item.layerId, meta: { ...item.meta } })),
      fps,
      anchor,
      buffers,
      scheduledCycles: new Set<number>(),
      maxScheduledCycle: -1,
    };
    this.clockAnchor = anchor;
    this.activeSession = session;
    this.scheduleCycle(ctx, session, 0);
    if (loop) {
      this.ensureLoopLookahead(ctx, session);
    }
  }

  private scheduleCycle(ctx: AudioContext, session: ActiveAudioSession, cycleIndex: number): void {
    if (session.scheduledCycles.has(cycleIndex)) return;
    session.scheduledCycles.add(cycleIndex);
    if (cycleIndex > session.maxScheduledCycle) session.maxScheduledCycle = cycleIndex;

    const { anchor, fps } = session;
    const cycleStartSec = cycleStartCtxTime(anchor, cycleIndex);
    const rawStartFrame = cycleIndex === 0 ? anchor.anchorFrame : anchor.rangeStart;
    const baseFrame = Math.max(0, Math.floor(rawStartFrame + 1e-6));
    const fracFrame = Math.max(0, rawStartFrame - baseFrame);
    const fracSec = fracFrame / Math.max(1, fps);

    for (const item of session.tracks) {
      const buffer = session.buffers.get(item.meta.localAssetId);
      if (!buffer) continue;
      const win = computeAudioPlaybackWindow(item.meta, baseFrame, fps, anchor.rangeEnd);
      if (!win) continue;

      const speed = item.meta.speed ?? 1;
      let delaySec = win.delaySec;
      let bufferOffsetSec = win.bufferOffsetSec;
      let playDurationSec = win.playDurationSec;

      if (fracSec > 0) {
        if (delaySec >= fracSec) {
          delaySec -= fracSec;
        } else {
          const pastStart = fracSec - delaySec;
          delaySec = 0;
          bufferOffsetSec += pastStart * speed;
          playDurationSec -= pastStart * speed;
        }
      }

      const targetStartAt = cycleStartSec + delaySec;
      const lateBy = Math.max(0, ctx.currentTime - targetStartAt);
      const offset = bufferOffsetSec + lateBy * speed;
      const safeDur = Math.min(playDurationSec - lateBy * speed, buffer.duration - offset);
      if (safeDur <= 0.005 || offset < 0 || offset >= buffer.duration) continue;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = speed;
      const gain = ctx.createGain();
      gain.gain.value = win.gain;
      source.connect(gain);
      gain.connect(ctx.destination);

      const entry: ActiveAudioNode = { layerId: item.layerId, cycleIndex, source, gain };
      source.onended = () => {
        const idx = this.activeNodes.indexOf(entry);
        if (idx >= 0) this.activeNodes.splice(idx, 1);
        try {
          source.onended = null;
          source.disconnect();
          gain.disconnect();
        } catch {
          // 忽略已斷線的節點
        }
      };

      try {
        source.start(Math.max(ctx.currentTime, targetStartAt), offset, safeDur);
        this.activeNodes.push(entry);
      } catch {
        source.onended = null;
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      }
    }
  }

  private ensureLoopLookahead(ctx: AudioContext, session: ActiveAudioSession): void {
    if (!session.anchor.loop) return;
    const rawSample = sampleAudioClock(session.anchor, ctx.currentTime);
    const nowCycle = rawSample.loopCount;
    // 清理已遠離的舊輪次紀錄，避免長時間循環佔用記憶體
    for (const c of session.scheduledCycles) {
      if (c < nowCycle - 1) session.scheduledCycles.delete(c);
    }
    let scheduledThisTick = 0;
    for (let c = nowCycle; scheduledThisTick < MAX_LOOKAHEAD_CYCLES_PER_TICK; c++) {
      const startSec = cycleStartCtxTime(session.anchor, c);
      if (startSec - ctx.currentTime > LOOP_LOOKAHEAD_SEC) break;
      if (!session.scheduledCycles.has(c)) {
        this.scheduleCycle(ctx, session, c);
        scheduledThisTick++;
      }
    }
  }

  /** 是否正由硬體音訊主時鐘驅動播放。 */
  public isMasterClockActive(): boolean {
    return Boolean(this.clockAnchor && this.activeSession && sharedAudioCtx && sharedAudioCtx.state === 'running');
  }

  /** 取得目前音訊主時鐘對應的影格與循環狀態；同時維護下一輪循環的預排程。 */
  public getPlaybackClock(): AudioClockSample | null {
    const anchor = this.clockAnchor;
    const session = this.activeSession;
    const ctx = sharedAudioCtx;
    if (!anchor || !session || !ctx || ctx.state !== 'running') return null;

    if (anchor.loop) {
      this.ensureLoopLookahead(ctx, session);
    }

    const audibleTime = resolveAudibleContextTime(ctx);
    if (audibleTime === null) return null;
    return sampleAudioClock(anchor, audibleTime);
  }

  /** 原地更新循環設定而不中斷正在播放的聲音。 */
  public updateLoopConfig(loop: boolean, rangeStart?: number, rangeEnd?: number): void {
    const session = this.activeSession;
    const anchor = this.clockAnchor;
    const ctx = sharedAudioCtx;
    if (!session || !anchor || !ctx) return;

    const nextStart = rangeStart !== undefined ? Math.max(0, Math.round(rangeStart)) : anchor.rangeStart;
    const nextEnd = rangeEnd !== undefined ? Math.max(nextStart, Math.round(rangeEnd)) : anchor.rangeEnd;
    anchor.rangeStart = nextStart;
    anchor.rangeEnd = nextEnd;
    anchor.loop = loop;

    if (!loop) {
      const curCycle = sampleAudioClock(anchor, ctx.currentTime).loopCount;
      const keep: ActiveAudioNode[] = [];
      for (const node of this.activeNodes) {
        if (node.cycleIndex > curCycle) this.disposeActiveNode(node);
        else keep.push(node);
      }
      this.activeNodes = keep;
      for (const c of session.scheduledCycles) {
        if (c > curCycle) session.scheduledCycles.delete(c);
      }
    } else if (ctx.state === 'running') {
      this.ensureLoopLookahead(ctx, session);
    }
  }

  /**
   * 播放中若只有音量（非零）變動，原地平滑更新 GainNode 避免破音與重啟；
   * 若音軌集合、靜音狀態、時間位置或速度改變則回傳 false，交由呼叫端重新對齊。
   */
  public syncTrackGains(tracks: ReadonlyArray<PlayableAudioTrackItem>): boolean {
    const session = this.activeSession;
    if (!session) return false;
    const audibleTracks = tracks.filter((item) => !item.meta.muted && item.meta.volume > 0 && item.meta.durationSec > 0);
    const activeCandidates = audibleTracks.filter((item) => {
      const win = session.anchor.loop
        ? computeAudioPlaybackWindow(item.meta, session.anchor.rangeStart, session.fps, session.anchor.rangeEnd)
        : computeAudioPlaybackWindow(item.meta, session.anchor.anchorFrame, session.fps, session.anchor.rangeEnd);
      return Boolean(win);
    });
    if (activeCandidates.length !== session.tracks.length) return false;

    const nextById = new Map<string, PlayableAudioTrackItem>();
    for (const item of activeCandidates) nextById.set(item.layerId, item);

    for (const prev of session.tracks) {
      const next = nextById.get(prev.layerId);
      if (!next) return false;
      const a = prev.meta;
      const b = next.meta;
      if (
        a.localAssetId !== b.localAssetId ||
        a.startFrame !== b.startFrame ||
        a.endFrame !== b.endFrame ||
        (a.trimStartSec ?? 0) !== (b.trimStartSec ?? 0) ||
        (a.speed ?? 1) !== (b.speed ?? 1) ||
        a.muted !== b.muted
      ) {
        return false;
      }
    }

    const ctx = sharedAudioCtx;
    const now = ctx?.currentTime ?? 0;
    for (const prev of session.tracks) {
      const next = nextById.get(prev.layerId)!;
      prev.meta = { ...next.meta };
      for (const node of this.activeNodes) {
        if (node.layerId !== prev.layerId) continue;
        try {
          if (ctx && ctx.state === 'running') {
            node.gain.gain.cancelScheduledValues(now);
            node.gain.gain.setTargetAtTime(next.meta.volume, now, 0.01);
          } else {
            node.gain.gain.value = next.meta.volume;
          }
        } catch {
          // ignore
        }
      }
    }
    return true;
  }

  /** 純數值音畫同步診斷資訊（不含任何作品內容）。 */
  public getSyncDiagnostics(): AudioSyncDiagnostics {
    const ctx = sharedAudioCtx;
    const active = this.isMasterClockActive();
    const anchor = this.clockAnchor;
    if (!ctx || !anchor || ctx.state !== 'running') {
      return {
        active: false,
        audioFrame: null,
        fractionalFrame: null,
        loopCount: 0,
        ctxTime: ctx ? ctx.currentTime : null,
        audibleCtxTime: null,
        outputLatencySec: ctx ? getContextLatencySec(ctx) : 0,
        activeNodeCount: this.activeNodes.length,
        loop: Boolean(anchor?.loop),
      };
    }
    const audibleTime = resolveAudibleContextTime(ctx);
    const sample = audibleTime !== null ? sampleAudioClock(anchor, audibleTime) : null;
    return {
      active,
      audioFrame: sample ? sample.frame : null,
      fractionalFrame: sample ? Math.round(sample.fractionalFrame * 1000) / 1000 : null,
      loopCount: sample ? sample.loopCount : 0,
      ctxTime: Math.round(ctx.currentTime * 10000) / 10000,
      audibleCtxTime: audibleTime !== null ? Math.round(audibleTime * 10000) / 10000 : null,
      outputLatencySec: Math.round(getContextLatencySec(ctx) * 10000) / 10000,
      activeNodeCount: this.activeNodes.length,
      loop: anchor.loop,
    };
  }

  /** Plays a short click-free ~80ms slice at `frame` for lip-sync scrubbing with trailing tail catch-up. */
  public async scrubFrame(
    tracks: ReadonlyArray<PlayableAudioTrackItem>,
    frame: number,
    fps: number
  ): Promise<void> {
    const ts = performance.now();
    const elapsed = ts - this.lastScrubMs;
    if (elapsed < SCRUB_THROTTLE_MS) {
      // Schedule a trailing catch-up playback so stopping on the final frame is always audible.
      this.pendingTrailingScrub = { tracks, frame, fps };
      if (this.trailingScrubTimer === null) {
        const waitMs = Math.max(8, Math.ceil(SCRUB_THROTTLE_MS - elapsed) + 4);
        this.trailingScrubTimer = setTimeout(() => {
          this.trailingScrubTimer = null;
          const pending = this.pendingTrailingScrub;
          this.pendingTrailingScrub = null;
          if (pending) {
            void this.playScrubSliceNow(pending.tracks, pending.frame, pending.fps);
          }
        }, waitMs);
      }
      return;
    }
    this.clearTrailingScrub();
    await this.playScrubSliceNow(tracks, frame, fps);
  }

  private async playScrubSliceNow(
    tracks: ReadonlyArray<PlayableAudioTrackItem>,
    frame: number,
    fps: number
  ): Promise<void> {
    this.lastScrubMs = performance.now();
    this.stopScrub(false);
    const revision = this.scrubRevision;

    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return;
      }
    }

    const safeFps = Math.max(1, fps || 12);
    const sliceSec = Math.max(0.055, Math.min(0.11, 1 / safeFps));
    for (const item of tracks) {
      if (item.meta.muted || item.meta.volume <= 0) continue;
      const range = resolveAudioClipFrameRange(item.meta, safeFps);
      if (frame < range.startFrame || frame > range.endFrame) continue;
      const buffer = await ensureAudioBufferLoaded(item.meta.localAssetId);
      if (revision !== this.scrubRevision) return;
      if (!buffer) continue;
      const offset = (item.meta.trimStartSec ?? 0) + (frame - range.startFrame) / safeFps * (item.meta.speed ?? 1);
      if (offset < 0 || offset >= buffer.duration - 0.01) continue;

      const actualDur = Math.min(sliceSec, buffer.duration - offset);
      if (actualDur <= 0.008) continue;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      const targetVol = Math.max(0.0001, Math.min(1, item.meta.volume));
      const t0 = ctx.currentTime;
      const fadeIn = Math.min(SCRUB_FADE_IN_SEC, actualDur * 0.3);
      const fadeOut = Math.min(SCRUB_FADE_OUT_SEC, actualDur * 0.45);
      const fadeOutStart = Math.max(t0 + fadeIn, t0 + actualDur - fadeOut);

      // 5ms fade-in + 8ms fade-out linear envelope to prevent speaker clicks/pops while scrubbing
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(targetVol, t0 + fadeIn);
      gain.gain.setValueAtTime(targetVol, fadeOutStart);
      gain.gain.linearRampToValueAtTime(0.0001, t0 + actualDur);

      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () => {
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      };
      try {
        source.start(t0, offset, actualDur);
        this.scrubNodes.push({ source, gain });
      } catch {
        // ignore
      }
    }
  }

  public destroy(): void {
    this.stopPlayback();
    this.stopScrub();
  }
}
