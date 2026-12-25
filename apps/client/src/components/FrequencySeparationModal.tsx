import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers } from 'lucide-react';
import { computeFrequencySeparation, recombineFrequencySeparation } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { AtelierModal, modalButton } from './AtelierModal';

export type FreqSepPreviewMode = 'original' | 'low' | 'high' | 'recombined';

interface FrequencySeparationModalProps {
  layerName: string;
  previewImage: { width: number; height: number; data: Uint8ClampedArray } | null;
  busy?: boolean;
  progress?: number;
  onApply: (radius: number) => void;
  onClose: () => void;
}

/**
 * 頻率分離對話框 (Order 21): previews low-frequency colour, high-frequency texture,
 * and recombined verification (`<= 1` per channel error) before creating the grouped layers.
 */
export const FrequencySeparationModal: React.FC<FrequencySeparationModalProps> = ({
  layerName,
  previewImage,
  busy = false,
  progress = 0,
  onApply,
  onClose,
}) => {
  const { t } = useI18n();
  const fs = t.studio.freqSep;
  const [radius, setRadius] = useState(4);
  const [mode, setMode] = useState<FreqSepPreviewMode>('high');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const separated = useMemo(() => {
    if (!previewImage || previewImage.width <= 0 || previewImage.height <= 0) return null;
    return computeFrequencySeparation(previewImage.data, previewImage.width, previewImage.height, radius);
  }, [previewImage, radius]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !previewImage) return;
    canvas.width = previewImage.width;
    canvas.height = previewImage.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let src: Uint8Array | Uint8ClampedArray = previewImage.data;
    if (separated) {
      if (mode === 'low') src = separated.low;
      else if (mode === 'high') src = separated.high;
      else if (mode === 'recombined') src = recombineFrequencySeparation(separated.low, separated.high);
    }
    const img = ctx.createImageData(previewImage.width, previewImage.height);
    // Unpremultiply onto image data so CSS checkerboard background displays accurately
    for (let i = 0; i < src.length; i += 4) {
      const a = src[i + 3];
      if (a === 0) continue;
      const inv = 255 / a;
      img.data[i] = Math.min(255, Math.round(src[i] * inv));
      img.data[i + 1] = Math.min(255, Math.round(src[i + 1] * inv));
      img.data[i + 2] = Math.min(255, Math.round(src[i + 2] * inv));
      img.data[i + 3] = a;
    }
    ctx.putImageData(img, 0, 0);
  }, [previewImage, separated, mode]);

  const modes: Array<{ id: FreqSepPreviewMode; label: string }> = [
    { id: 'original', label: fs.previewOriginal },
    { id: 'low', label: fs.previewLow },
    { id: 'high', label: fs.previewHigh },
    { id: 'recombined', label: fs.previewRecombined },
  ];

  return (
    <AtelierModal
      title={`${fs.title} — ${layerName}`}
      icon={<Layers className="h-4 w-4" />}
      width="md"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className={modalButton.secondary} onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            data-testid="freq-sep-apply"
            disabled={busy || !previewImage}
            className={modalButton.primary}
            onClick={() => onApply(radius)}
          >
            {busy ? `${fs.applying} ${Math.round(progress * 100)}%` : fs.apply}
          </button>
        </>
      )}
    >
      <div className="space-y-3 text-xs text-neutral-200" data-testid="freq-sep-modal">
        <p className="text-[11px] leading-relaxed text-neutral-400">{fs.description}</p>
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={fs.previewMode}>
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              data-testid={`freq-sep-mode-${m.id}`}
              onClick={() => setMode(m.id)}
              className={`rounded-md px-2.5 py-1 text-[11px] transition ${mode === m.id ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'}`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-[repeating-conic-gradient(#1f2937_0%_25%,#111827_0%_50%)] bg-[length:16px_16px] p-2">
          {previewImage ? (
            <canvas ref={canvasRef} className="max-h-[260px] max-w-full object-contain" />
          ) : (
            <div className="py-12 text-neutral-500">{fs.emptyLayer}</div>
          )}
        </div>
        <label className="block space-y-1">
          <span className="flex justify-between text-[11px] text-neutral-300">
            <span>{fs.radius}</span>
            <span className="font-mono tabular-nums text-indigo-300">{radius.toFixed(1)} px</span>
          </span>
          <input
            type="range"
            data-testid="freq-sep-radius"
            min={0.5}
            max={40}
            step={0.5}
            value={radius}
            onChange={(e) => setRadius(Number(e.target.value))}
            className="w-full accent-indigo-400"
          />
        </label>
      </div>
    </AtelierModal>
  );
};
