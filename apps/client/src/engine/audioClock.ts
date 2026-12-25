/**
 * 純數學音訊主時鐘（無 DOM 依賴）。
 * 當動畫以 ×1 且允許掉格播放有聲音的鏡頭時，由硬體 AudioContext 時鐘決定目前影格，
 * 避免系統時鐘差異、長幀卡頓（>500ms）與循環喚醒延遲造成音畫漂移。
 */

export interface AudioPlaybackLoopConfig {
  /** 循環或播放區間起點（含，0 起算） */
  rangeStart: number;
  /** 循環或播放區間終點（含，0 起算） */
  rangeEnd: number;
  /** 是否在 [rangeStart, rangeEnd] 內循環播放 */
  loop: boolean;
}

export interface AudioClockAnchor {
  /** 起播基準對應的 AudioContext.currentTime（秒） */
  ctxTimeSec: number;
  /** 起播基準影格（可為小數，用於慢解碼後無跳動對齊） */
  anchorFrame: number;
  /** 時間軸每秒格數（fps） */
  fps: number;
  /** 播放倍率（音訊主時鐘預設為 1） */
  speed: number;
  /** 播放區間起點（含） */
  rangeStart: number;
  /** 播放區間終點（含） */
  rangeEnd: number;
  /** 是否循環 */
  loop: boolean;
}

export interface AudioClockSample {
  /** 應顯示的整數影格 */
  frame: number;
  /** 連續浮點影格位置 */
  fractionalFrame: number;
  /** 目前處於第幾輪循環（0 起算） */
  loopCount: number;
  /** 非循環播放是否已到達終點 */
  ended: boolean;
  /** 計算採用的音訊時間（秒） */
  audioTimeSec: number;
}

export interface AudibleContextLike {
  currentTime: number;
  state: AudioContextState | string;
  baseLatency?: number;
  outputLatency?: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
}

const FRAME_EPSILON = 1e-6;
const MAX_LATENCY_SEC = 0.5;

/** 取得第 cycleIndex 輪（0 起算）在 AudioContext 時間軸上的起點秒數。 */
export function cycleStartCtxTime(anchor: AudioClockAnchor, cycleIndex: number): number {
  if (cycleIndex <= 0) return anchor.ctxTimeSec;
  const safeFps = Math.max(1, Number.isFinite(anchor.fps) ? anchor.fps : 12);
  const safeSpeed = Math.max(0.05, Number.isFinite(anchor.speed) && anchor.speed > 0 ? anchor.speed : 1);
  const first = Math.min(anchor.rangeStart, anchor.rangeEnd);
  const last = Math.max(anchor.rangeStart, anchor.rangeEnd);
  const span = Math.max(1, last - first + 1);
  const firstCycleFrames = Math.max(0, last + 1 - anchor.anchorFrame);
  return anchor.ctxTimeSec + (firstCycleFrames + (cycleIndex - 1) * span) / (safeFps * safeSpeed);
}

/** 依目前的音訊時間（秒）推算對應影格、循環次數與是否播畢。 */
export function sampleAudioClock(anchor: AudioClockAnchor, currentCtxTimeSec: number): AudioClockSample {
  const safeFps = Math.max(1, Number.isFinite(anchor.fps) ? anchor.fps : 12);
  const safeSpeed = Math.max(0.05, Number.isFinite(anchor.speed) && anchor.speed > 0 ? anchor.speed : 1);
  const first = Math.min(anchor.rangeStart, anchor.rangeEnd);
  const last = Math.max(anchor.rangeStart, anchor.rangeEnd);
  const span = Math.max(1, last - first + 1);
  const audioTimeSec = Number.isFinite(currentCtxTimeSec) ? currentCtxTimeSec : anchor.ctxTimeSec;

  if (audioTimeSec < anchor.ctxTimeSec) {
    const clampedFrame = Math.max(0, Math.floor(anchor.anchorFrame + FRAME_EPSILON));
    return {
      frame: clampedFrame,
      fractionalFrame: anchor.anchorFrame,
      loopCount: 0,
      ended: false,
      audioTimeSec,
    };
  }

  const elapsedSec = audioTimeSec - anchor.ctxTimeSec;
  const elapsedFrames = elapsedSec * safeFps * safeSpeed;
  const rawTarget = anchor.anchorFrame + elapsedFrames;
  const steppedTarget = Math.floor(rawTarget + FRAME_EPSILON);

  if (steppedTarget <= last) {
    return {
      frame: Math.max(0, steppedTarget),
      fractionalFrame: Math.max(0, rawTarget),
      loopCount: 0,
      ended: false,
      audioTimeSec,
    };
  }

  if (!anchor.loop) {
    return {
      frame: last,
      fractionalFrame: Math.min(last + 1, rawTarget),
      loopCount: 0,
      ended: true,
      audioTimeSec,
    };
  }

  const offsetFromFirst = steppedTarget - first;
  const loopCount = Math.max(0, Math.floor(offsetFromFirst / span));
  const wrappedStep = ((offsetFromFirst % span) + span) % span;
  const rawOffset = rawTarget - first;
  const wrappedFrac = first + (((rawOffset % span) + span) % span);

  return {
    frame: first + wrappedStep,
    fractionalFrame: wrappedFrac,
    loopCount,
    ended: false,
    audioTimeSec,
  };
}

/**
 * 計算目前實際已從喇叭輸出的音訊時間（秒）。
 * 優先採用合法的 getOutputTimestamp().contextTime；否則扣除 outputLatency / baseLatency。
 * 無法取得或 AudioContext 未處於 running 狀態時回傳 null。
 */
export function resolveAudibleContextTime(ctx: AudibleContextLike | null | undefined): number | null {
  if (!ctx || ctx.state !== 'running') return null;
  const cur = ctx.currentTime;
  if (!Number.isFinite(cur) || cur < 0) return null;

  if (typeof ctx.getOutputTimestamp === 'function') {
    try {
      const ts = ctx.getOutputTimestamp();
      const t = ts?.contextTime;
      if (typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= cur && cur - t <= MAX_LATENCY_SEC) {
        return t;
      }
    } catch {
      // 忽略舊瀏覽器或異常驅動的錯誤，改退回延遲推算
    }
  }

  const outputLat = typeof ctx.outputLatency === 'number' && Number.isFinite(ctx.outputLatency) && ctx.outputLatency > 0
    ? ctx.outputLatency
    : 0;
  const baseLat = typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency) && ctx.baseLatency > 0
    ? ctx.baseLatency
    : 0;
  const latency = Math.min(MAX_LATENCY_SEC, outputLat > 0 ? outputLat : baseLat);
  return Math.max(0, cur - latency);
}
