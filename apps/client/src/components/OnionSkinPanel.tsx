import React, { useEffect, useRef, useState } from 'react';
import { Lightbulb, LightbulbOff } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  type AnimationEngine,
  MAX_ONION,
  ONION_MODES,
  type OnionMode,
  type OnionSkinConfig,
  evenOnionFades,
  onionFadeAt,
  sameOnionConfig,
} from '../engine/AnimationEngine';
import { AtelierSwitch } from './AtelierSwitch';

type Side = 'prev' | 'next';

/** The settings a fresh install starts from (what 還原 goes back to) */
const RESET_ONION: Partial<OnionSkinConfig> = {
  enabled: true, prevColor: '#ef4444', nextColor: '#10b981', opacity: 0.35, prevFramesCount: 1, nextFramesCount: 1,
  mode: 'tint', keysOnly: false, prevFades: undefined, nextFades: undefined,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** One drawing's strength as a vertical bar: drag up or down, arrow keys step 5 % */
const FadeBar: React.FC<{
  value: number; active: boolean; color: string; label: string; onChange: (v: number) => void; testId: string;
}> = ({ value, active, color, label, onChange, testId }) => {
  const ref = useRef<HTMLDivElement>(null);
  const valueAt = (clientY: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || box.height <= 0) return value;
    return Math.round(clamp01(1 - (clientY - box.top) / box.height) * 20) / 20;
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    onChange(valueAt(e.clientY));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    onChange(valueAt(e.clientY));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 0.05 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -0.05 : 0;
    if (!step) return;
    e.preventDefault();
    onChange(Math.round(clamp01(value + step) * 20) / 20);
  };
  return (
    <div ref={ref} role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}
      aria-disabled={!active} data-testid={testId} title={`${label} ${Math.round(value * 100)}%`}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onKeyDown={onKeyDown}
      style={{ touchAction: 'none' }}
      className={`relative h-20 w-full cursor-ns-resize overflow-hidden rounded-[3px] border outline-none focus-visible:ring-1 focus-visible:ring-amber-400 ${active ? 'border-neutral-600 bg-neutral-900' : 'border-neutral-800 bg-neutral-950 opacity-40'}`}>
      <div className="absolute inset-x-0 bottom-0" style={{ height: `${Math.round(value * 100)}%`, background: color, opacity: active ? 0.85 : 0.5 }} />
    </div>
  );
};

/**
 * 洋蔥皮 tab of the onion skin & light table window: on/off, look, colours and one strength
 * slider per neighbouring drawing (up to 10 each side)
 */
