/**
 * Real Brush Outline Cursor & Central Slider Preview HUD (M5.2)
 *
 * - Generates cached high-contrast SVG / offscreen-canvas brush tip outline cursors
 *   (supports round/elliptical flat tips, parametric tips, and custom image tip contours).
 * - Rotates at full hardware pointer frequency (via direct DOM transform) with stylus tilt
 *   and barrel-roll / twist angle without causing React re-renders.
 * - Renders a central real-scale ring + opacity preview HUD whenever size or opacity sliders drag.
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { ParametricTipConfigV3 } from '@atelier/shared';
import type { BrushProperties } from '../../engine/BrushRenderer';
import type { BrushCursorStyle } from '../../engine/brushExperiencePrefs';

export interface CursorOutlineSpec {
  shape: 'circle' | 'square' | 'diamond' | 'star' | 'polygon' | 'slit';
  roundness: number;
  spikes: number;
  spikeRatio: number;
  hollow: number;
  baseAngleDeg: number;
  customTipUrl: string | null;
}

export function resolveCursorOutlineSpec(props: BrushProperties): CursorOutlineSpec {
  const pt = props.engineV3?.parametricTip;
  const useParametric = Boolean(pt?.enabled);
  const shape: CursorOutlineSpec['shape'] = useParametric && pt?.shape
    ? pt.shape
    : 'circle';
  const roundness = Math.max(
    0.1,
    Math.min(1, useParametric && typeof pt?.ratio === 'number' ? pt.ratio : (props.roundness ?? 1)),
  );
  return {
    shape,
    roundness,
    spikes: Math.max(3, Math.min(16, Math.round(pt?.spikes ?? 5))),
    spikeRatio: Math.max(0.15, Math.min(0.95, pt?.spikeRatio ?? 0.48)),
    hollow: Math.max(0, Math.min(0.9, pt?.hollow ?? 0)),
    baseAngleDeg: Number.isFinite(props.tipAngle) ? Number(props.tipAngle) : 0,
    customTipUrl: useParametric ? null : (props.customBrushUrl ?? null),
  };
}

/**
 * Computes SVG polygon/path string in normalized 100x100 viewBox for parametric or round brush tips.
 */
export function buildParametricOutlinePath(spec: Pick<CursorOutlineSpec, 'shape' | 'roundness' | 'spikes' | 'spikeRatio'>): string {
  const cx = 50;
  const cy = 50;
  const rx = 46;
  const ry = Math.max(5, 46 * spec.roundness);

  if (spec.shape === 'square') {
    return `M ${cx - rx} ${cy - ry} L ${cx + rx} ${cy - ry} L ${cx + rx} ${cy + ry} L ${cx - rx} ${cy + ry} Z`;
  }
  if (spec.shape === 'diamond') {
    return `M ${cx} ${cy - ry} L ${cx + rx} ${cy} L ${cx} ${cy + ry} L ${cx - rx} ${cy} Z`;
  }
  if (spec.shape === 'slit') {
    const sy = Math.max(4, ry * 0.28);
    return `M ${cx - rx} ${cy - sy} L ${cx + rx} ${cy - sy} L ${cx + rx} ${cy + sy} L ${cx - rx} ${cy + sy} Z`;
  }
  if (spec.shape === 'polygon' || spec.shape === 'star') {
    const pts: string[] = [];
    const n = spec.spikes;
    const steps = spec.shape === 'star' ? n * 2 : n;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2 - Math.PI / 2;
      const mult = spec.shape === 'star' && i % 2 === 1 ? spec.spikeRatio : 1;
      const x = cx + Math.cos(a) * rx * mult;
      const y = cy + Math.sin(a) * ry * mult;
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    pts.push('Z');
    return pts.join(' ');
  }
  // Ellipse / circle outline path
  return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
}

/**
 * Computes effective cursor rotation in degrees from base tip angle, stylus tilt, or barrel roll.
 */
export function computeCursorRotationDeg(params: {
  baseAngleDeg: number;
  showTilt: boolean;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  barrelRollDeg?: number;
  strokeAngleRad?: number;
  angleMode?: 'direction' | 'pen' | 'fixed';
}): number {
  const { baseAngleDeg, showTilt, tiltX = 0, tiltY = 0, twist = 0, barrelRollDeg, strokeAngleRad, angleMode } = params;
  if (!showTilt) return baseAngleDeg;
  if (typeof barrelRollDeg === 'number' && Number.isFinite(barrelRollDeg) && Math.abs(barrelRollDeg) > 0.01) {
    return baseAngleDeg + barrelRollDeg;
  }
  if (Number.isFinite(twist) && Math.abs(twist) > 0.01) {
    return baseAngleDeg + twist;
  }
  const tiltMag = Math.hypot(tiltX, tiltY);
  if (tiltMag >= 4) {
    return baseAngleDeg + (Math.atan2(tiltY, tiltX) * 180) / Math.PI;
  }
  if (angleMode === 'direction' && typeof strokeAngleRad === 'number' && Number.isFinite(strokeAngleRad)) {
    return baseAngleDeg + (strokeAngleRad * 180) / Math.PI;
  }
  return baseAngleDeg;
}

