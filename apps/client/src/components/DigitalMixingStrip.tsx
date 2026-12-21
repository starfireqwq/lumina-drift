import React, { useMemo, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { normalizeHexColor } from '../utils/colorPaletteIO';
import { hexToRgba, rgbaToHex } from '../utils/mixingPadEngine';
import { oklchToRgb, rgbToOklch } from '../engine/color/oklch';

export type MixingStripSpace = 'oklch' | 'rgb';

const STORAGE_KEY = 'lumina_digital_mixing_strip_v1';

interface StoredStrip {
  left: string;
  right: string;
  steps: number;
  space: MixingStripSpace;
}

/** Pure interpolation helper so unit tests can verify both OKLCH perceptual and linear RGB strips. */
export function buildMixingStripSwatches(
  leftHex: string,
  rightHex: string,
  steps: number,
  space: MixingStripSpace = 'oklch',
): string[] {
  const count = Math.max(2, Math.min(25, Math.round(steps)));
  const a = hexToRgba(normalizeHexColor(leftHex) ?? '#ef4444');
  const b = hexToRgba(normalizeHexColor(rightHex) ?? '#3b82f6');
  const out: string[] = [];

  if (space === 'oklch') {
    const [la, ca, ha] = rgbToOklch([a.r, a.g, a.b]);
    const [lb, cb, hb] = rgbToOklch([b.r, b.g, b.b]);
    let dh = hb - ha;
    if (dh > 180) dh -= 360;
    if (dh < -180) dh += 360;
    // Avoid wild hue swings when either endpoint is achromatic
    const useLeftHue = ca > 0.004;
    const useRightHue = cb > 0.004;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const l = la + (lb - la) * t;
      const c = ca + (cb - ca) * t;
      const h = !useLeftHue && !useRightHue
        ? 0
        : !useLeftHue
          ? hb
          : !useRightHue
            ? ha
            : (ha + dh * t + 360) % 360;
      const [r, g, bVal] = oklchToRgb([l, c, h]);
      out.push(rgbaToHex(r, g, bVal));
    }
    return out;
  }

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    out.push(
      rgbaToHex(
        Math.round(a.r + (b.r - a.r) * t),
        Math.round(a.g + (b.g - a.g) * t),
        Math.round(a.b + (b.b - a.b) * t),
      ),
    );
  }
  return out;
}

function loadStrip(): StoredStrip {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (parsed && typeof parsed === 'object') {
      return {
        left: normalizeHexColor(parsed.left) ?? '#f97316',
        right: normalizeHexColor(parsed.right) ?? '#3b82f6',
        steps: typeof parsed.steps === 'number' ? Math.max(5, Math.min(13, parsed.steps)) : 9,
        space: parsed.space === 'rgb' ? 'rgb' : 'oklch',
      };
    }
  } catch { /* ignore */ }
  return { left: '#f97316', right: '#3b82f6', steps: 9, space: 'oklch' };
}

export interface DigitalMixingStripProps {
  currentColor: string;
  onPickColor: (hex: string) => void;
}

export const DigitalMixingStrip: React.FC<DigitalMixingStripProps> = ({ currentColor, onPickColor }) => {
  const { t: { studio } } = useI18n();
  const [strip, setStrip] = useState<StoredStrip>(loadStrip);

  const updateStrip = (patch: Partial<StoredStrip>) => {
    setStrip((prev) => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const swatches = useMemo(
    () => buildMixingStripSwatches(strip.left, strip.right, strip.steps, strip.space),
    [strip.left, strip.right, strip.steps, strip.space],
  );

  const setEndpoint = (side: 'left' | 'right') => {
    const normalized = normalizeHexColor(currentColor);
    if (!normalized) return;
    updateStrip({ [side]: normalized });
  };

  return (
    <section
      data-testid="digital-mixing-strip"
      aria-label={studio.digitalMixingStrip}
      className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-1.5"
    >
      <div className="flex items-center justify-between gap-1 text-[10px]">
        <span className="truncate font-medium text-neutral-200">{studio.digitalMixingStrip}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="mixing-strip-space"
            onClick={() => updateStrip({ space: strip.space === 'oklch' ? 'rgb' : 'oklch' })}
            className="rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 font-mono text-[9px] text-neutral-300 hover:text-white"
            title={studio.mixingStripSpaceHint}
          >
            {strip.space.toUpperCase()}
          </button>
          <button
            type="button"
            data-testid="mixing-strip-steps"
            onClick={() => updateStrip({ steps: strip.steps === 5 ? 9 : strip.steps === 9 ? 13 : 5 })}
            className="rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 font-mono text-[9px] text-neutral-300 hover:text-white"
            title={studio.mixingStripStepsHint}
          >
            {strip.steps}
          </button>
          <button
            type="button"
            data-testid="mixing-strip-swap"
            onClick={() => updateStrip({ left: strip.right, right: strip.left })}
            title={studio.mixingStripSwap}
            className="flex h-5 w-5 items-center justify-center rounded border border-neutral-700 bg-neutral-800 text-neutral-300 hover:text-white"
          >
            <ArrowLeftRight className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="mixing-strip-set-left"
          onClick={() => setEndpoint('left')}
          title={studio.mixingStripSetLeft}
          className="h-6 w-6 shrink-0 rounded border border-white/25 shadow-inner transition hover:scale-105"
          style={{ backgroundColor: strip.left }}
        />
        <div className="flex h-6 flex-1 overflow-hidden rounded border border-neutral-700">
          {swatches.map((hex, index) => (
            <button
              key={`${index}-${hex}`}
              type="button"
              data-testid={`mixing-strip-swatch-${index}`}
              onClick={() => onPickColor(hex)}
              title={hex}
              className="h-full flex-1 transition hover:z-10 hover:scale-y-110 hover:ring-1 hover:ring-white/80"
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
        <button
          type="button"
          data-testid="mixing-strip-set-right"
          onClick={() => setEndpoint('right')}
          title={studio.mixingStripSetRight}
          className="h-6 w-6 shrink-0 rounded border border-white/25 shadow-inner transition hover:scale-105"
          style={{ backgroundColor: strip.right }}
        />
      </div>
    </section>
  );
};
