import React, { useRef } from 'react';
import {
  PAPER_TEXTURE_BLEND_MODES,
  PAPER_TEXTURE_KINDS,
  PAPER_TEXTURE_MAX_SCALE,
  PAPER_TEXTURE_MIN_SCALE,
  type CanvasPaperTexture,
  type PaperTextureBlendMode,
  type PaperTextureKind,
} from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { useWheelStep } from '../hooks/useWheelStep';
import { PAPER_TEXTURE_SIZE, generatePaperTexture, savePaperTexture, usePaperTexture } from '../engine/paperTexture';
import { OfflineSessionStore } from '../services/offlineStore';
import { AtelierSwitch } from './AtelierSwitch';
import { OverlayPresence } from './OverlayPresence';

export const PAPER_BLEND_LABEL_KEYS: Record<PaperTextureBlendMode, 'multiply' | 'overlay' | 'softLight' | 'linearBurn'> = {
  multiply: 'multiply', overlay: 'overlay', 'soft-light': 'softLight', 'linear-burn': 'linearBurn',
};

const swatchCache = new Map<PaperTextureKind, string>();
/** A 40 px crop of the tile over light paper, for the texture buttons */
function swatchUrl(kind: PaperTextureKind): string {
  const cached = swatchCache.get(kind);
  if (cached !== undefined) return cached;
  let url = '';
  try {
    const side = 40;
    const tile = generatePaperTexture(kind);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const image = ctx.createImageData(side, side);
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const v = tile[(y * 3 % PAPER_TEXTURE_SIZE) * PAPER_TEXTURE_SIZE + (x * 3 % PAPER_TEXTURE_SIZE)];
          const p = (y * side + x) * 4;
          image.data[p] = Math.round(v * 0.98);
          image.data[p + 1] = Math.round(v * 0.96);
          image.data[p + 2] = Math.round(v * 0.92);
          image.data[p + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      url = canvas.toDataURL();
    }
  } catch {
    url = '';
  }
  swatchCache.set(kind, url);
  return url;
}

const SliderRow: React.FC<{
  label: string; value: number; min: number; max: number; step: number; display: string; testId: string;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, step, display, testId, onChange }) => {
  const ref = useRef<HTMLLabelElement>(null);
  useWheelStep(ref, (steps) => {
    const next = Math.max(min, Math.min(max, Math.round((value + steps * step) * 1000) / 1000));
    if (next !== value) onChange(next);
  });
  return (
    <label ref={ref} className="flex min-w-0 items-center gap-2 text-[11px] text-neutral-300">
      <span className="w-12 shrink-0 truncate" title={label}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))} className="h-1.5 min-w-0 flex-1" />
      <span className="w-11 shrink-0 text-right font-mono tabular-nums text-neutral-400">{display}</span>
    </label>
  );
};

/** 用紙紋理 settings, shown in the paper popover at the bottom of the layer panel */
export const PaperTextureControls: React.FC<{ canvasId: string }> = ({ canvasId }) => {
  const { t } = useI18n();
  const p = t.paperTexture;
  const settings = usePaperTexture(canvasId);
  const patch = (next: Partial<CanvasPaperTexture>) => {
    const prev = settings;
    const saved = savePaperTexture(canvasId, { ...settings, ...next });
    if (
      prev.enabled !== saved.enabled ||
      prev.kind !== saved.kind ||
      prev.scale !== saved.scale ||
      prev.strength !== saved.strength ||
      prev.blendMode !== saved.blendMode
    ) {
      OfflineSessionStore.recordPaperTextureChange(canvasId, { ...prev }, { ...saved });
    }
  };

  return (
    <div className="space-y-2 border-t border-neutral-700/60 pt-2" data-testid="paper-texture-controls">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate font-semibold text-neutral-100" title={p.toggleHint}>{p.title}</span>
        <AtelierSwitch testId="paper-texture-toggle" checked={settings.enabled} label={p.title} title={p.toggleHint}
          onChange={(enabled) => patch({ enabled })} />
      </div>
      <OverlayPresence open={settings.enabled} kind="popover">
        <div className="atelier-p4-reveal space-y-2" data-testid="paper-texture-options">
          <div role="radiogroup" aria-label={p.kind} className="grid grid-cols-6 gap-1">
            {PAPER_TEXTURE_KINDS.map((kind) => {
              const active = settings.kind === kind;
              const url = swatchUrl(kind);
              return (
                <button key={kind} type="button" role="radio" aria-checked={active} aria-label={p.kinds[kind]} title={p.kinds[kind]}
                  data-testid={`paper-texture-kind-${kind}`} onClick={() => patch({ kind })}
                  className={`aspect-square min-w-0 rounded border bg-neutral-200 bg-cover transition ${active
                    ? 'border-indigo-400 ring-2 ring-indigo-500/60' : 'border-neutral-600 hover:border-neutral-400'}`}
                  style={url ? { backgroundImage: `url(${url})` } : undefined} />
              );
            })}
          </div>
          <div className="truncate text-[11px] text-neutral-300" data-testid="paper-texture-kind-label">{p.kinds[settings.kind]}</div>
          <SliderRow label={p.scale} testId="paper-texture-scale" value={Math.round(settings.scale * 100)}
            min={PAPER_TEXTURE_MIN_SCALE * 100} max={PAPER_TEXTURE_MAX_SCALE * 100} step={5}
            display={`${Math.round(settings.scale * 100)}%`} onChange={(v) => patch({ scale: v / 100 })} />
          <SliderRow label={p.strength} testId="paper-texture-strength" value={Math.round(settings.strength * 100)}
            min={0} max={100} step={1} display={`${Math.round(settings.strength * 100)}%`} onChange={(v) => patch({ strength: v / 100 })} />
          <label className="flex min-w-0 items-center gap-2 text-[11px] text-neutral-300">
            <span className="w-12 shrink-0 truncate" title={p.blendMode}>{p.blendMode}</span>
            <select data-testid="paper-texture-blend" value={settings.blendMode} aria-label={p.blendMode}
              onChange={(e) => patch({ blendMode: e.target.value as PaperTextureBlendMode })}
              className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-neutral-100">
              {PAPER_TEXTURE_BLEND_MODES.map((mode) => (
                <option key={mode} value={mode}>{p.blendModes[PAPER_BLEND_LABEL_KEYS[mode]]}</option>
              ))}
            </select>
          </label>
          <p className="text-[10px] leading-snug text-neutral-500">{p.localHint}</p>
        </div>
      </OverlayPresence>
    </div>
  );
};
