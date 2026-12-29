import type { AudioCueMarker } from '@atelier/shared';
import type { LipShape } from '../utils/lipSync';

export interface LipSyncResult {
  frame: number;
  shape: LipShape;
  confidence: number;
}

interface AnalysisOptions {
  silenceThreshold?: number;
  minHoldFrames?: number;
  startFrameOffset?: number;
}

// Goertzel power at one frequency, using the windowed PCM shared by all bins.
function powerAt(samples: Float64Array, count: number, coefficient: number) {
  let prev = 0, older = 0;
  for (let i = 0; i < count; i++) {
    const next = samples[i] + coefficient * prev - older;
    older = prev;
    prev = next;
  }
  return prev * prev + older * older - coefficient * prev * older;
}

export function analyzeAudioLipSync(
  samples: Float32Array, sampleRate: number, fps: number, opts: AnalysisOptions = {}
): LipSyncResult[] {
  if (!samples.length || !Number.isFinite(sampleRate) || !Number.isFinite(fps)
      || fps <= 0 || sampleRate < fps) return [];
  const stride = sampleRate / fps;
  const size = Math.min(samples.length, Math.ceil(stride));
  const window = Float64Array.from({ length: size }, (_, i) =>
    0.54 - 0.46 * Math.cos(2 * Math.PI * i / Math.max(1, size - 1)));
  const pcm = new Float64Array(size);
  const threshold = Math.max(0, opts.silenceThreshold ?? 0.012);
  const hold = Math.max(1, Math.round(opts.minHoldFrames ?? 2));
  const offset = Math.max(0, Math.round(opts.startFrameOffset ?? 0));
  const events: LipSyncResult[] = [];
  let current: LipShape | undefined;
  let pending: LipShape | undefined;
  let streak = 0;

  function classify(start: number, count: number): Omit<LipSyncResult, 'frame'> {
    let energy = 0, crossings = 0;
    for (let i = 0; i < count; i++) {
      const value = samples[start + i];
      if (i && (value < 0) !== (samples[start + i - 1] < 0)) crossings++;
      pcm[i] = value * window[Math.floor(i * size / count)];
      energy += pcm[i] ** 2;
    }
    const rms = Math.sqrt(energy / count);
    const cutoff = threshold * (current && current !== 'closed' ? 0.8 : 1);
    if (rms <= cutoff) return { shape: 'closed', confidence: 1 - rms / (cutoff || 1) };

    // Sample DFT bins across both bands. For rounded vowels the second
    // resonance may lie below 900 Hz, so keep the lower distinct peak as F1.
    const hz = sampleRate / count;
    const step = Math.max(1, Math.round(25 / hz));
    let f1 = 0, f2 = 0, low = 0, high = 0, lowerPeak = 0, lowerPower = 0;
    for (let k = Math.ceil(250 / hz); k * hz <= Math.min(2800, sampleRate / 2); k += step) {
      const freq = k * hz;
      const power = powerAt(pcm, count, 2 * Math.cos(2 * Math.PI * k / count));
      if (freq < 900) {
        if (power > low) { low = power; f1 = freq; }
        if (freq < 700 && power > lowerPower) { lowerPeak = freq; lowerPower = power; }
      } else if (power > high) { high = power; f2 = freq; }
    }
    const zcrHz = crossings * hz / 2;
    const peak = Math.max(low, high) / (count * energy);
    if (zcrHz > 2900 || (zcrHz > 1600 && peak < 0.04)) {
      return { shape: 'closed', confidence: 0.75 };
    }
    if (lowerPower > low * 0.12 && f1 - lowerPeak > 150) f1 = lowerPeak;
    const front = high > low * 0.06 && f2 >= 1550;
    const shape = front ? (f1 < 410 ? 'I' : 'E')
      : f1 >= 655 ? 'A' : f1 >= 425 ? 'O' : 'U';
    return { shape, confidence: Math.min(1, peak * 5) };
  }

  for (let frame = 0; frame < Math.ceil(samples.length / stride); frame++) {
    const start = Math.floor(frame * stride);
    const end = Math.min(samples.length, Math.floor((frame + 1) * stride));
    if (end <= start) break;
    const { shape, confidence } = classify(start, end - start);
    streak = pending === shape ? streak + 1 : 1;
    pending = shape;
    if (current === shape || (current && streak < hold)) continue;
    // Backdate confirmed transitions to their onset without shortening the first hold.
    const onset = current ? Math.max(frame - streak + 1, events[events.length - 1].frame - offset + hold) : frame;
    if (onset > frame) continue;
    events.push({ frame: offset + onset, shape, confidence });
    current = shape;
  }
  return events;
}

export function lipSyncResultsToCueMarkers(
  results: readonly LipSyncResult[], existingMarkers: readonly AudioCueMarker[] = [],
  opts: { maxMarkers?: number } = {}
): AudioCueMarker[] {
  const markers = existingMarkers.filter(m => !m.mouthShape || m.mouthShape === 'note');
  const ids = new Set(markers.map(m => m.id));
  for (const { frame, shape } of results) {
    if (markers.length >= (opts.maxMarkers ?? Infinity)) break;
    let id = `lip_${frame}`;
    while (ids.has(id)) id += '_';
    ids.add(id);
    markers.push({ id, frame, label: '', mouthShape: shape });
  }
  return markers.sort((a, b) => a.frame - b.frame);
}