const customOutlineCache = new Map<string, string>();

/**
 * Extracts a crisp high-contrast dual-stroke silhouette data URL from a custom brush tip image.
 */
function extractCustomTipOutline(url: string, accentStroke: string, onReady: (dataUrl: string) => void): () => void {
  const key = `${url}|${accentStroke}`;
  const cached = customOutlineCache.get(key);
  if (cached) {
    onReady(cached);
    return () => {};
  }
  let cancelled = false;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (cancelled) return;
    try {
      const N = 64;
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = N;
      srcCanvas.height = N;
      const sctx = srcCanvas.getContext('2d');
      if (!sctx) return;
      sctx.clearRect(0, 0, N, N);
      const scale = Math.min((N - 6) / Math.max(1, img.naturalWidth), (N - 6) / Math.max(1, img.naturalHeight));
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      sctx.drawImage(img, (N - dw) / 2, (N - dh) / 2, dw, dh);
      const data = sctx.getImageData(0, 0, N, N).data;
      const mask = new Uint8Array(N * N);
      for (let i = 0; i < N * N; i++) {
        const a = data[i * 4 + 3];
        const lum = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
        // Support both alpha-masked tips and black-on-white grayscale tips
        const density = a < 250 ? a : 255 - lum;
        mask[i] = density > 36 ? 1 : 0;
      }

      const outCanvas = document.createElement('canvas');
      outCanvas.width = N;
      outCanvas.height = N;
      const octx = outCanvas.getContext('2d');
      if (!octx) return;
      const outImg = octx.createImageData(N, N);
      const out = outImg.data;
      const isRose = accentStroke !== '#ffffff';
      const rVal = isRose ? 251 : 255;
      const gVal = isRose ? 113 : 255;
      const bVal = isRose ? 133 : 255;

      for (let y = 1; y < N - 1; y++) {
        for (let x = 1; x < N - 1; x++) {
          const idx = y * N + x;
          if (!mask[idx]) continue;
          const border = !mask[idx - 1] || !mask[idx + 1] || !mask[idx - N] || !mask[idx + N];
          if (border) {
            const p = idx * 4;
            out[p] = rVal;
            out[p + 1] = gVal;
            out[p + 2] = bVal;
            out[p + 3] = 245;
            // 1px dark outer contrast halo on empty neighbor
            const neighbors = [idx - 1, idx + 1, idx - N, idx + N];
            for (const ni of neighbors) {
              if (!mask[ni] && out[ni * 4 + 3] === 0) {
                out[ni * 4] = 15;
                out[ni * 4 + 1] = 15;
                out[ni * 4 + 2] = 20;
                out[ni * 4 + 3] = 210;
              }
            }
          }
        }
      }
      octx.putImageData(outImg, 0, 0);
      const dataUrl = outCanvas.toDataURL('image/png');
      if (customOutlineCache.size > 48) customOutlineCache.clear();
      customOutlineCache.set(key, dataUrl);
      onReady(dataUrl);
    } catch {
      // Fallback to vector outline
    }
  };
  img.src = url;
  return () => {
    cancelled = true;
    img.onload = null;
  };
}

export interface BrushOutlineCursorProps {
  cursorRef: React.RefObject<HTMLDivElement | null>;
  diameterPx: number;
  brushProps: BrushProperties;
  cursorStyle: BrushCursorStyle;
  transparentErase: boolean;
  vectorCursorClass?: string;
  showSizeBadge: boolean;
  brushDiameterLabel: number;
  eraseBadgeLabel: string;
}