export const OnionSkinPanel: React.FC<{ engine: AnimationEngine }> = ({ engine }) => {
  const { t } = useI18n();
  const a = t.animation;
  const [onion, setOnion] = useState<OnionSkinConfig>(() => engine.getOnionSkinConfig());

  useEffect(() => {
    setOnion(engine.getOnionSkinConfig());
    return engine.onFrameChange(() => {
      const next = engine.getOnionSkinConfig();
      setOnion((prev) => (sameOnionConfig(prev, next) ? prev : next));
    });
  }, [engine]);

  const update = (patch: Partial<OnionSkinConfig>) => {
    engine.setOnionSkinConfig(patch);
    setOnion(engine.getOnionSkinConfig());
  };

  const countOf = (side: Side) => (side === 'prev' ? onion.prevFramesCount : onion.nextFramesCount);
  const fadesOf = (side: Side) => (side === 'prev' ? onion.prevFades : onion.nextFades);
  const fadeKey = (side: Side) => (side === 'prev' ? 'prevFades' : 'nextFades') as 'prevFades' | 'nextFades';
  const countKey = (side: Side) => (side === 'prev' ? 'prevFramesCount' : 'nextFramesCount') as 'prevFramesCount' | 'nextFramesCount';

  /** Writes one drawing's strength; the others keep what they show now */
  const setFade = (side: Side, distance: number, value: number) => {
    const count = countOf(side);
    const own = fadesOf(side);
    const fades = Array.from({ length: MAX_ONION }, (_, i) => onionFadeAt(own, i + 1, Math.max(count, i + 1)));
    fades[distance - 1] = value;
    update({ [fadeKey(side)]: fades, ...(distance > count ? { [countKey(side)]: distance } : {}), enabled: true });
  };

  /** Clicking a number lights the drawings up to it, or turns that one and the further ones off */
  const toggleColumn = (side: Side, distance: number) => {
    const count = countOf(side);
    update({ [countKey(side)]: distance <= count ? distance - 1 : distance, enabled: true });
  };

  const column = (side: Side, distance: number) => {
    const count = countOf(side);
    const active = onion.enabled && distance <= count;
    const value = onionFadeAt(fadesOf(side), distance, Math.max(count, distance));
    const label = (side === 'prev' ? a.onionDrawingPrev : a.onionDrawingNext).replace('{n}', String(distance));
    const color = side === 'prev' ? onion.prevColor : onion.nextColor;
    return (
      <div key={`${side}${distance}`} className="flex min-w-0 flex-1 flex-col items-center gap-1">
        <FadeBar value={value} active={active} color={color} label={label} onChange={(v) => setFade(side, distance, v)} testId={`onion-fade-${side}-${distance}`} />
        <button type="button" onClick={() => toggleColumn(side, distance)} aria-pressed={active} aria-label={label} title={label}
          data-testid={`onion-col-${side}-${distance}`}
          className={`h-4 w-full rounded-[3px] font-mono text-[9px] leading-4 transition-colors ${active ? 'text-neutral-950' : 'bg-neutral-900 text-neutral-500 hover:text-neutral-200'}`}
          style={active ? { background: color } : undefined}>
          {distance}
        </button>
      </div>
    );
  };

  const modeLabel = (m: OnionMode) => (m === 'tint' ? a.onionModeTint : m === 'shade' ? a.onionModeShade : a.onionModeOriginal);
  const preset = 'rounded-lg border border-neutral-700/80 bg-neutral-900/70 px-2 py-1 text-[11px] font-medium text-neutral-300 transition hover:bg-neutral-800 hover:text-white';

  return (
    <div className="space-y-2.5 text-xs" data-testid="onion-skin-panel">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-pressed={onion.enabled} data-testid="onion-enable-toggle" onClick={() => update({ enabled: !onion.enabled })}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold transition ${onion.enabled ? 'border-amber-400/70 bg-amber-500/20 text-amber-100' : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800'}`}>
          {onion.enabled ? <Lightbulb className="h-3.5 w-3.5" /> : <LightbulbOff className="h-3.5 w-3.5" />}
          {onion.enabled ? a.onionSkinOn : a.onionSkinOff}
        </button>
        <AtelierSwitch checked={Boolean(onion.keysOnly)} label={t.studioPlus.onionKeysOnly} title={t.studioPlus.onionKeysOnlyHint} showLabel
          testId="onion-window-keys-only" onChange={(on) => update({ keysOnly: on })} />
      </div>

      <div role="radiogroup" aria-label={a.onionMode} className="flex overflow-hidden rounded-lg border border-neutral-700/70">
        {ONION_MODES.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={(onion.mode ?? 'tint') === m} onClick={() => update({ mode: m })}
            className={`flex h-7 flex-1 items-center justify-center text-[11px] font-bold transition-colors ${(onion.mode ?? 'tint') === m ? 'bg-amber-500/15 text-amber-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
            {modeLabel(m)}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-neutral-400">
        <label className="flex items-center gap-1.5">{a.onionSkinOpacity}
          <input type="range" min="0.05" max="0.9" step="0.05" value={onion.opacity} aria-label={a.onionSkinOpacity}
            onChange={(e) => update({ opacity: parseFloat(e.target.value) })} className="h-1 w-20 cursor-pointer accent-amber-500" />
          <span className="w-8 font-mono text-[10px] text-neutral-300">{Math.round(onion.opacity * 100)}%</span>
        </label>
        <label className="flex items-center gap-1">{a.onionSkinPrev}
          <input type="color" value={onion.prevColor} onChange={(e) => update({ prevColor: e.target.value })} aria-label={a.onionSkinPrev} className="h-5 w-5 cursor-pointer rounded" />
        </label>
        <label className="flex items-center gap-1">{a.onionSkinNext}
          <input type="color" value={onion.nextColor} onChange={(e) => update({ nextColor: e.target.value })} aria-label={a.onionSkinNext} className="h-5 w-5 cursor-pointer rounded" />
        </label>
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <span className="font-semibold text-neutral-200">{a.onionPerDrawing}</span>
          <span className="font-mono text-[10px] text-neutral-500">-{onion.prevFramesCount} / +{onion.nextFramesCount}</span>
        </div>
        <div className="flex items-end gap-[2px]" data-testid="onion-fade-strip">
          {Array.from({ length: MAX_ONION }, (_, i) => column('prev', MAX_ONION - i))}
          <div className="flex w-6 shrink-0 flex-col items-center gap-1">
            <div className="flex h-20 w-full items-center justify-center rounded-[3px] border border-amber-400/60 bg-amber-500/10 text-[9px] font-bold text-amber-200 [writing-mode:vertical-rl]">{a.onionCurrent}</div>
            <div className="h-4" />
          </div>
          {Array.from({ length: MAX_ONION }, (_, i) => column('next', i + 1))}
        </div>
        <p className="mt-1 text-[10px] leading-snug text-neutral-500">{a.onionPerDrawingHint}</p>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={preset} data-testid="onion-preset-even"
          onClick={() => update({ prevFades: undefined, nextFades: undefined, enabled: true })}>{a.onionPresetEven}</button>
        <button type="button" className={preset} data-testid="onion-preset-nearest"
          onClick={() => update({ prevFramesCount: 1, nextFramesCount: 1, prevFades: [1], nextFades: [1], enabled: true })}>{a.onionPresetNearest}</button>
        <button type="button" className={preset} data-testid="onion-preset-full"
          onClick={() => update({ prevFades: evenOnionFades(MAX_ONION).map(() => 1), nextFades: evenOnionFades(MAX_ONION).map(() => 1), enabled: true })}>{a.onionPresetFull}</button>
        <button type="button" className={preset} data-testid="onion-preset-reset" onClick={() => update(RESET_ONION)}>{a.onionPresetReset}</button>
      </div>
    </div>
  );
};
