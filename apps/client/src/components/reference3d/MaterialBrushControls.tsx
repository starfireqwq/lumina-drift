/**
 * Plain-language Material Brush Controls:
 * One-click material spheres (Matte, Gold Foil, Glossy Silver, Lacquer, Brushed Metal, Emboss)
 * + 3 beginner-friendly sliders (Metallic Sheen, Smoothness, Raised Relief) + Foil Grain.
 */
import type { ReactNode } from 'react';
import React, { useEffect, useRef } from 'react';
import { Eraser, ImagePlus, Layers, PaintBucket, Paintbrush, Redo2, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  MATERIAL_BRUSH_PRESETS,
  materialPresetLabel,
  materialBrushStore,
  materialFoilParams,
  useSurfaceMaterial,
  type MaterialBrushPreset,
  type SurfaceMaterialConfig,
} from '../../engine/materialBrush';
import { FOIL_ENV_PRESETS, renderFoilPatchRgba, type FoilEnvPresetId } from '../../engine/foilEnvReflection';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import type { useCanvasHistory } from '../../engine/reference3d/canvasHistory';
import { useScene3D } from './scene3dHooks';

interface Props {
  paint3DActive?: boolean;
  onTogglePaint3D?: (active: boolean) => void;
  paint3DEraser?: boolean;
  onTogglePaint3DEraser?: (eraser: boolean) => void;
  paint3DRadius?: number;
  onChangePaint3DRadius?: (r: number) => void;
  history?: ReturnType<typeof useCanvasHistory>;
  onClear3DPaint?: () => void;
  onApplySuggestedColor?: (hex: string) => void;
  /** Brush colour, for the sample strip */
  color?: string;
  onCreateFoilCardDemo?: () => void;
  onPastePicture?: () => void;
  onPasteLayer?: () => void;
  onFill3D?: () => void;
  /** The whole object gets the material and keeps its colours */
  onMaterial3D?: () => void;
  /** Live surrounding reflection strength slider hooks for the selected painted 3D object */
  onSurroundReflectStart?: () => void;
  onSurroundReflectChange?: (v: number) => void;
  onSurroundReflectEnd?: (v: number) => void;
  onIridescenceBlurStart?: () => void;
  onIridescenceBlurChange?: (v: number) => void;
  onIridescenceBlurEnd?: (v: number) => void;
  textureControls?: ReactNode;
}

/** What the foil looks like now, in the brush colour: a small sheet with the whole light sweep on it */
function FoilSwatch({ mat, color }: { mat: SurfaceMaterialConfig; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const ctx = ref.current?.getContext('2d');
      if (!ctx) return;
      const { width, height } = ctx.canvas;
      // The sheet stands for a canvas twice this wide, so creases show at a natural size
      const pixels = renderFoilPatchRgba(0, 0, width, height, width, width * 0.6, materialFoilParams(mat, color));
      ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [mat, color]);
  return <canvas ref={ref} width={400} height={96} data-testid="mat-foil-swatch" aria-hidden className="h-12 w-full rounded-md border border-white/10" />;
}

