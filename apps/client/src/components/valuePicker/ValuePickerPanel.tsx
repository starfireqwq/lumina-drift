import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pipette, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { useUiScale } from '../../theme/uiScale';
import {
  GRAY_MODELS,
  HARMONY_KINDS,
  fromWorking,
  grayFromDisplay,
  grayToDisplay,
  harmonyColors,
  hdgToRgb,
  hdgToWorking,
  rgbToHdg,
  hexPointToHueDev,
  hueDevToHexPoint,
  type Hdg,
  type Vec3,
} from '../../engine/color/constantGray';
import { oklchToRgb, rgbToOklch } from '../../engine/color/oklch';
import { useColorWheelLayout } from '../../engine/color/colorWheelLayout';
import { hexToRgb, hslToRgb, rgbToHex, rgbToHsl } from '../../utils/colorWheelMath';
import {
  EYEDROPPER_RADIUS_MAX,
  SLIDER_SETS,
  updateValuePickerSettings,
  useValuePickerSettings,
  withTempColor,
} from './valuePickerSettings';

const PLANE_SIZE = 200;
const PLANE_PAD = 6;

interface ValuePickerPanelProps {
  /** Foreground colour (#RRGGBB) */
  color: string;
  onPick: (hex: string, commit: boolean) => void;
  onEyedropper?: () => void;
}

const toHex = (rgb: Vec3) => rgbToHex(rgb[0], rgb[1], rgb[2]).toUpperCase();
const grayHex = (display: number) => {
  const v = Math.round(display * 255);
  return toHex([v, v, v]);
};

/** A range slider whose track shows the colours it moves through */
const GradientSlider: React.FC<{
  label: string; value: number; min: number; max: number; step?: number; display: string; stops: string[];
  onChange: (v: number) => void; onCommit: () => void; testId: string;
}> = ({ label, value, min, max, step = 1, display, stops, onChange, onCommit, testId }) => (
  <label className="flex flex-col gap-0.5 text-[11px] text-neutral-300">
    <span className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <span className="tabular-nums text-neutral-400">{display}</span>
    </span>
    <input
      type="range" min={min} max={max} step={step} value={value} data-value-picker-slider={testId}
      aria-valuetext={display}
      onChange={(e) => onChange(e.target.valueAsNumber)}
      onPointerUp={onCommit}
      onKeyUp={onCommit}
      className="h-3 w-full cursor-pointer appearance-none rounded-full border border-neutral-700 accent-white"
      style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }}
    />
  </label>
);

