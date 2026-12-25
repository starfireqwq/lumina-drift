/**
 * A2.3 Direct microphone recording engine.
 * Captures mono PCM directly from Web Audio, encodes cleanly to 16-bit PCM WAV (zero codec delay),
 * and applies positive/negative latency compensation so recordings align tightly with the timeline.
 */

export type AudioRecordErrorCode =
  | 'unsupported'
  | 'insecureContext'
  | 'permissionDenied'
  | 'deviceNotFound'
  | 'deviceBusy'
  | 'unknown';

export class AudioRecordError extends Error {
  constructor(public readonly code: AudioRecordErrorCode, message?: string) {
    super(message || code);
    this.name = 'AudioRecordError';
  }
}

export interface AudioRecordResult {
  blob: Blob;
  durationSec: number;
  sampleRate: number;
  appliedLatencyMs: number;
}

export interface AudioRecordLevel {
  rms: number;
  peak: number;
  clipping: boolean;
}

export const RECORD_LATENCY_STORAGE_KEY = 'lumina_audio_record_latency_ms';

export function loadSavedRecordLatencyMs(): number {
  if (typeof localStorage === 'undefined') return 0;
  const raw = Number(localStorage.getItem(RECORD_LATENCY_STORAGE_KEY));
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-300, Math.min(500, Math.round(raw)));
}

export function saveRecordLatencyMs(ms: number): void {
  if (typeof localStorage === 'undefined') return;
  const clamped = Math.max(-300, Math.min(500, Math.round(Number.isFinite(ms) ? ms : 0)));
  try {
    localStorage.setItem(RECORD_LATENCY_STORAGE_KEY, String(clamped));
  } catch {
    // ignore storage errors
  }
}

export function classifyRecordError(err: unknown): AudioRecordErrorCode {
  if (err instanceof AudioRecordError) return err.code;
  const name = typeof err === 'object' && err && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'permissionDenied';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'deviceNotFound';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'deviceBusy';
  }
  return 'unknown';
}

/**
 * Compensates microphone round-trip latency directly on PCM samples:
 * - positive `latencyMs`: trims the leading silence/delay samples
 * - negative `latencyMs`: prepends silence samples
 */
export function trimLeadingPcmSamples(
  samples: Float32Array,
  sampleRate: number,
  latencyMs: number
): Float32Array {
  const safeRate = Math.max(8000, Math.round(sampleRate || 48000));
  const safeMs = Number.isFinite(latencyMs) ? Math.max(-1000, Math.min(2000, latencyMs)) : 0;
  const deltaSamples = Math.round((safeMs / 1000) * safeRate);
  if (deltaSamples === 0) return samples;
  if (deltaSamples > 0) {
    if (deltaSamples >= samples.length) return new Float32Array(0);
    return samples.subarray(deltaSamples).slice();
  }
  const pad = -deltaSamples;
  const out = new Float32Array(pad + samples.length);
  out.set(samples, pad);
  return out;
}

/**
 * Encodes mono Float32 PCM samples (-1..1) into a standard 16-bit PCM WAV Blob.
 */
export function encodePcmToWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const safeRate = Math.max(8000, Math.min(192000, Math.round(sampleRate || 48000)));
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Plays a short synthetic Web Audio beep for recording countdown (never routed to the mic capture). */
export function playCountdownBeep(isFinal: boolean): void {
  if (typeof window === 'undefined') return;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  try {
    const ctx = new Ctor();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = isFinal ? 880 : 520;
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isFinal ? 0.22 : 0.12));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isFinal ? 0.24 : 0.14));
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // ignore beep failures
  }
}

export class AudioRecorderController {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private sampleRate = 48000;
  private latencyMs = 0;
  private active = false;

  public get isRecording(): boolean {
    return this.active;
  }

  public get estimatedLatencyMs(): number {
    if (!this.ctx) return 0;
    const base = typeof this.ctx.baseLatency === 'number' ? this.ctx.baseLatency : 0;
    const out =
      'outputLatency' in this.ctx && typeof (this.ctx as AudioContext & { outputLatency?: number }).outputLatency === 'number'
        ? (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0
        : 0;
    return Math.round((base + out) * 1000);
  }

  public async start(options: {
    onLevel?: (level: AudioRecordLevel) => void;
    latencyMs?: number;
  } = {}): Promise<{ estimatedLatencyMs: number }> {
    if (this.active) throw new AudioRecordError('unknown', 'Recorder already active');
    if (typeof window === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        throw new AudioRecordError('insecureContext');
      }
      throw new AudioRecordError('unsupported');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (err) {
      throw new AudioRecordError(classifyRecordError(err), err instanceof Error ? err.message : undefined);
    }

    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) {
      stream.getTracks().forEach((tr) => tr.stop());
      throw new AudioRecordError('unsupported');
    }

    const ctx = new Ctor();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    this.stream = stream;
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate || 48000;
    this.latencyMs = Number.isFinite(options.latencyMs) ? Number(options.latencyMs) : 0;
    this.chunks = [];
    this.totalSamples = 0;

    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.chunks.push(copy);
      this.totalSamples += copy.length;

      if (options.onLevel) {
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < input.length; i++) {
          const v = Math.abs(input[i]);
          sumSq += v * v;
          if (v > peak) peak = v;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, input.length));
        options.onLevel({ rms: Math.min(1, rms * 2.5), peak: Math.min(1, peak), clipping: peak >= 0.97 });
      }
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.source = source;
    this.processor = processor;
    this.silentGain = silentGain;
    this.active = true;

    return { estimatedLatencyMs: this.estimatedLatencyMs };
  }

  public async stop(): Promise<AudioRecordResult> {
    if (!this.active) {
      throw new AudioRecordError('unknown', 'Recorder is not active');
    }
    this.active = false;
    const sampleRate = this.sampleRate;
    const latencyMs = this.latencyMs;
    const chunks = this.chunks;
    const totalSamples = this.totalSamples;
    this.chunks = [];
    this.totalSamples = 0;

    await this.teardown();

    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    const compensated = trimLeadingPcmSamples(merged, sampleRate, latencyMs);
    const blob = encodePcmToWavBlob(compensated, sampleRate);
    const durationSec = Math.round((compensated.length / Math.max(1, sampleRate)) * 1000) / 1000;
    return {
      blob,
      durationSec: Math.max(0.05, durationSec),
      sampleRate,
      appliedLatencyMs: latencyMs,
    };
  }

  public async cancel(): Promise<void> {
    this.active = false;
    this.chunks = [];
    this.totalSamples = 0;
    await this.teardown();
  }

  private async teardown(): Promise<void> {
    try {
      if (this.processor) this.processor.onaudioprocess = null;
      this.source?.disconnect();
      this.processor?.disconnect();
      this.silentGain?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this.source = null;
    this.processor = null;
    this.silentGain = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      await ctx.close().catch(() => {});
    }
  }
}
