import React, { useEffect, useRef } from 'react';
import { useI18n } from '../context/I18nContext';
import { useWheelStep } from '../hooks/useWheelStep';
import {
  GAMUT_MASK_PRESETS,
  gamutPolygon,
  hsToDisk,
  isInsideGamut,
  saveGamutMask,
  useGamutMask,
  type GamutMaskPreset,
} from '../engine/color/gamutMask';
import { useColorWheelLayout } from '../engine/color/colorWheelLayout';
import { AtelierSwitch } from './AtelierSwitch';
import { OverlayPresence } from './OverlayPresence';

const MAP_SIZE = 64;

function hsvToRgbBytes(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = v - c;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** The hue–saturation disk with the mask polygon over it and the current colour as a dot */
const GamutMap: React.FC<{ hsv: [number, number, number]; label: string }> = ({ hsv, label }) => {
  const mask = useGamutMask();
  // Turned like the main colour ring so each hue sits at the same angle in both
  const { hueOffset } = useColorWheelLayout();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    const side = Math.round(MAP_SIZE * ratio);
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(side, side);
    const c = side / 2;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const dx = (x + 0.5 - c) / c;
        const dy = (y + 0.5 - c) / c;
        const s = Math.hypot(dx, dy);
        if (s > 1) continue;
        const h = (Math.atan2(dy, dx) * 180) / Math.PI;
        const [r, g, b] = hsvToRgbBytes(h, s, 1);
        const inside = isInsideGamut(h, s, mask);
        const k = inside ? 1 : 0.28;
        const p = (y * side + x) * 4;
        image.data[p] = r * k;
        image.data[p + 1] = g * k;
        image.data[p + 2] = b * k;
        image.data[p + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    ctx.setTransform(c, 0, 0, c, c, c);
    ctx.beginPath();
    gamutPolygon(mask).forEach((pt, i) => (i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
    ctx.closePath();
    ctx.lineWidth = 2 / c;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.stroke();
    const dot = hsToDisk(hsv[0], hsv[1]);
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 3.2 / MAP_SIZE * 2, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.5 / c;
    ctx.strokeStyle = '#000000';
    ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [mask, hsv[0], hsv[1]]);
  return (
    <canvas ref={ref} role="img" aria-label={label} data-testid="gamut-mask-map"
      className="shrink-0 rounded-full border border-neutral-700 shadow-inner"
      style={{ width: MAP_SIZE, height: MAP_SIZE, transform: hueOffset ? `rotate(${hueOffset}deg)` : undefined }} />
  );
};

/** 色域遮罩 settings under the colour wheel */
export const GamutMaskControls: React.FC<{ hsv: [number, number, number] }> = ({ hsv }) => {
  const { t } = useI18n();
  const g = t.gamutMask;
  const mask = useGamutMask();
  const rotationRef = useRef<HTMLLabelElement>(null);
  useWheelStep(rotationRef, (steps) => saveGamutMask({ rotation: mask.rotation + steps * 5 }));
  const outside = mask.enabled && !isInsideGamut(hsv[0], hsv[1], mask);

  return (
    <section className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-1.5" data-testid="gamut-mask-section"
      aria-label={g.title}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] font-medium text-neutral-200" title={g.toggleHint}>{g.title}</span>
        <AtelierSwitch testId="gamut-mask-toggle" checked={mask.enabled} label={g.title} title={g.toggleHint}
          onChange={(enabled) => saveGamutMask({ enabled })} />
      </div>
      <OverlayPresence open={mask.enabled} kind="popover">
        <div className="atelier-p4-reveal flex min-w-0 items-start gap-2" data-testid="gamut-mask-options">
          <GamutMap hsv={hsv} label={g.mapAria} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <select data-testid="gamut-mask-preset" value={mask.preset} aria-label={g.preset}
              onChange={(e) => saveGamutMask({ preset: e.target.value as GamutMaskPreset })}
              className="atelier-field h-7 w-full min-w-0 px-1.5 text-[11px]">
              {GAMUT_MASK_PRESETS.map((id) => <option key={id} value={id}>{g.presets[id]}</option>)}
            </select>
            <label ref={rotationRef} className="flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-300">
              <span className="w-9 shrink-0 truncate" title={g.rotation}>{g.rotation}</span>
              <input type="range" min={0} max={359} step={1} value={mask.rotation} aria-label={g.rotation} data-testid="gamut-mask-rotation"
                onChange={(e) => saveGamutMask({ rotation: Number(e.target.value) })} className="h-1.5 min-w-0 flex-1" />
              <span className="w-8 shrink-0 text-right font-mono tabular-nums text-neutral-400">{mask.rotation}°</span>
            </label>
            <AtelierSwitch testId="gamut-mask-snap" checked={mask.snap} label={g.snap} title={g.snapHint} showLabel
              onChange={(snap) => saveGamutMask({ snap })} />
            {outside && <p className="text-[10px] leading-snug text-amber-300" data-testid="gamut-mask-outside">{g.outside}</p>}
          </div>
        </div>
      </OverlayPresence>
    </section>
  );
};
