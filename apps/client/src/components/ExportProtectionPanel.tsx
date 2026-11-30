import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useWheelStep } from '../hooks/useWheelStep';
import {
  NOISE_SHIELD_LEVELS,
  WATERMARK_CORNERS,
  WATERMARK_IMAGE_MAX_BYTES,
  WATERMARK_TEXT_MAX,
  computeWatermarkPlacements,
  deleteWatermarkPreset,
  isWatermarkActive,
  loadWatermarkPresets,
  normalizeWatermark,
  prepareWatermarkMark,
  saveWatermarkPreset,
  type ExportProtectionSettings,
  type NoiseShieldLevel,
  type WatermarkCorner,
  type WatermarkPreset,
  type WatermarkSettings,
} from '../engine/exportWatermark';
import { AtelierSwitch } from './AtelierSwitch';
import { OverlayPresence } from './OverlayPresence';

const CORNER_KEY: Record<WatermarkCorner, 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight'> = {
  'top-left': 'topLeft', 'top-right': 'topRight', 'bottom-left': 'bottomLeft', 'bottom-right': 'bottomRight',
};
const CORNER_GLYPH: Record<WatermarkCorner, string> = { 'top-left': '↖', 'top-right': '↗', 'bottom-left': '↙', 'bottom-right': '↘' };

const segment = (active: boolean) => `min-h-7 min-w-0 flex-1 truncate rounded-md px-2 text-[11px] font-medium transition ${active
  ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800'}`;

const Slider: React.FC<{
  label: string; value: number; min: number; max: number; step: number; display: string; testId: string; onChange: (v: number) => void;
}> = ({ label, value, min, max, step, display, testId, onChange }) => {
  const ref = useRef<HTMLLabelElement>(null);
  useWheelStep(ref, (steps) => {
    const next = Math.max(min, Math.min(max, Math.round((value + steps * step) * 1000) / 1000));
    if (next !== value) onChange(next);
  });
  return (
    <label ref={ref} className="flex min-w-0 items-center gap-2 text-[11px] text-neutral-300">
      <span className="w-16 shrink-0 truncate" title={label}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))} className="h-1.5 min-w-0 flex-1" />
      <span className="w-11 shrink-0 text-right font-mono tabular-nums text-neutral-400">{display}</span>
    </label>
  );
};

