import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import {
  HISTOGRAM_CHANNELS,
  computeChannelHistograms,
  histogramPeak,
  type ChannelHistograms,
  type ChannelLuts,
  type HistogramChannel,
  type HistogramSample,
} from '../engine/color/histogram';

const CHANNEL_COLOR: Record<HistogramChannel, { bar: string; line: string }> = {
  luminance: { bar: 'rgb(165 180 252 / .75)', line: 'rgb(253 224 71 / .95)' },
  r: { bar: 'rgb(248 113 113 / .7)', line: 'rgb(254 202 202 / .95)' },
  g: { bar: 'rgb(74 222 128 / .7)', line: 'rgb(187 247 208 / .95)' },
  b: { bar: 'rgb(96 165 250 / .75)', line: 'rgb(191 219 254 / .95)' },
};

/**
 * Luminance / R / G / B histogram of the layer (bars) with the live result of the window's settings
 * drawn over it (line), recounted on every change from a ≤ 65 536-pixel sample.
 */
export const ChannelHistogram: React.FC<{
  sample: HistogramSample | null;
  /** The window's current per-channel transfer; the line shows the result */
  luts?: ChannelLuts | null;
  /** Levels: input black / midtone / white marks, the parts outside dimmed */
  markers?: { lo: number; mid: number; hi: number } | null;
  channel?: HistogramChannel;
  onChannelChange?: (channel: HistogramChannel) => void;
  testId?: string;
}> = ({ sample, luts, markers, channel: controlled, onChannelChange, testId = 'channel-histogram' }) => {
  const { t } = useI18n();
  const h = t.channelHistogram;
  const [own, setOwn] = useState<HistogramChannel>('luminance');
  const channel = controlled ?? own;
  const ref = useRef<HTMLCanvasElement>(null);
  const input = useMemo(() => (sample ? computeChannelHistograms(sample) : null), [sample]);
  const output = useMemo<{ data: ChannelHistograms; ms: number } | null>(() => {
    if (!sample || !luts) return null;
    const start = performance.now();
    const data = computeChannelHistograms(sample, luts);
    return { data, ms: performance.now() - start };
  }, [sample, luts]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const ratio = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (!w || !ch) return;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(ch * ratio);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, ch);
      const colors = CHANNEL_COLOR[channel];
      const bins = input?.[channel];
      const outBins = output?.data[channel];
      const top = Math.sqrt(Math.max(bins ? histogramPeak(bins) : 0, outBins ? histogramPeak(outBins) : 0)) || 1;
      if (bins) {
        ctx.fillStyle = colors.bar;
        for (let v = 0; v < 256; v++) {
          const bar = (Math.sqrt(bins[v]) / top) * (ch - 3);
          if (bar > 0) ctx.fillRect((v / 256) * w, ch - bar, Math.max(1, w / 256), bar);
        }
      }
      if (markers) {
        const x = (v: number) => (v / 255) * w;
        ctx.fillStyle = 'rgb(0 0 0 / .5)';
        ctx.fillRect(0, 0, x(markers.lo), ch);
        ctx.fillRect(x(markers.hi), 0, w - x(markers.hi), ch);
        ctx.lineWidth = 1.5;
        for (const [at, color] of [[markers.lo, 'rgb(23 23 23)'], [markers.mid, 'rgb(163 163 163)'], [markers.hi, 'rgb(250 250 250)']] as const) {
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.moveTo(x(at), 0);
          ctx.lineTo(x(at), ch);
          ctx.stroke();
        }
      }
      if (outBins) {
        ctx.strokeStyle = colors.line;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        for (let v = 0; v < 256; v++) {
          const px = ((v + 0.5) / 256) * w;
          const py = ch - (Math.sqrt(outBins[v]) / top) * (ch - 3);
          if (v === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [input, output, channel, markers?.lo, markers?.mid, markers?.hi]);

  const pick = (next: HistogramChannel) => {
    if (controlled === undefined) setOwn(next);
    onChannelChange?.(next);
  };

  return (
    <div className="space-y-1" data-testid={testId}>
      <div role="group" aria-label={h.channel} className="flex min-w-0 items-center gap-1">
        {HISTOGRAM_CHANNELS.map((id) => (
          <button key={id} type="button" aria-pressed={channel === id} data-testid={`${testId}-${id}`} title={h.channels[id]}
            onClick={() => pick(id)}
            className={`h-6 min-w-0 flex-1 truncate rounded px-1 text-[10px] font-medium transition ${channel === id
              ? 'bg-indigo-600 text-white' : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800'}`}>
            {h.short[id]}
          </button>
        ))}
      </div>
      <canvas ref={ref} role="img" aria-label={`${h.title} · ${h.channels[channel]}`} data-testid={`${testId}-canvas`}
        data-histogram-ms={output ? output.ms.toFixed(3) : ''} data-histogram-samples={sample?.count ?? 0}
        className="atelier-filter-item block h-16 w-full rounded-md border border-neutral-800 bg-neutral-950/60" />
      {output && <p className="sr-only">{h.liveHint}</p>}
    </div>
  );
};
