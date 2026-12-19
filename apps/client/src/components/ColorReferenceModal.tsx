import React, { useEffect, useRef, useState } from 'react';
import { computeColorStats, labToRgb, type ColorStats, type FilterValues } from '@atelier/shared';
import { Check, Eye, ImagePlus, Palette } from 'lucide-react';
import { ToolWindow } from './workspace/ToolWindow';
import { FilterTargetBar, type FilterTargetOptions } from './FilterTargetBar';
import { useI18n } from '../context/I18nContext';

/** 'canvas' = the visible picture, 'layer:<id>' = one layer, 'image' = an uploaded picture */
type ReferenceChoice = 'canvas' | 'image' | `layer:${string}`;

interface ColorReferenceModalProps {
  isOpen: boolean;
  busy: boolean;
  target?: FilterTargetOptions;
  /** Layers that can serve as the reference (the active one excluded) */
  layers: { id: string; name: string }[];
  /** Lab statistics of a layer, or of the visible canvas for null */
  readStats: (layerId: string | null) => Promise<ColorStats | null>;
  /** Statistics of the pixels the filter will change */
  readSourceStats: () => Promise<ColorStats | null>;
  onClose: () => void;
  onApply: (values: FilterValues) => Promise<boolean>;
  onPreview?: (values: FilterValues | null) => void;
}

const statsSwatch = (stats: ColorStats | null) => {
  if (!stats) return 'transparent';
  const [r, g, b] = labToRgb(stats.mean[0], stats.mean[1], stats.mean[2]);
  return `rgb(${r}, ${g}, ${b})`;
};

/** Four swatches across the reference's lightness spread, for a quick look at its mood */
const statsRamp = (stats: ColorStats | null) => {
  if (!stats) return 'transparent';
  const stops = [-1.2, -0.4, 0.4, 1.2].map((k) => {
    const [r, g, b] = labToRgb(
      Math.max(0, Math.min(100, stats.mean[0] + k * stats.std[0])),
      stats.mean[1] + k * stats.std[1] * 0.5,
      stats.mean[2] + k * stats.std[2] * 0.5,
    );
    return `rgb(${r}, ${g}, ${b})`;
  });
  return `linear-gradient(to right, ${stops.join(', ')})`;
};

async function statsFromImageFile(file: File): Promise<{ stats: ColorStats | null; url: string }> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { stats: null, url };
  ctx.drawImage(img, 0, 0, w, h);
  return { stats: computeColorStats(ctx.getImageData(0, 0, w, h).data), url };
}