export function MaterialBrushControls({
  paint3DActive = false,
  onTogglePaint3D,
  paint3DEraser = false,
  onTogglePaint3DEraser,
  paint3DRadius = 26,
  onChangePaint3DRadius,
  history,
  onClear3DPaint,
  onApplySuggestedColor,
  color,
  onCreateFoilCardDemo,
  onPastePicture,
  onPasteLayer,
  onFill3D,
  onMaterial3D,
  onSurroundReflectStart,
  onSurroundReflectChange,
  onSurroundReflectEnd,
  onIridescenceBlurStart,
  onIridescenceBlurChange,
  onIridescenceBlurEnd,
  textureControls,
}: Props) {
  const { t } = useI18n();
  const mb = t.materialBrush;
  const mat = useSurfaceMaterial();
  const scene3d = useScene3D();
  const editingBlur = useRef(false);
  const finishBlur = (event: React.SyntheticEvent<HTMLInputElement>) => {
    if (!editingBlur.current) return;
    editingBlur.current = false;
    onIridescenceBlurEnd?.(Number(event.currentTarget.value));
  };
  const turnOn = { enabled: true }, on = mat.enabled;

  const sliderRow = (label: string, value: number, onChange: (v: number) => void, testId?: string) => (
    <label className="flex items-center gap-2 text-[10px] text-neutral-300">
      <span className="w-20 shrink-0 text-neutral-400">{label}</span>
      <input
        type="range"
        data-testid={testId}
        min={0}
        max={1}
        step={0.02}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="min-w-0 flex-1 accent-amber-400"
      />
      <span className="w-8 text-right text-neutral-400">{Math.round(value * 100)}%</span>
    </label>
  );

  return (
    <div className="space-y-2 rounded-md border border-neutral-800/90 bg-neutral-900/50 p-2 text-[11px]" data-testid="material-brush-controls">
      {onTogglePaint3D && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="r3d-surface-paint-toggle"
              onClick={() => {
                const next = !paint3DActive;
                if (next && !mat.enabled) materialBrushStore.update({ enabled: true });
                onTogglePaint3D(next);
              }}
              className={`flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md border px-2 font-medium transition ${
                paint3DActive
                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                  : 'border-neutral-700 bg-neutral-800/80 text-neutral-200 hover:bg-neutral-700'
              }`}
            >
              <Paintbrush className="h-3.5 w-3.5" />
              <span>{paint3DActive ? mb.paintingOn3DActive : mb.paintOn3DBtn}</span>
            </button>
            {paint3DActive && onTogglePaint3DEraser && (
              <button
                type="button"
                title={mb.eraser3D}
                onClick={() => onTogglePaint3DEraser(!paint3DEraser)}
                className={`flex h-7 w-7 items-center justify-center rounded-md border ${
                  paint3DEraser
                    ? 'border-indigo-400 bg-indigo-500/30 text-indigo-100'
                    : 'border-neutral-700 bg-neutral-800 text-neutral-300 hover:text-white'
                }`}
              >
                <Eraser className="h-3.5 w-3.5" />
              </button>
            )}
            {history && ([['undo', Undo2, history.canUndo], ['redo', Redo2, history.canRedo]] as const).map(([act, Icon, can]) => (
              <button
                key={act}
                type="button"
                disabled={!can}
                onClick={history[act]}
                title={t.reference3d[act]}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-neutral-700 bg-neutral-800 text-neutral-300 hover:text-white disabled:opacity-40"
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
            {onClear3DPaint && (
              <button
                type="button"
                onClick={onClear3DPaint}
                title={mb.clear3DPaint}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-neutral-700 bg-neutral-800 text-neutral-400 hover:border-rose-500/50 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {paint3DActive && onChangePaint3DRadius && (
            <label className="flex items-center gap-2 text-[10px] text-neutral-300">
              <span className="w-20 shrink-0 text-neutral-400">{mb.brushSize3D}</span>
              <input
                type="range"
                min={4}
                max={120}
                step={2}
                value={paint3DRadius}
                onChange={(e) => onChangePaint3DRadius(Number(e.target.value))}
                className="min-w-0 flex-1 accent-amber-400"
              />
              <span className="w-8 text-right text-neutral-400">{paint3DRadius}px</span>
            </label>
          )}
          {paint3DActive && (
            <>
              <div className="grid grid-cols-[auto_repeat(4,minmax(0,1fr))] items-center gap-1 text-[10px]">
                <span className="row-span-2 mr-1 max-w-20 text-neutral-400">{mb.partsLabel}</span>
                {(['color', 'gloss', 'metal', 'rainbow', 'relief', 'glow', 'glass'] as const).map((part) => (
                  <button
                    key={part}
                    type="button"
                    aria-pressed={mat.parts3D[part]}
                    data-testid={`r3d-part-${part}`}
                    onClick={() => materialBrushStore.update({ parts3D: { ...mat.parts3D, [part]: !mat.parts3D[part] } })}
                    className={`h-6 min-w-0 truncate rounded border px-1 [@media(pointer:coarse)]:h-9 ${mat.parts3D[part] ? 'border-amber-400/70 bg-amber-500/20 text-amber-100' : 'border-neutral-700 bg-neutral-800 text-neutral-400'}`}
                  >
                    {mb.mapChannels[part]}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1">
                {([[onPastePicture, mb.pastePicture, 'r3d-paste-picture', ImagePlus], [onPasteLayer, mb.pasteLayer, 'r3d-paste-layer', Layers], [onFill3D, mb.fillObject, 'r3d-fill-object', PaintBucket], [onMaterial3D, mb.materialOnly, 'r3d-material-object', Sparkles]] as const).map(([run, label, id, Icon]) => run && (
                  <button key={id} type="button" data-testid={id} onClick={run} className="flex h-7 flex-auto items-center justify-center gap-1 rounded-md border border-neutral-700 bg-neutral-800 px-2 text-[10px] text-neutral-200 hover:bg-neutral-700">
                    <Icon className="h-3.5 w-3.5" />{label}
                  </button>
                ))}
              </div>
              {textureControls}
            </>
          )}
          <p className="text-[10px] leading-snug text-neutral-400">{mb.paintOn3DHint}</p>
          {onCreateFoilCardDemo && (
            <button
              type="button"
              data-testid="r3d-foil-card-quickstart"
              onClick={onCreateFoilCardDemo}
              className="flex h-6 w-full items-center justify-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 text-[10px] text-amber-200 hover:bg-amber-500/25"
            >
              <Sparkles className="h-3 w-3" />
              <span>{mb.quickStartFoilCard}</span>
            </button>
          )}
        </div>
      )}

      {/* Enable toggle */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-neutral-800/80 pt-1.5">
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            data-testid="mat-enable"
            checked={on}
            onChange={(e) => materialBrushStore.update({ enabled: e.target.checked })}
            className="accent-amber-400"
          />
          <span className="font-medium text-neutral-200">{mb.enableMaterialBrush}</span>
        </label>
      </div>

      {/* Visual one-click material spheres */}
      <div className="grid grid-cols-3 gap-1.5">
        {MATERIAL_BRUSH_PRESETS.map((preset) => {
          const active = on && mat.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`mat-preset-${preset.id}`}
              onClick={() => {
                materialBrushStore.applyPreset(preset.id);
                onApplySuggestedColor?.(preset.suggestedColor);
              }}
              className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-1.5 transition ${
                active
                  ? 'border-amber-400/80 bg-amber-500/15 text-amber-100'
                  : 'border-neutral-800 bg-neutral-950/60 text-neutral-300 hover:border-neutral-600'
              }`}
            >
              <span
                className="h-6 w-6 rounded-full border border-white/20 shadow-inner"
                style={{ background: preset.previewGradient }}
              />
              <span className="truncate text-[10px]">{materialPresetLabel(mb, preset.id)}</span>
            </button>
          );
        })}
      </div>

      {color && on && mat.metallic >= 0.15 && <FoilSwatch mat={mat} color={color} />}

      {/* Plain-language sliders */}
      <div className="space-y-1 pt-0.5">
        {sliderRow(mb.metallicLabel, mat.metallic, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', metallic: v }))}
        {sliderRow(mb.roughnessLabel, 1 - mat.smoothness, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', smoothness: 1 - v }), 'mat-roughness')}
        {sliderRow(mb.bumpLabel, mat.bump, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', bump: v }))}
        {sliderRow(mb.foilGrainLabel, mat.foilGrain, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', foilGrain: v }))}
        {sliderRow(mb.iridescenceLabel, mat.iridescence, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', iridescence: v }))}
        <label className="flex items-center gap-2 text-[10px] text-neutral-300">
          <span className="w-20 shrink-0 text-neutral-400">{mb.iridescenceBlurLabel}</span>
          <input
            type="range" data-testid="mat-iridescence-blur" min={0} max={1} step={0.01}
            value={mat.iridescenceBlur ?? 0}
            onChange={(event) => {
              const v = Number(event.currentTarget.value);
              if (!editingBlur.current) onIridescenceBlurStart?.();
              editingBlur.current = true;
              materialBrushStore.update({ ...turnOn, presetId: 'custom', iridescenceBlur: v });
              onIridescenceBlurChange?.(v);
            }}
            onPointerUp={finishBlur} onPointerCancel={finishBlur} onKeyUp={finishBlur} onBlur={finishBlur}
            className="min-w-0 flex-1 accent-amber-400"
          />
          <span className="w-8 text-right text-neutral-400">{Math.round((mat.iridescenceBlur ?? 0) * 100)}%</span>
        </label>
        {sliderRow(mb.glowLabel, mat.glow, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', glow: v }))}
        {sliderRow(mb.glassLabel, mat.glass, (v) => materialBrushStore.update({ ...turnOn, presetId: 'custom', glass: v }))}
        {on && (mat.metallic >= 0.15 || mat.glass > 0.01) && (
          <label className="flex items-center gap-2 text-[10px] text-neutral-300" title={mb.surroundReflectHint}>
            <span className="w-20 shrink-0 truncate text-neutral-400">{mb.surroundReflectLabel}</span>
            <input
              type="range"
              data-testid="mat-surround-reflect"
              min={0}
              max={1}
              step={0.02}
              value={mat.surroundReflect}
              onPointerDown={() => onSurroundReflectStart?.()}
              onChange={(e) => {
                const v = Number(e.target.value);
                materialBrushStore.update({ surroundReflect: v });
                onSurroundReflectChange?.(v);
              }}
              onPointerUp={(e) => onSurroundReflectEnd?.(Number((e.target as HTMLInputElement).value))}
              onKeyUp={(e) => onSurroundReflectEnd?.(Number((e.target as HTMLInputElement).value))}
              className="min-w-0 flex-1 accent-amber-400"
            />
            <span className="w-8 shrink-0 text-right text-neutral-400">{Math.round(mat.surroundReflect * 100)}%</span>
          </label>
        )}
        {on && mat.metallic >= 0.15 && (
          <div className="space-y-1 border-t border-neutral-800/70 pt-1.5">
            {sliderRow(mb.bandsLabel, (mat.bands - 0.5) / 5.5, (v) => materialBrushStore.update({ bands: 0.5 + v * 5.5 }))}
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="shrink-0 text-neutral-400">{mb.envPresetLabel}</span>
              <select
                data-testid="mat-env-preset"
                value={mat.envPreset}
                onChange={(e) => materialBrushStore.update({ envPreset: e.target.value as FoilEnvPresetId })}
                className="atelier-field h-6 min-w-0 flex-1 px-1.5 text-[10px]"
              >
                {FOIL_ENV_PRESETS.map((envId) => (
                  <option key={envId} value={envId}>
                    {mb.envPresets[envId]}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-[10px] text-neutral-300">
              <span className="w-20 shrink-0 text-neutral-400">{mb.lightAngleLabel}</span>
              <input
                type="range"
                data-testid="mat-light-angle"
                min={-180}
                max={180}
                step={2}
                value={Math.round(mat.lightAngle)}
                onChange={(e) => {
                  const angle = Number(e.target.value);
                  materialBrushStore.update({ lightAngle: angle });
                  scene3dStore.update((d) => { d.light.azimuth = angle; }, { checkpoint: false });
                }}
                className="min-w-0 flex-1 accent-amber-400"
              />
              <span className="w-8 text-right text-neutral-400">{Math.round(mat.lightAngle)}°</span>
            </label>
            <label className="flex items-center gap-2 text-[10px] text-neutral-300">
              <span className="w-20 shrink-0 text-neutral-400">{mb.lightTiltLabel}</span>
              <input
                type="range"
                data-testid="mat-light-tilt"
                min={-1}
                max={1}
                step={0.02}
                value={mat.lightTilt}
                onChange={(e) => materialBrushStore.update({ lightTilt: Number(e.target.value) })}
                className="min-w-0 flex-1 accent-amber-400"
              />
              <span className="w-8 text-right text-neutral-400">{Math.round(mat.lightTilt * 100)}%</span>
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
