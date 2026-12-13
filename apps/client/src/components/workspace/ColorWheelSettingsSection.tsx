import React from 'react';
import { CircleDot, RotateCcw } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  COLOR_WHEEL_OFFSET_PRESETS,
  DEFAULT_COLOR_WHEEL_LAYOUT,
  saveColorWheelLayout,
  useColorWheelLayout,
} from '../../engine/color/colorWheelLayout';
import { grayscaleFilterStyle } from '../../engine/color/grayscaleView';

const PREVIEW_SIZE = 56;

/** Settings → Drawing: 詳細色環設定 (start angle of the outer hue ring) */
export const ColorWheelSettingsSection: React.FC = () => {
  const { t } = useI18n();
  const s = t.settings;
  const { hueOffset, grayscale } = useColorWheelLayout();
  const presetLabels = {
    right: s.colorWheelPresetRight,
    top: s.colorWheelPresetTop,
    topLeft: s.colorWheelPresetTopLeft,
    left: s.colorWheelPresetLeft,
  } as const;
  return (
    <section className="flex flex-col gap-2.5" aria-label={s.colorWheelTitle}>
      <h3 className="flex items-center gap-1.5 text-xs font-bold text-neutral-300">
        <CircleDot className="h-3.5 w-3.5 text-indigo-400" aria-hidden />
        {s.colorWheelTitle}
      </h3>
      <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
        <p className="text-[11px] text-neutral-400">{s.colorWheelDesc}</p>
        <div className="flex items-center gap-3">
          {/* Same direction as the real ring: hue grows clockwise, red at `hueOffset` from the right */}
          <div
            role="img"
            aria-label={s.colorWheelPreviewAria}
            data-color-wheel-preview={hueOffset}
            className="relative shrink-0 rounded-full"
            style={{
              width: PREVIEW_SIZE,
              height: PREVIEW_SIZE,
              background: `conic-gradient(from ${hueOffset + 90}deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)`,
              filter: grayscaleFilterStyle(grayscale),
              WebkitMask: 'radial-gradient(circle, transparent 54%, #000 55%)',
              mask: 'radial-gradient(circle, transparent 54%, #000 55%)',
            }}
          />
          <label className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{s.colorWheelStartAngle}</span>
              <span className="shrink-0 tabular-nums" aria-hidden>{hueOffset}°</span>
            </span>
            <input
              type="range"
              min={0}
              max={359}
              step={1}
              data-setting="color-wheel-hue-offset"
              value={hueOffset}
              aria-valuetext={`${hueOffset}°`}
              onChange={(event) => saveColorWheelLayout({ hueOffset: event.target.valueAsNumber })}
              className="w-full accent-indigo-400"
            />
          </label>
        </div>
        <div role="group" aria-label={s.colorWheelStartAngle} className="flex flex-wrap gap-1.5">
          {COLOR_WHEEL_OFFSET_PRESETS.map(({ id, offset }) => (
            <button
              key={id}
              type="button"
              data-setting={`color-wheel-preset-${id}`}
              aria-pressed={hueOffset === offset}
              onClick={() => saveColorWheelLayout({ hueOffset: offset })}
              className="rounded-md border border-neutral-700 px-2 py-1 hover:bg-neutral-800 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-500/20 aria-pressed:text-indigo-100"
            >
              {presetLabels[id]}
            </button>
          ))}
        </div>
        <button
          type="button"
          data-setting="color-wheel-reset"
          onClick={() => saveColorWheelLayout({ hueOffset: DEFAULT_COLOR_WHEEL_LAYOUT.hueOffset })}
          className="flex items-center gap-1 self-start rounded-md border border-neutral-700 px-2 py-1 hover:bg-neutral-800"
        >
          <RotateCcw className="h-3 w-3" aria-hidden />
          {s.colorWheelReset}
        </button>
        <label className="flex items-start gap-2 border-t border-neutral-800 pt-2.5">
          <input
            type="checkbox"
            data-setting="color-wheel-grayscale"
            checked={grayscale}
            onChange={(event) => saveColorWheelLayout({ grayscale: event.target.checked })}
            className="mt-0.5 shrink-0 accent-indigo-400"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words">{s.colorWheelGrayscale}</span>
            <span className="break-words text-[11px] text-neutral-400">{s.colorWheelGrayscaleDesc}</span>
          </span>
        </label>
      </div>
    </section>
  );
};