export const BrushOutlineCursor: React.FC<BrushOutlineCursorProps> = ({
  cursorRef,
  diameterPx,
  brushProps,
  cursorStyle,
  transparentErase,
  vectorCursorClass,
  showSizeBadge,
  brushDiameterLabel,
  eraseBadgeLabel,
}) => {
  const spec = useMemo(() => resolveCursorOutlineSpec(brushProps), [
    brushProps.engineV3?.parametricTip,
    brushProps.roundness,
    brushProps.tipAngle,
    brushProps.customBrushUrl,
  ]);
  const [customOutlineUrl, setCustomOutlineUrl] = useState<string | null>(null);
  const accentColor = transparentErase ? '#fb7185' : '#ffffff';

  useEffect(() => {
    if (cursorStyle !== 'outline' || !spec.customTipUrl) {
      setCustomOutlineUrl(null);
      return;
    }
    return extractCustomTipOutline(spec.customTipUrl, accentColor, setCustomOutlineUrl);
  }, [cursorStyle, spec.customTipUrl, accentColor]);

  const outlinePath = useMemo(() => buildParametricOutlinePath(spec), [spec]);
  const size = Math.max(4, diameterPx);

  return (
    <div
      ref={cursorRef}
      aria-hidden="true"
      data-testid="brush-outline-cursor"
      data-cursor-style={cursorStyle}
      data-transparent-erase={transparentErase ? 'true' : 'false'}
      className="pointer-events-none absolute left-0 top-0 z-20 flex items-center justify-center"
      style={{ width: size, height: size, willChange: 'transform' }}
    >
      {cursorStyle === 'dot' ? (
        <span
          className="h-2 w-2 rounded-full border border-neutral-950"
          style={{ backgroundColor: accentColor, boxShadow: '0 0 0 1px rgba(0,0,0,0.75)' }}
        />
      ) : cursorStyle === 'crosshair' ? (
        <svg viewBox="0 0 100 100" className="h-full w-full overflow-visible">
          <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(0,0,0,0.72)" strokeWidth={Math.max(2, 260 / size)} />
          <circle cx="50" cy="50" r="46" fill="none" stroke={accentColor} strokeWidth={Math.max(1.2, 140 / size)} />
          <path d="M 50 32 L 50 68 M 32 50 L 68 50" stroke="rgba(0,0,0,0.8)" strokeWidth={Math.max(2.4, 260 / size)} />
          <path d="M 50 32 L 50 68 M 32 50 L 68 50" stroke={accentColor} strokeWidth={Math.max(1.2, 130 / size)} />
        </svg>
      ) : cursorStyle === 'outline' && customOutlineUrl ? (
        <img
          src={customOutlineUrl}
          alt=""
          className="h-full w-full object-contain select-none"
          draggable={false}
        />
      ) : cursorStyle === 'outline' ? (
        <svg viewBox="0 0 100 100" className="h-full w-full overflow-visible">
          <path d={outlinePath} fill="none" stroke="rgba(0,0,0,0.75)" strokeWidth={Math.max(2.2, 260 / size)} strokeLinejoin="round" />
          <path d={outlinePath} fill="none" stroke={accentColor} strokeWidth={Math.max(1.2, 140 / size)} strokeLinejoin="round" />
          {/* Orientation tick at top edge when tip is elongated or parametric */}
          {(spec.roundness < 0.92 || spec.shape !== 'circle') && (
            <line x1="50" y1="2" x2="50" y2="12" stroke={accentColor} strokeWidth={Math.max(1.6, 160 / size)} />
          )}
          <circle cx="50" cy="50" r={Math.max(1.4, 140 / size)} fill={accentColor} stroke="rgba(0,0,0,0.8)" strokeWidth={0.8} />
        </svg>
      ) : (
        <div
          className={`h-full w-full rounded-full border ${
            transparentErase
              ? 'border-rose-400 shadow-[0_0_0_1px_#111]'
              : (vectorCursorClass || 'border-white shadow-[0_0_0_1px_#111]')
          }`}
        />
      )}

      {showSizeBadge && (
        <span
          style={{ color: '#fff' }}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-xs"
        >
          {brushDiameterLabel} px
        </span>
      )}

      {transparentErase && (
        <span
          className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-full border border-rose-400/70 bg-rose-950/90 px-1.5 py-0.5 text-[9px] font-semibold text-rose-100 shadow"
        >
          {eraseBadgeLabel}
        </span>
      )}
    </div>
  );
};

export interface BrushSliderCenterHudProps {
  visible: boolean;
  mode: 'size' | 'opacity';
  diameterPx: number;
  sizeValue: number;
  opacityValue: number;
  color: string;
  transparentErase: boolean;
  sizeLabel: string;
  opacityLabel: string;
}

export const BrushSliderCenterHud: React.FC<BrushSliderCenterHudProps> = ({
  visible,
  mode,
  diameterPx,
  sizeValue,
  opacityValue,
  color,
  transparentErase,
  sizeLabel,
  opacityLabel,
}) => {
  if (!visible) return null;
  const clampedRing = Math.max(8, Math.min(480, diameterPx));
  const opacityPct = Math.round(opacityValue * 100);
  const fillBg = transparentErase
    ? `rgba(251, 113, 133, ${Math.max(0.08, opacityValue * 0.55)})`
    : color;

  return (
    <div
      aria-hidden="true"
      data-testid="brush-slider-center-hud"
      data-hud-mode={mode}
      className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center"
    >
      <div
        className={`relative rounded-full border-2 shadow-[0_0_0_1.5px_rgba(0,0,0,0.85)] transition-[width,height] duration-75 ${
          transparentErase ? 'border-rose-300' : 'border-white'
        }`}
        style={{ width: clampedRing, height: clampedRing }}
      >
        <div
          className="h-full w-full rounded-full"
          style={{
            backgroundColor: fillBg,
            opacity: mode === 'opacity' ? Math.max(0.05, opacityValue) : Math.max(0.08, opacityValue * 0.28),
          }}
        />
      </div>
      <div
        className="mt-2 flex items-center gap-2 rounded-full border border-white/20 px-3 py-1 text-[11px] font-medium text-white shadow-xl backdrop-blur-md"
        style={{ backgroundColor: 'rgba(15, 15, 22, 0.92)' }}
      >
        <span className={mode === 'size' ? 'text-indigo-300 font-semibold' : 'text-neutral-200'}>
          {sizeLabel} {sizeValue} px
        </span>
        <span className="text-neutral-500">·</span>
        <span className={mode === 'opacity' ? 'text-indigo-300 font-semibold' : 'text-neutral-200'}>
          {opacityLabel} {opacityPct}%
        </span>
      </div>
    </div>
  );
};
