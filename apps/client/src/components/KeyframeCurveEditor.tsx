import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BEZIER_PRESETS,
  KeyframeBezierPresetId,
  KeyframeEasing,
  flipCubicBezier,
  matchBezierPreset,
  sampleEasingCurveAndSpeed,
} from '@atelier/shared';
import { ArrowLeftRight, ChevronDown, Maximize2, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';

export interface KeyframeCurveEditorProps {
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
  disabled?: boolean;
  /**
   * - `compact`: inline easing/preset dropdowns + 56px mini graph trigger that pops open a 220x160 editor
   * - `expanded`: renders the full 220x160 speed curve editor inline (used in CameraToolWindow)
   */
  mode?: 'compact' | 'expanded';
  /** `compact` in a small window: without the words in front of the lists and the numbers of the curve */
  narrow?: boolean;
  /** `compact` without the standalone preset dropdown (the 6 presets remain inside the curve popover) */
  hidePresetSelect?: boolean;
  /** Prefix for data-testid attributes (default `'keyframe'`) */
  testIdPrefix?: string;
  onChange: (next: { easing: KeyframeEasing; bezier?: [number, number, number, number] }) => void;
}

const DEFAULT_BEZIER: [number, number, number, number] = [0.42, 0, 0.58, 1];
const BEZ_Y_MIN = -0.6;
const BEZ_Y_MAX = 1.6;
const BEZ_Y_SPAN = BEZ_Y_MAX - BEZ_Y_MIN;

function approxBezierForEasing(
  easing: KeyframeEasing,
  bezier?: [number, number, number, number]
): [number, number, number, number] {
  if (easing === 'cubicBezier' && bezier) return [...bezier] as [number, number, number, number];
  switch (easing) {
    case 'linear':
      return [0.25, 0.25, 0.75, 0.75];
    case 'easeIn':
      return [0.42, 0, 1, 1];
    case 'easeOut':
      return [0, 0, 0.58, 1];
    case 'easeInOut':
      return [0.42, 0, 0.58, 1];
    default:
      return bezier ? ([...bezier] as [number, number, number, number]) : [...DEFAULT_BEZIER];
  }
}

export const KeyframeCurveEditor: React.FC<KeyframeCurveEditorProps> = ({
  easing,
  bezier,
  disabled = false,
  mode = 'compact',
  narrow = false,
  hidePresetSelect = false,
  testIdPrefix = 'keyframe',
  onChange,
}) => {
  const { t } = useI18n();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number }>({ left: 16, top: 16 });
  const [dragIdx, setDragIdx] = useState<null | 1 | 2>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const effectiveBezier = useMemo(
    () => approxBezierForEasing(easing, bezier),
    [easing, bezier]
  );
  const activePreset: KeyframeBezierPresetId | '' =
    easing === 'cubicBezier' ? (matchBezierPreset(effectiveBezier) ?? '') : '';

  const presetLabel = useCallback(
    (id: KeyframeBezierPresetId): string => {
      switch (id) {
        case 'softEase':
          return t.animation.presetSoftEase;
        case 'strongEase':
          return t.animation.presetStrongEase;
        case 'decelerate':
          return t.animation.presetDecelerate;
        case 'accelerate':
          return t.animation.presetAccelerate;
        case 'softOvershoot':
          return t.animation.presetSoftOvershoot;
        case 'strongOvershoot':
          return t.animation.presetStrongOvershoot;
      }
    },
    [t.animation]
  );

  const curveData = useMemo(
    () => sampleEasingCurveAndSpeed(easing, effectiveBezier, 48),
    [easing, effectiveBezier]
  );

  const handleFlip = useCallback(() => {
    if (disabled) return;
    if (easing === 'easeIn') {
      onChange({ easing: 'easeOut' });
      return;
    }
    if (easing === 'easeOut') {
      onChange({ easing: 'easeIn' });
      return;
    }
    if (easing === 'step' || easing === 'linear') {
      return;
    }
    const flipped = flipCubicBezier(effectiveBezier);
    onChange({ easing: 'cubicBezier', bezier: flipped });
  }, [disabled, easing, effectiveBezier, onChange]);

  const updatePointFromClient = useCallback(
    (svg: SVGSVGElement, clientX: number, clientY: number, idx: 1 | 2, padX: number, padY: number) => {
      if (disabled) return;
      const rect = svg.getBoundingClientRect();
      const innerW = Math.max(1, rect.width - padX * 2);
      const innerH = Math.max(1, rect.height - padY * 2);
      const nx = Math.max(0, Math.min(1, Number(((clientX - rect.left - padX) / innerW).toFixed(2))));
      const ny = Math.max(
        BEZ_Y_MIN,
        Math.min(
          BEZ_Y_MAX,
          Number((BEZ_Y_MAX - ((clientY - rect.top - padY) / innerH) * BEZ_Y_SPAN).toFixed(2))
        )
      );
      const next: [number, number, number, number] = [...effectiveBezier];
      if (idx === 1) {
        next[0] = nx;
        next[1] = ny;
      } else {
        next[2] = nx;
        next[3] = ny;
      }
      onChange({ easing: 'cubicBezier', bezier: next });
    },
    [disabled, effectiveBezier, onChange]
  );

  const updateNumberIndex = useCallback(
    (index: 0 | 1 | 2 | 3, raw: number) => {
      if (disabled || !Number.isFinite(raw)) return;
      const next: [number, number, number, number] = [...effectiveBezier];
      next[index] =
        index === 0 || index === 2
          ? Math.max(0, Math.min(1, Math.round(raw * 100) / 100))
          : Math.max(BEZ_Y_MIN, Math.min(BEZ_Y_MAX, Math.round(raw * 100) / 100));
      onChange({ easing: 'cubicBezier', bezier: next });
    },
    [disabled, effectiveBezier, onChange]
  );

  // Position and dismiss floating popover in compact mode
  useEffect(() => {
    if (mode !== 'compact' || !popoverOpen) return;
    const reposition = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const panelW = 264;
      const panelH = 336;
      const left = Math.max(8, Math.min(window.innerWidth - panelW - 8, rect.left - 80));
      const preferTop = rect.top - panelH - 8;
      const top = preferTop >= 8
        ? preferTop
        : Math.max(8, Math.min(window.innerHeight - panelH - 8, rect.bottom + 8));
      setPopoverPos({ left, top });
    };
    reposition();
    const onDown = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPopoverOpen(false);
      }
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [mode, popoverOpen]);

  const renderGraphSvg = (width: number, height: number, padX: number, padY: number, interactive: boolean) => {
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const mapX = (u: number) => padX + u * innerW;
    const mapY = (v: number) =>
      padY + ((BEZ_Y_MAX - Math.max(BEZ_Y_MIN, Math.min(BEZ_Y_MAX, v))) / BEZ_Y_SPAN) * innerH;

    // Position progress polyline
    const posPoints =
      easing === 'step'
        ? `${mapX(0).toFixed(1)},${mapY(0).toFixed(1)} ${mapX(1).toFixed(1)},${mapY(0).toFixed(1)} ${mapX(1).toFixed(1)},${mapY(1).toFixed(1)}`
        : curveData.points
            .map((p) => `${mapX(p.t).toFixed(1)},${mapY(p.value).toFixed(1)}`)
            .join(' ');

    // Normalized instantaneous speed derivative curve mapped into [0, 1] vertical band
    const speedDenom = Math.max(1, curveData.maxSpeed);
    const speedPoints =
      easing === 'step'
        ? ''
        : curveData.points
            .map((p) => `${mapX(p.t).toFixed(1)},${mapY(p.speed / speedDenom).toFixed(1)}`)
            .join(' ');

    const showHandles = easing !== 'step';
    const handleR = interactive ? 5.5 : 3;

    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        data-testid={interactive ? `${testIdPrefix}-bezier-svg` : `${testIdPrefix}-bezier-mini-svg`}
        className={`select-none overflow-visible ${interactive ? 'cursor-crosshair touch-none' : 'pointer-events-none'}`}
        onPointerMove={(e) => {
          if (interactive && dragIdx) {
            updatePointFromClient(e.currentTarget, e.clientX, e.clientY, dragIdx, padX, padY);
          }
        }}
        onPointerUp={() => setDragIdx(null)}
        onPointerCancel={() => setDragIdx(null)}
      >
        {/* [0..1] x [0..1] reference frame */}
        <rect
          x={mapX(0)}
          y={mapY(1)}
          width={mapX(1) - mapX(0)}
          height={mapY(0) - mapY(1)}
          fill="rgba(15, 23, 42, 0.55)"
          stroke="#334155"
          strokeWidth={interactive ? 1 : 0.75}
          strokeDasharray="2 2"
        />
        {interactive && (
          <>
            <line
              x1={mapX(0.5)}
              y1={mapY(1)}
              x2={mapX(0.5)}
              y2={mapY(0)}
              stroke="#1e293b"
              strokeWidth="1"
            />
            <line
              x1={mapX(0)}
              y1={mapY(0.5)}
              x2={mapX(1)}
              y2={mapY(0.5)}
              stroke="#1e293b"
              strokeWidth="1"
            />
            <text x={mapX(0) - 4} y={mapY(1) + 3} textAnchor="end" fontSize="8" fill="#64748b">
              1
            </text>
            <text x={mapX(0) - 4} y={mapY(0) + 3} textAnchor="end" fontSize="8" fill="#64748b">
              0
            </text>
          </>
        )}
        {/* Linear diagonal guide */}
        <line
          x1={mapX(0)}
          y1={mapY(0)}
          x2={mapX(1)}
          y2={mapY(1)}
          stroke="#475569"
          strokeWidth={interactive ? 1 : 0.75}
          strokeDasharray="2 2"
        />
        {/* Speed derivative dashed curve */}
        {speedPoints && (
          <polyline
            points={speedPoints}
            fill="none"
            stroke="#f59e0b"
            strokeOpacity={interactive ? 0.85 : 0.7}
            strokeWidth={interactive ? 1.5 : 1}
            strokeDasharray={interactive ? '4 3' : '2 2'}
          />
        )}
        {/* Position progress blue curve */}
        <polyline
          points={posPoints}
          fill="none"
          stroke="#38bdf8"
          strokeWidth={interactive ? 2.25 : 1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Control point handles */}
        {showHandles && (
          <>
            <line
              x1={mapX(0)}
              y1={mapY(0)}
              x2={mapX(effectiveBezier[0])}
              y2={mapY(effectiveBezier[1])}
              stroke="#818cf8"
              strokeWidth={interactive ? 1.25 : 0.9}
              strokeOpacity={0.85}
            />
            <line
              x1={mapX(1)}
              y1={mapY(1)}
              x2={mapX(effectiveBezier[2])}
              y2={mapY(effectiveBezier[3])}
              stroke="#34d399"
              strokeWidth={interactive ? 1.25 : 0.9}
              strokeOpacity={0.85}
            />
            {interactive ? (
              <>
                {/* Invisible touch hit targets + visible dots */}
                <circle
                  cx={mapX(effectiveBezier[0])}
                  cy={mapY(effectiveBezier[1])}
                  r={12}
                  fill="transparent"
                  className={disabled ? 'cursor-not-allowed' : 'cursor-grab'}
                  onPointerDown={(e) => {
                    if (disabled) return;
                    e.stopPropagation();
                    setDragIdx(1);
                    try {
                      (e.currentTarget.ownerSVGElement as SVGSVGElement)?.setPointerCapture(e.pointerId);
                    } catch {}
                  }}
                />
                <circle
                  cx={mapX(effectiveBezier[0])}
                  cy={mapY(effectiveBezier[1])}
                  r={dragIdx === 1 ? handleR + 1.5 : handleR}
                  fill="#818cf8"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                  className="pointer-events-none"
                />
                <circle
                  cx={mapX(effectiveBezier[2])}
                  cy={mapY(effectiveBezier[3])}
                  r={12}
                  fill="transparent"
                  className={disabled ? 'cursor-not-allowed' : 'cursor-grab'}
                  onPointerDown={(e) => {
                    if (disabled) return;
                    e.stopPropagation();
                    setDragIdx(2);
                    try {
                      (e.currentTarget.ownerSVGElement as SVGSVGElement)?.setPointerCapture(e.pointerId);
                    } catch {}
                  }}
                />
                <circle
                  cx={mapX(effectiveBezier[2])}
                  cy={mapY(effectiveBezier[3])}
                  r={dragIdx === 2 ? handleR + 1.5 : handleR}
                  fill="#34d399"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                  className="pointer-events-none"
                />
              </>
            ) : (
              <>
                <circle cx={mapX(effectiveBezier[0])} cy={mapY(effectiveBezier[1])} r={handleR} fill="#818cf8" />
                <circle cx={mapX(effectiveBezier[2])} cy={mapY(effectiveBezier[3])} r={handleR} fill="#34d399" />
              </>
            )}
          </>
        )}
      </svg>
    );
  };

  const renderExpandedBody = (showHeaderClose: boolean) => (
    <div
      className="space-y-2 text-[11px]"
      data-testid={`${testIdPrefix}-curve-editor-expanded`}
    >
      {/* Top row: title / easing selector / symmetric flip */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <select
            value={easing}
            disabled={disabled}
            data-testid={showHeaderClose ? `${testIdPrefix}-popover-easing-select` : `${testIdPrefix}-easing-select`}
            onChange={(e) => {
              const nextEasing = e.target.value as KeyframeEasing;
              onChange({
                easing: nextEasing,
                bezier: nextEasing === 'cubicBezier' ? effectiveBezier : bezier,
              });
            }}
            className="h-6 min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 text-[11px] text-neutral-100 outline-none focus:border-sky-400 disabled:opacity-45"
          >
            <option value="linear">{t.animation.easingLinear}</option>
            <option value="easeIn">{t.animation.easingEaseIn}</option>
            <option value="easeOut">{t.animation.easingEaseOut}</option>
            <option value="easeInOut">{t.animation.easingEaseInOut}</option>
            <option value="step">{t.animation.easingStep}</option>
            <option value="cubicBezier">{t.animation.easingBezier}</option>
          </select>
          <button
            type="button"
            disabled={disabled || easing === 'step' || easing === 'linear'}
            data-testid={`${testIdPrefix}-curve-flip-btn`}
            onClick={handleFlip}
            title={t.animation.curveFlipTooltip}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 text-[10px] font-medium text-neutral-200 transition hover:bg-neutral-800 hover:text-white disabled:opacity-40"
          >
            <ArrowLeftRight className="h-3 w-3 text-sky-400" />
            <span>{t.animation.curveFlip}</span>
          </button>
        </div>
        {showHeaderClose && (
          <button
            type="button"
            onClick={() => setPopoverOpen(false)}
            aria-label={t.common.close}
            className="rounded p-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* 220x160 Graph Canvas */}
      <div
        className="relative flex flex-col items-center rounded-lg border border-neutral-800 bg-neutral-950/90 p-1.5"
        title={t.animation.keyframeBezierHint}
      >
        <div className="mb-1 flex w-full items-center justify-between px-1 text-[9px] text-neutral-400">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-2.5 rounded bg-sky-400" />
              {t.animation.curvePositionLegend}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-2.5 border-t border-dashed border-amber-400" />
              {t.animation.curveSpeedLegend}
            </span>
          </div>
          {easing !== 'step' && (
            <span className="font-mono text-[9px] text-amber-300/90">
              {curveData.maxSpeed.toFixed(1)}×
            </span>
          )}
        </div>
        {renderGraphSvg(220, 160, 16, 12, true)}
      </div>

      {/* 6 Built-in Bezier Presets */}
      <div className="grid grid-cols-3 gap-1">
        {BEZIER_PRESETS.map((p) => {
          const isActive = activePreset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              disabled={disabled}
              data-testid={`${testIdPrefix}-preset-btn-${p.id}`}
              onClick={() => onChange({ easing: 'cubicBezier', bezier: [...p.bezier] })}
              className={`truncate rounded-md border px-1.5 py-1 text-[10px] font-medium transition disabled:opacity-40 ${
                isActive
                  ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                  : 'border-neutral-800 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800 hover:text-white'
              }`}
            >
              {presetLabel(p.id)}
            </button>
          );
        })}
      </div>

      {/* P1 / P2 numeric fine-tune inputs */}
      {easing !== 'step' && (
        <div className="grid grid-cols-4 gap-1">
          {([
            ['x1', 0, 0, 1, 'text-indigo-300'],
            ['y1', 1, BEZ_Y_MIN, BEZ_Y_MAX, 'text-indigo-300'],
            ['x2', 2, 0, 1, 'text-emerald-300'],
            ['y2', 3, BEZ_Y_MIN, BEZ_Y_MAX, 'text-emerald-300'],
          ] as const).map(([label, idx, minVal, maxVal, colorCls]) => (
            <label key={label} className="flex flex-col gap-0.5 text-[9px] text-neutral-400">
              <span className={`font-mono uppercase ${colorCls}`}>{label}</span>
              <input
                type="number"
                step={0.01}
                min={minVal}
                max={maxVal}
                disabled={disabled}
                data-testid={`${testIdPrefix}-bezier-${label}`}
                value={Number(effectiveBezier[idx].toFixed(2))}
                onChange={(e) => updateNumberIndex(idx, parseFloat(e.target.value))}
                className="h-6 w-full min-w-0 rounded border border-neutral-700 bg-neutral-900 px-1 text-right font-mono text-[10px] text-neutral-100 outline-none focus:border-sky-400 disabled:opacity-45"
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );

  if (mode === 'expanded') {
    return (
      <div className="rounded-lg border border-neutral-800 bg-neutral-900/50 p-2">
        <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium text-neutral-300">
          <span>{t.animation.curveEditorTitle}</span>
          <span className="font-mono text-[9px] text-neutral-500">
            {easing === 'cubicBezier' ? effectiveBezier.map((v) => v.toFixed(2)).join(', ') : easing}
          </span>
        </div>
        {renderExpandedBody(false)}
      </div>
    );
  }

  // Compact mode (for AnimationTimelineBar keyframe ribbon)
  return (
    <div className={`flex items-center gap-1.5 ${narrow ? 'flex-wrap' : 'shrink-0'}`}>
      <label className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-400" title={t.animation.keyframeEasing}>
        <span className={narrow ? 'sr-only' : 'whitespace-nowrap'}>{t.animation.keyframeEasing}</span>
        <select
          value={easing}
          disabled={disabled}
          data-testid={`${testIdPrefix}-easing-select`}
          onChange={(e) => {
            const nextEasing = e.target.value as KeyframeEasing;
            onChange({
              easing: nextEasing,
              bezier: nextEasing === 'cubicBezier' ? effectiveBezier : bezier,
            });
          }}
          className="h-6 rounded border border-neutral-700 bg-neutral-900 px-1 text-[10px] text-white outline-none disabled:opacity-45"
        >
          <option value="linear">{t.animation.easingLinear}</option>
          <option value="easeIn">{t.animation.easingEaseIn}</option>
          <option value="easeOut">{t.animation.easingEaseOut}</option>
          <option value="easeInOut">{t.animation.easingEaseInOut}</option>
          <option value="step">{t.animation.easingStep}</option>
          <option value="cubicBezier">{t.animation.easingBezier}</option>
        </select>
      </label>

      {!hidePresetSelect && (
        <label className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-400" title={t.animation.keyframePreset}>
          <span className={narrow ? 'sr-only' : 'whitespace-nowrap'}>{t.animation.keyframePreset}</span>
          <select
            value={activePreset}
            disabled={disabled}
            data-testid={`${testIdPrefix}-preset-select`}
            onChange={(e) => {
              const preset = BEZIER_PRESETS.find((p) => p.id === e.target.value);
              if (preset) onChange({ easing: 'cubicBezier', bezier: [...preset.bezier] });
            }}
            className="h-6 rounded border border-neutral-700 bg-neutral-900 px-1 text-[10px] text-white outline-none disabled:opacity-45"
          >
            <option value="">{t.animation.presetCustom}</option>
            {BEZIER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {presetLabel(p.id)}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* Mini 56px curve preview trigger -> opens 220x160 popover */}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={`${testIdPrefix}-curve-expand-btn`}
        aria-expanded={popoverOpen}
        onClick={() => setPopoverOpen((v) => !v)}
        title={t.animation.curveExpand}
        className={`flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 transition disabled:opacity-45 ${
          popoverOpen
            ? 'border-sky-400/80 bg-sky-500/20 text-sky-100'
            : 'border-neutral-700 bg-neutral-900/90 text-neutral-300 hover:border-neutral-500 hover:text-white'
        }`}
      >
        {renderGraphSvg(48, 22, 3, 2, false)}
        {easing === 'cubicBezier' && !narrow && (
          <span className="hidden font-mono text-[9px] text-neutral-300 xl:inline">
            {effectiveBezier.map((v) => v.toFixed(2)).join(',')}
          </span>
        )}
        {popoverOpen ? <ChevronDown className="h-3 w-3 text-sky-300" /> : <Maximize2 className="h-2.5 w-2.5 text-neutral-400" />}
      </button>

      {popoverOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div data-popover-portal="true"
            ref={popoverRef}
            style={{ left: popoverPos.left, top: popoverPos.top, width: 264 }}
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-[1200] max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl border border-neutral-700/90 bg-neutral-950/95 p-2.5 shadow-2xl backdrop-blur-md"
          >
            <div className="mb-1.5 text-[10px] font-semibold text-sky-300">
              {t.animation.curveEditorTitle}
            </div>
            {renderExpandedBody(true)}
          </div>,
          document.body
        )}
    </div>
  );
};