export const ColorReferenceModal: React.FC<ColorReferenceModalProps> = ({
  isOpen, busy, target, layers, readStats, readSourceStats, onClose, onApply, onPreview,
}) => {
  const { t } = useI18n();
  const [choice, setChoice] = useState<ReferenceChoice | null>(null);
  const [refStats, setRefStats] = useState<ColorStats | null>(null);
  const [srcStats, setSrcStats] = useState<ColorStats | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [strength, setStrength] = useState(0.8);
  const [keepLightness, setKeepLightness] = useState(false);
  const [livePreview, setLivePreview] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const request = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    let live = true;
    void readSourceStats().then((s) => { if (live) setSrcStats(s); });
    return () => { live = false; };
  }, [isOpen, readSourceStats, target?.targetKey, target?.applyToNewLayer, target?.includeBackground]);

  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);

  const pickLayer = (next: ReferenceChoice) => {
    const seq = ++request.current;
    setChoice(next);
    setError(null);
    void readStats(next === 'canvas' ? null : next.slice('layer:'.length)).then((s) => {
      if (seq !== request.current) return;
      setRefStats(s);
      if (!s) setError(t.studio.colorRefEmpty);
    });
  };

  const pickImage = async (file: File) => {
    const seq = ++request.current;
    setChoice('image');
    setError(null);
    try {
      const { stats, url } = await statsFromImageFile(file);
      if (seq !== request.current) { URL.revokeObjectURL(url); return; }
      setImageUrl(url);
      setRefStats(stats);
      if (!stats) setError(t.studio.colorRefEmpty);
    } catch {
      if (seq === request.current) setError(t.studio.colorRefEmpty);
    }
  };

  const values: FilterValues | null = refStats && srcStats
    ? { source: srcStats, reference: refStats, strength, keepLightness } as unknown as FilterValues
    : null;

  useEffect(() => {
    if (!isOpen || busy || !onPreview) return;
    if (!livePreview || !values) {
      onPreview(null);
      return;
    }
    const timer = setTimeout(() => onPreview(values), 160);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, busy, livePreview, refStats, srcStats, strength, keepLightness, onPreview]);

  if (!isOpen) return null;

  const handleCancel = () => {
    onPreview?.(null);
    onClose();
  };
  const handleConfirm = async () => {
    if (busy || !values) return;
    if (!await onApply(values)) return;
    onPreview?.(null);
    onClose();
  };

  const selectValue = choice && choice !== 'image' ? choice : '';

  return (
    <ToolWindow id="color-reference" title={t.studio.colorRefTitle} icon={<Palette />} onClose={handleCancel}
      initial={{ x: -352, y: 96, w: 340, h: 0 }} minW={300}
      footer={(
        <>
          <button type="button" onClick={handleCancel} className="atelier-btn atelier-btn--ghost">{t.common.cancel}</button>
          <button type="button" data-testid="color-ref-apply" onClick={handleConfirm} disabled={busy || !values} className="atelier-btn atelier-btn--primary">
            <Check />{busy ? t.common.processing : t.common.apply}
          </button>
        </>
      )}>
      <div className="space-y-3" data-testid="color-reference-window">
        <p className="text-[11px] leading-snug text-neutral-400">{t.studio.colorRefHint}</p>
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-neutral-300">{t.studio.colorRefSource}</div>
          <div className="flex gap-1.5">
            <select
              aria-label={t.studio.colorRefSource}
              data-testid="color-ref-layer"
              value={selectValue}
              onChange={(e) => { if (e.target.value) pickLayer(e.target.value as ReferenceChoice); }}
              className="atelier-field h-7 min-w-0 flex-1 px-2 text-xs"
            >
              <option value="" disabled>{t.studio.colorRefPick}</option>
              <option value="canvas">{t.studio.colorRefCanvas}</option>
              {layers.map((layer) => (
                <option key={layer.id} value={`layer:${layer.id}`}>{t.studio.colorRefLayerPrefix}{layer.name}</option>
              ))}
            </select>
            <button type="button" data-testid="color-ref-image" onClick={() => fileRef.current?.click()}
              className={`atelier-btn shrink-0 ${choice === 'image' ? 'atelier-btn--primary' : ''}`}>
              <ImagePlus />{t.studio.colorRefImage}
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" aria-label={t.studio.colorRefImage}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickImage(f); e.target.value = ''; }} />
          </div>
          {choice === 'image' && imageUrl && (
            <img src={imageUrl} alt="" className="max-h-28 w-full rounded-lg border border-neutral-700 object-contain" />
          )}
          <div className="flex items-center gap-2">
            <span className="h-6 w-6 shrink-0 rounded-md border border-neutral-700" style={{ background: statsSwatch(srcStats) }} />
            <span className="text-neutral-500">→</span>
            <span className="h-6 w-6 shrink-0 rounded-md border border-neutral-700" style={{ background: statsSwatch(refStats) }} />
            <span className="h-3 min-w-0 flex-1 rounded-full border border-neutral-800" data-testid="color-ref-ramp" style={{ background: statsRamp(refStats) }} />
          </div>
          {error && <p className="text-[11px] text-amber-300">{error}</p>}
        </div>

        <label className="flex items-center gap-2 text-[11px] text-neutral-400">
          <span className="shrink-0">{t.toolOptions.strength}</span>
          <input type="range" min="0" max="1" step="0.01" value={strength} data-testid="color-ref-strength"
            onChange={(e) => setStrength(parseFloat(e.target.value))} className="h-1.5 min-w-0 flex-1 cursor-pointer" />
          <span className="w-9 text-right font-mono tabular-nums text-neutral-200">{Math.round(strength * 100)}%</span>
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-300">
          <input type="checkbox" checked={keepLightness} onChange={(e) => setKeepLightness(e.target.checked)} />
          {t.studio.colorRefKeepLightness}
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-300">
          <input type="checkbox" checked={livePreview} onChange={(e) => setLivePreview(e.target.checked)} />
          <Eye className="h-3.5 w-3.5 text-neutral-400" />{t.common.preview}
        </label>
        <FilterTargetBar target={target} busy={busy} />
      </div>
    </ToolWindow>
  );
};