/** 固定灰度取色板: a dockable / floating panel (v1.6.9) */
export const ValuePickerPanel: React.FC<ValuePickerPanelProps> = ({ color, onPick, onEyedropper }) => {
  const { t } = useI18n();
  const v = t.valuePicker;
  const settings = useValuePickerSettings();
  const model = settings.grayModel;
  const { hueOffset } = useColorWheelLayout();
  const uiScale = useUiScale();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);

  // Keep hue / deviation while the colour is grey or while we are the ones changing it
  const [hdg, setHdg] = useState<Hdg>(() => rgbToHdg(hexToRgb(color) as Vec3, model));
  const lastEmitted = useRef<string | null>(null);
  useEffect(() => {
    const hex = color.toUpperCase();
    if (hex === lastEmitted.current) return;
    setHdg((prev) => {
      const next = rgbToHdg(hexToRgb(hex) as Vec3, model, prev.hue);
      return next.deviation === 0 ? { ...next, hue: prev.hue } : next;
    });
  }, [color, model]);
  useEffect(() => {
    // Formula switch: re-read the colour in the new space
    setHdg((prev) => rgbToHdg(hexToRgb(color) as Vec3, model, prev.hue));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  const currentRgb = useMemo(() => hdgToRgb(hdg, model), [hdg, model]);
  const currentHex = toHex(currentRgb);
  const grayDisplay = grayToDisplay(hdg.gray, model);

  const emit = (next: Hdg, commit: boolean) => {
    setHdg(next);
    const hex = toHex(hdgToRgb(next, model));
    lastEmitted.current = hex;
    onPick(hex, commit);
  };

  // Draw the slice: hue angle clockwise from the right, turned like the colour ring
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const side = Math.round(PLANE_SIZE * uiScale * dpr);
    if (canvas.width !== side || canvas.height !== side) { canvas.width = side; canvas.height = side; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(side, side);
    const c = side / 2;
    const radius = c - PLANE_PAD * uiScale * dpr;
    const rot = (-hueOffset * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const gv = Math.round(grayDisplay * 255);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const sx = (x + 0.5 - c) / radius;
        const sy = (y + 0.5 - c) / radius;
        const px = sx * cos - sy * sin;
        const py = sx * sin + sy * cos;
        const hd = hexPointToHueDev(px, py);
        if (hd.deviation > 1) continue;
        const i = (y * side + x) * 4;
        if (settings.grayPreview) {
          image.data[i] = gv; image.data[i + 1] = gv; image.data[i + 2] = gv;
        } else {
          const [r, g, b] = fromWorking(hdgToWorking({ gray: hdg.gray, hue: hd.hue, deviation: hd.deviation }, model), model);
          image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = b;
        }
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    // Marker
    const p = hueDevToHexPoint(hdg.hue, hdg.deviation);
    const ang = (hueOffset * Math.PI) / 180;
    const mx = c + (p.x * Math.cos(ang) - p.y * Math.sin(ang)) * radius;
    const my = c + (p.x * Math.sin(ang) + p.y * Math.cos(ang)) * radius;
    ctx.beginPath();
    ctx.arc(mx, my, 5 * uiScale * dpr, 0, Math.PI * 2);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = '#000';
    ctx.stroke();
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }, [hdg, model, settings.grayPreview, hueOffset, uiScale, grayDisplay]);

  const pickFromPointer = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const half = rect.width / 2;
    const radius = half - PLANE_PAD * (rect.width / PLANE_SIZE);
    const sx = (e.clientX - rect.left - half) / radius;
    const sy = (e.clientY - rect.top - half) / radius;
    const rot = (-hueOffset * Math.PI) / 180;
    const px = sx * Math.cos(rot) - sy * Math.sin(rot);
    const py = sx * Math.sin(rot) + sy * Math.cos(rot);
    const hd = hexPointToHueDev(px, py, hdg.hue);
    // Outside the hexagon: the edge in that direction. Grey stays exactly as it was.
    emit({ gray: hdg.gray, hue: hd.hue, deviation: Math.min(1, hd.deviation) }, commit);
  };

  const sliderStops = (fn: (k: number) => Vec3, n = 12) => Array.from({ length: n + 1 }, (_, i) => toHex(fn(i / n)));
  const grayStops = sliderStops((k) => { const g = Math.round(k * 255); return [g, g, g]; }, 2);
  const hueStops = sliderStops((k) => hdgToRgb({ ...hdg, hue: k * 360, deviation: Math.max(hdg.deviation, 0.6) }, model));
  const devStops = sliderStops((k) => hdgToRgb({ ...hdg, deviation: k }, model), 4);

  const commit = () => onPick(currentHex, true);
  const harmonies = harmonyColors(hdg, settings.harmony, model).map(toHex);

  return (
    <div className="flex flex-col gap-3 p-2 text-xs text-neutral-200" data-value-picker>
      <p className="text-[11px] text-neutral-400">{v.desc}</p>

      <div className="flex items-center gap-2">
        <span title={v.current} aria-label={`${v.current} ${currentHex}`} role="img"
          className="h-7 w-7 shrink-0 rounded-md border border-white/30" style={{ backgroundColor: currentHex }} />
        <span title={v.grayCopy} aria-label={`${v.grayCopy} ${Math.round(grayDisplay * 100)}%`} role="img"
          className="h-7 w-7 shrink-0 rounded-md border border-white/30" style={{ backgroundColor: grayHex(grayDisplay) }} />
        <span className="font-mono tabular-nums text-neutral-300" data-value-picker-hex>{currentHex}</span>
        <label className="ml-auto flex items-center gap-1 text-[11px] text-neutral-300">
          <input type="checkbox" checked={settings.grayPreview} data-value-picker-gray-preview
            onChange={(e) => updateValuePickerSettings({ grayPreview: e.target.checked })} className="accent-indigo-400" />
          {v.grayPreview}
        </label>
      </div>

      <canvas
        ref={canvasRef}
        role="slider"
        aria-label={v.planeAria}
        aria-valuetext={currentHex}
        data-value-picker-plane
        className="mx-auto touch-none select-none"
        style={{ width: PLANE_SIZE * uiScale, height: PLANE_SIZE * uiScale }}
        onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); pickFromPointer(e, false); }}
        onPointerMove={(e) => { if (dragging.current) pickFromPointer(e, false); }}
        onPointerUp={(e) => { if (dragging.current) pickFromPointer(e, true); dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
      />

      <div className="flex flex-col gap-1.5">
        <GradientSlider testId="gray" label={v.gray} min={0} max={100} step={0.5} value={Math.round(grayDisplay * 200) / 2}
          display={`${Math.round(grayDisplay * 100)}%`} stops={grayStops}
          onChange={(val) => emit({ ...hdg, gray: grayFromDisplay(val / 100, model) }, false)} onCommit={commit} />
        <GradientSlider testId="hue" label={v.hue} min={0} max={359} value={Math.round(hdg.hue)}
          display={`${Math.round(hdg.hue)}°`} stops={hueStops}
          onChange={(val) => emit({ ...hdg, hue: val }, false)} onCommit={commit} />
        <GradientSlider testId="deviation" label={v.deviation} min={0} max={100} value={Math.round(hdg.deviation * 100)}
          display={`${Math.round(hdg.deviation * 100)}%`} stops={devStops}
          onChange={(val) => emit({ ...hdg, deviation: val / 100 }, false)} onCommit={commit} />
        <p className="text-[10px] text-neutral-500">{v.deviationDesc}</p>
      </div>

      <label className="flex flex-col gap-1 text-[11px]">
        <span className="text-neutral-300">{v.grayModel}</span>
        <select value={model} data-value-picker-model
          onChange={(e) => updateValuePickerSettings({ grayModel: e.target.value as typeof model })}
          className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-neutral-100">
          {GRAY_MODELS.map((m) => (
            <option key={m} value={m}>{m === 'luminance' ? v.grayModelLuminance : v.grayModelRec601}</option>
          ))}
        </select>
      </label>

      <section className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 p-2" aria-label={v.sampleTitle}>
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-bold text-neutral-100">{v.sampleTitle}</h4>
          {onEyedropper && (
            <button type="button" onClick={onEyedropper} data-value-picker-eyedropper
              className="flex items-center gap-1 rounded-md border border-neutral-700 px-2 py-0.5 text-[11px] hover:bg-neutral-800">
              <Pipette className="h-3 w-3" aria-hidden />{v.useEyedropper}
            </button>
          )}
        </div>
        <label className="flex flex-col gap-0.5 text-[11px]">
          <span className="flex items-center justify-between gap-2">
            <span>{v.sampleRadius}</span>
            <span className="tabular-nums text-neutral-400">{settings.sampleRadius ? `${settings.sampleRadius} px` : v.samplePixel}</span>
          </span>
          <input type="range" min={0} max={EYEDROPPER_RADIUS_MAX} step={1} value={settings.sampleRadius} data-value-picker-radius
            onChange={(e) => updateValuePickerSettings({ sampleRadius: e.target.valueAsNumber })} className="w-full accent-indigo-400" />
        </label>
        <label className="flex items-center gap-1 text-[11px] text-neutral-300">
          <input type="checkbox" checked={settings.sampleGaussian} disabled={!settings.sampleRadius}
            onChange={(e) => updateValuePickerSettings({ sampleGaussian: e.target.checked })} className="accent-indigo-400" />
          {v.sampleGaussian}
        </label>
        <p className="text-[10px] text-neutral-500">{v.sampleRadiusDesc}</p>
      </section>

      <section className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 p-2" aria-label={v.harmonyTitle}>
        <h4 className="font-bold text-neutral-100">{v.harmonyTitle}</h4>
        <div role="radiogroup" aria-label={v.harmonyTitle} className="flex flex-wrap gap-1">
          {HARMONY_KINDS.map((kind) => (
            <button key={kind} type="button" role="radio" aria-checked={settings.harmony === kind}
              onClick={() => updateValuePickerSettings({ harmony: kind })}
              className={`rounded-md px-1.5 py-0.5 text-[11px] ${settings.harmony === kind ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/70' : 'bg-neutral-800 text-neutral-300 hover:text-white'}`}>
              {v.harmonies[kind]}
            </button>
          ))}
        </div>
        <div className="flex gap-1" data-value-picker-harmony>
          {harmonies.map((hex, i) => (
            <button key={`${hex}-${i}`} type="button" title={v.useColor.replace('{hex}', hex)} aria-label={v.useColor.replace('{hex}', hex)}
              onClick={() => { lastEmitted.current = null; onPick(hex, true); }}
              className="h-6 flex-1 rounded border border-white/20" style={{ backgroundColor: hex }} />
          ))}
        </div>
        <p className="text-[10px] text-neutral-500">{v.harmonyDesc}</p>
      </section>

      <ColorSliders hex={currentHex} set={settings.sliderSet} onPick={(hex, commitPick) => { lastEmitted.current = null; onPick(hex, commitPick); }} />

      <section className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 p-2" aria-label={v.tempTitle}>
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-bold text-neutral-100">{v.tempTitle}</h4>
          <div className="flex gap-1">
            <button type="button" data-value-picker-temp-add title={v.tempAdd} aria-label={v.tempAdd}
              onClick={() => updateValuePickerSettings({ tempColors: withTempColor(settings.tempColors, currentHex) })}
              className="rounded-md border border-neutral-700 p-1 hover:bg-neutral-800"><Plus className="h-3 w-3" aria-hidden /></button>
            <button type="button" title={v.tempClear} aria-label={v.tempClear} disabled={!settings.tempColors.length}
              onClick={() => updateValuePickerSettings({ tempColors: [] })}
              className="rounded-md border border-neutral-700 p-1 hover:bg-neutral-800 disabled:opacity-40"><Trash2 className="h-3 w-3" aria-hidden /></button>
          </div>
        </div>
        {settings.tempColors.length ? (
          <div className="grid grid-cols-8 gap-1" data-value-picker-temp>
            {settings.tempColors.map((hex) => (
              <button key={hex} type="button" title={`${v.useColor.replace('{hex}', hex)} · ${v.tempHint}`} aria-label={v.useColor.replace('{hex}', hex)}
                onClick={() => { lastEmitted.current = null; onPick(hex, true); }}
                onContextMenu={(e) => { e.preventDefault(); updateValuePickerSettings({ tempColors: settings.tempColors.filter((c) => c !== hex) }); }}
                className="aspect-square rounded border border-white/20" style={{ backgroundColor: hex }} />
            ))}
          </div>
        ) : (
          <p className="text-[10px] text-neutral-500">{v.tempEmpty}</p>
        )}
      </section>
    </div>
  );
};