/** The watermark over a stand-in picture of the export's shape, drawn with the same layout as the export */
const WatermarkPreview: React.FC<{ settings: WatermarkSettings; aspect: number; label: string }> = ({ settings, aspect, label }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || 280;
    const cssH = Math.round(Math.min(150, Math.max(70, cssW / Math.max(0.3, aspect))));
    canvas.style.height = `${cssH}px`;
    const w = Math.round(cssW * ratio);
    const h = Math.round(cssH * ratio);
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#3b4a6b');
    grad.addColorStop(0.55, '#c08a5b');
    grad.addColorStop(1, '#f1e6d2');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    if (!isWatermarkActive(settings)) return;
    void prepareWatermarkMark(settings, w, h).then((mark) => {
      if (cancelled || !mark) return;
      const stamp = document.createElement('canvas');
      stamp.width = mark.width;
      stamp.height = mark.height;
      const sctx = stamp.getContext('2d');
      if (!sctx) return;
      const image = sctx.createImageData(mark.width, mark.height);
      image.data.set(mark.rgba);
      sctx.putImageData(image, 0, 0);
      ctx.save();
      ctx.globalAlpha = settings.opacity;
      for (const { cx, cy } of computeWatermarkPlacements(w, h, mark.width, mark.height, settings)) {
        ctx.setTransform(1, 0, 0, 1, cx, cy);
        ctx.rotate((settings.angle * Math.PI) / 180);
        ctx.drawImage(stamp, -mark.width / 2, -mark.height / 2);
      }
      ctx.restore();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [settings, aspect]);
  return <canvas ref={ref} role="img" aria-label={label} data-testid="export-watermark-preview" className="block w-full rounded-md border border-neutral-800" />;
};

/** 作品保護: watermark (text / PNG, corner or tiled, saved presets) and Noise Shield, for flat exports */
export const ExportProtectionPanel: React.FC<{
  value: ExportProtectionSettings;
  onChange: (next: ExportProtectionSettings) => void;
  /** width / height of the picture being exported */
  aspect: number;
}> = ({ value, onChange, aspect }) => {
  const { t } = useI18n();
  const p = t.exportProtect;
  const wm = value.watermark;
  const [presets, setPresets] = useState<WatermarkPreset[]>(loadWatermarkPresets);
  const [presetName, setPresetName] = useState('');
  const [imageError, setImageError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = (next: Partial<WatermarkSettings>) => onChange({ ...value, watermark: normalizeWatermark({ ...wm, ...next }) });

  const pickImage = async (file: File | undefined) => {
    setImageError(null);
    if (!file) return;
    if (file.type !== 'image/png') return setImageError(p.imageInvalid);
    if (file.size > WATERMARK_IMAGE_MAX_BYTES) return setImageError(p.imageTooLarge);
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    patch({ imageDataUrl: url, kind: 'image' });
  };

  return (
    <section className="atelier-p4-reveal space-y-2 rounded-md border border-neutral-800 bg-neutral-900/50 p-2.5" data-testid="export-protect"
      aria-label={p.title}>
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-neutral-200">
        <ShieldCheck aria-hidden className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
        <span className="min-w-0 truncate">{p.title}</span>
      </div>

      <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-neutral-300">
        <span className="min-w-0 truncate" title={p.watermarkHint}>{p.watermark}</span>
        <AtelierSwitch testId="export-watermark-toggle" checked={wm.enabled} label={p.watermark} title={p.watermarkHint}
          onChange={(enabled) => patch({ enabled })} />
      </div>
      <OverlayPresence open={wm.enabled} kind="popover">
        <div className="atelier-p4-reveal space-y-2" data-testid="export-watermark-options">
          <div role="radiogroup" aria-label={p.watermark} className="flex gap-1 rounded-lg border border-neutral-800 bg-neutral-950/50 p-0.5">
            {(['text', 'image'] as const).map((kind) => (
              <button key={kind} type="button" role="radio" aria-checked={wm.kind === kind} data-testid={`export-watermark-kind-${kind}`}
                onClick={() => patch({ kind })} className={segment(wm.kind === kind)}>
                {kind === 'text' ? p.kindText : p.kindImage}
              </button>
            ))}
          </div>
          {wm.kind === 'text' ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <input type="text" value={wm.text} maxLength={WATERMARK_TEXT_MAX} aria-label={p.text} placeholder={p.textPlaceholder}
                data-testid="export-watermark-text" onChange={(e) => patch({ text: e.target.value })}
                className="atelier-field h-7 min-w-0 flex-1 px-2 text-[11px]" />
              <input type="color" value={wm.color} aria-label={p.color} title={p.color} data-testid="export-watermark-color"
                onChange={(e) => patch({ color: e.target.value })} className="h-7 w-9 shrink-0 cursor-pointer rounded border border-neutral-700 bg-neutral-950" />
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <button type="button" onClick={() => fileRef.current?.click()} data-testid="export-watermark-choose"
                  className="atelier-btn !h-7 min-w-0 shrink !px-2 text-[11px]"><Upload className="h-3.5 w-3.5" /><span className="truncate">{p.chooseImage}</span></button>
                {wm.imageDataUrl && <>
                  <img src={wm.imageDataUrl} alt="" className="h-7 w-14 shrink-0 rounded border border-neutral-700 bg-neutral-700 object-contain" />
                  <button type="button" aria-label={p.clearImage} title={p.clearImage} onClick={() => patch({ imageDataUrl: null })}
                    className="atelier-icon-btn h-7 w-7 shrink-0"><X className="h-3.5 w-3.5" /></button>
                </>}
                <input ref={fileRef} type="file" accept="image/png" className="hidden" data-testid="export-watermark-file"
                  onChange={(e) => { void pickImage(e.target.files?.[0]); e.target.value = ''; }} />
              </div>
              <p className={`text-[10px] leading-snug ${imageError ? 'text-rose-300' : 'text-neutral-500'}`} role={imageError ? 'alert' : undefined}>
                {imageError ?? p.imageHint}
              </p>
            </div>
          )}
          <div role="radiogroup" aria-label={p.layout} className="flex gap-1 rounded-lg border border-neutral-800 bg-neutral-950/50 p-0.5">
            {(['corner', 'tile'] as const).map((layout) => (
              <button key={layout} type="button" role="radio" aria-checked={wm.layout === layout} data-testid={`export-watermark-layout-${layout}`}
                onClick={() => patch({ layout, angle: layout === 'tile' && wm.layout !== 'tile' && wm.angle === 0 ? -30 : wm.angle })}
                className={segment(wm.layout === layout)}>
                {layout === 'corner' ? p.layoutCorner : p.layoutTile}
              </button>
            ))}
          </div>
          {wm.layout === 'corner' && (
            <div role="radiogroup" aria-label={p.layoutCorner} className="grid grid-cols-4 gap-1">
              {WATERMARK_CORNERS.map((corner) => (
                <button key={corner} type="button" role="radio" aria-checked={wm.corner === corner} aria-label={p.corners[CORNER_KEY[corner]]}
                  title={p.corners[CORNER_KEY[corner]]} data-testid={`export-watermark-corner-${corner}`} onClick={() => patch({ corner })}
                  className={`h-7 rounded-md border text-sm ${wm.corner === corner ? 'border-indigo-400 bg-indigo-600/80 text-white' : 'border-neutral-700 text-neutral-300 hover:bg-neutral-800'}`}>
                  {CORNER_GLYPH[corner]}
                </button>
              ))}
            </div>
          )}
          <Slider label={p.angle} testId="export-watermark-angle" value={wm.angle} min={-90} max={90} step={1} display={`${wm.angle}°`}
            onChange={(angle) => patch({ angle })} />
          <Slider label={p.opacity} testId="export-watermark-opacity" value={Math.round(wm.opacity * 100)} min={5} max={100} step={1}
            display={`${Math.round(wm.opacity * 100)}%`} onChange={(v) => patch({ opacity: v / 100 })} />
          <Slider label={p.size} testId="export-watermark-size" value={Math.round(wm.scale * 100)} min={2} max={50} step={1}
            display={`${Math.round(wm.scale * 100)}%`} onChange={(v) => patch({ scale: v / 100 })} />
          {wm.layout === 'tile' && (
            <Slider label={p.spacing} testId="export-watermark-spacing" value={wm.spacing} min={1} max={4} step={0.1}
              display={`${wm.spacing.toFixed(1)}×`} onChange={(spacing) => patch({ spacing })} />
          )}
          <WatermarkPreview settings={wm} aspect={aspect} label={p.preview} />
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <select aria-label={p.presets} data-testid="export-watermark-preset" value=""
              onChange={(e) => {
                const preset = presets.find((item) => item.name === e.target.value);
                if (preset) onChange({ ...value, watermark: { ...preset.settings, enabled: true } });
              }}
              className="atelier-field h-7 min-w-0 flex-1 basis-32 px-1.5 text-[11px]">
              <option value="">{p.presetNone}</option>
              {presets.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
            <input type="text" value={presetName} maxLength={40} placeholder={p.presetName} aria-label={p.presetName}
              data-testid="export-watermark-preset-name" onChange={(e) => setPresetName(e.target.value)}
              className="atelier-field h-7 min-w-0 flex-1 basis-24 px-2 text-[11px]" />
            <button type="button" disabled={!presetName.trim()} data-testid="export-watermark-preset-save"
              onClick={() => { setPresets(saveWatermarkPreset(presetName, wm)); setPresetName(''); }}
              className="atelier-btn !h-7 shrink-0 !px-2 text-[11px] disabled:opacity-40">{p.savePreset}</button>
            {presets.length > 0 && (
              <button type="button" aria-label={p.deletePreset} title={p.deletePreset} data-testid="export-watermark-preset-delete"
                onClick={() => setPresets(deleteWatermarkPreset(presets[0].name))}
                className="atelier-icon-btn h-7 w-7 shrink-0"><Trash2 className="h-3.5 w-3.5" /></button>
            )}
          </div>
        </div>
      </OverlayPresence>

      <div className="space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-neutral-300">
          <span className="min-w-0 shrink truncate" title={p.noiseHint}>{p.noise}</span>
          <div role="radiogroup" aria-label={p.noise} className="ml-auto flex min-w-0 flex-1 basis-48 gap-1 rounded-lg border border-neutral-800 bg-neutral-950/50 p-0.5">
            {NOISE_SHIELD_LEVELS.map((level: NoiseShieldLevel) => (
              <button key={level} type="button" role="radio" aria-checked={value.noise === level} data-testid={`export-noise-${level}`}
                onClick={() => onChange({ ...value, noise: level })} className={segment(value.noise === level)}>
                {p.noiseLevels[level]}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[10px] leading-snug text-neutral-500">{p.noiseHint}</p>
      </div>
    </section>
  );
};