/** RGB / HSL / OKLCH channel sliders */
const ColorSliders: React.FC<{ hex: string; set: (typeof SLIDER_SETS)[number]; onPick: (hex: string, commit: boolean) => void }> = ({ hex, set, onPick }) => {
  const { t } = useI18n();
  const v = t.valuePicker;
  const rgb = hexToRgb(hex) as Vec3;
  const stops = (fn: (k: number) => Vec3, n = 8) => Array.from({ length: n + 1 }, (_, i) => toHex(fn(i / n)));
  type Channel = { key: string; label: string; min: number; max: number; step: number; value: number; display: string; make: (val: number) => Vec3; stops: string[] };
  let channels: Channel[];
  if (set === 'hsl') {
    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    const mk = (hh: number, ss: number, ll: number) => hslToRgb(hh, ss, ll) as Vec3;
    channels = [
      { key: 'h', label: 'H', min: 0, max: 359, step: 1, value: Math.round(h), display: `${Math.round(h)}°`, make: (x) => mk(x, s, l), stops: stops((k) => mk(k * 360, Math.max(s, 0.5), 0.5)) },
      { key: 's', label: 'S', min: 0, max: 100, step: 1, value: Math.round(s * 100), display: `${Math.round(s * 100)}%`, make: (x) => mk(h, x / 100, l), stops: stops((k) => mk(h, k, l), 2) },
      { key: 'l', label: 'L', min: 0, max: 100, step: 1, value: Math.round(l * 100), display: `${Math.round(l * 100)}%`, make: (x) => mk(h, s, x / 100), stops: stops((k) => mk(h, s, k), 4) },
    ];
  } else if (set === 'oklch') {
    const [L, C, H] = rgbToOklch(rgb);
    channels = [
      { key: 'l', label: 'L', min: 0, max: 100, step: 0.5, value: Math.round(L * 200) / 2, display: `${Math.round(L * 100)}%`, make: (x) => oklchToRgb([x / 100, C, H]), stops: stops((k) => oklchToRgb([k, C, H])) },
      { key: 'c', label: 'C', min: 0, max: 37, step: 0.5, value: Math.round(C * 200) / 2, display: C.toFixed(3), make: (x) => oklchToRgb([L, x / 100, H]), stops: stops((k) => oklchToRgb([L, k * 0.37, H])) },
      { key: 'h', label: 'H', min: 0, max: 359, step: 1, value: Math.round(H), display: `${Math.round(H)}°`, make: (x) => oklchToRgb([L, C, x]), stops: stops((k) => oklchToRgb([L, Math.max(C, 0.08), k * 360]), 12) },
    ];
  } else {
    channels = (['R', 'G', 'B'] as const).map((label, i) => ({
      key: label.toLowerCase(), label, min: 0, max: 255, step: 1, value: rgb[i], display: String(rgb[i]),
      make: (x: number) => rgb.map((c, j) => (j === i ? x : c)) as Vec3,
      stops: [0, 255].map((x) => toHex(rgb.map((c, j) => (j === i ? x : c)) as Vec3)),
    }));
  }
  return (
    <section className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 p-2" aria-label={v.slidersTitle}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-bold text-neutral-100">{v.slidersTitle}</h4>
        <div role="radiogroup" aria-label={v.slidersTitle} className="flex gap-1">
          {SLIDER_SETS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={set === s} data-value-picker-slider-set={s}
              onClick={() => updateValuePickerSettings({ sliderSet: s })}
              className={`rounded-md px-1.5 py-0.5 text-[10px] ${set === s ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/70' : 'bg-neutral-800 text-neutral-300 hover:text-white'}`}>
              {v.sliderSets[s]}
            </button>
          ))}
        </div>
      </div>
      {channels.map((ch) => (
        <GradientSlider key={`${set}-${ch.key}`} testId={`${set}-${ch.key}`} label={ch.label} min={ch.min} max={ch.max} step={ch.step}
          value={ch.value} display={ch.display} stops={ch.stops}
          onChange={(val) => onPick(toHex(ch.make(val)), false)} onCommit={() => onPick(hex, true)} />
      ))}
    </section>
  );
};
