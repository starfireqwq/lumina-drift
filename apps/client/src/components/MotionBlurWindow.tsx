import React, { useRef } from 'react';
import {
  DEFAULT_GHOSTING_META,
  DEFAULT_MOTION_BLUR_META,
  type LayerModel,
  type MotionBlurMeta,
} from '@atelier/shared';
import { Sparkles, Wind } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { ToolWindow } from './workspace/ToolWindow';

export interface MotionBlurWindowProps {
  open: boolean;
  onClose: () => void;
  targetLayer: LayerModel | null;
  cameraLayer: LayerModel | null;
  canEdit: boolean;
  onUpdateMotionBlur: (layerId: string, next: MotionBlurMeta | null) => void;
}

const SHUTTER_PRESETS = [90, 180, 270, 360];

export const MotionBlurWindow: React.FC<MotionBlurWindowProps> = ({
  open,
  onClose,
  targetLayer,
  cameraLayer,
  canEdit,
  onUpdateMotionBlur,
}) => {
  const { t } = useI18n();
  const tm = t.motionBlur;
  const currentRef = useRef<MotionBlurMeta | null>(null);

  if (!open) return null;

  const activeTarget = targetLayer ?? cameraLayer;
  const scopeLabel = activeTarget?.meta?.camera
    ? tm.scopeCamera
    : activeTarget?.layerType === 'group'
      ? tm.scopeGroup
      : tm.scopeLayer;

  const current: MotionBlurMeta = activeTarget?.meta?.motionBlur ?? {
    ...DEFAULT_MOTION_BLUR_META,
    ghosting: { ...DEFAULT_GHOSTING_META },
  };
  currentRef.current = current;
  const ghost = current.ghosting ?? { ...DEFAULT_GHOSTING_META };

  const patch = (next: Partial<MotionBlurMeta>) => {
    if (!activeTarget || !canEdit) return;
    const base = currentRef.current ?? current;
    const merged: MotionBlurMeta = { ...base, ...next };
    currentRef.current = merged;
    onUpdateMotionBlur(activeTarget.id, merged);
  };

  const patchGhost = (next: Partial<typeof ghost>) => {
    if (!activeTarget || !canEdit) return;
    const base = currentRef.current ?? current;
    const baseGhost = base.ghosting ?? { ...DEFAULT_GHOSTING_META };
    const merged: MotionBlurMeta = { ...base, ghosting: { ...baseGhost, ...next } };
    currentRef.current = merged;
    onUpdateMotionBlur(activeTarget.id, merged);
  };

  return (
    <ToolWindow
      id="motion-blur-window"
      title={tm.title}
      onClose={onClose}
      initial={{ x: -24, y: 80, w: 292, h: 0 }}
      dataAttributes={{ 'data-testid': 'motion-blur-window' }}
    >
      <div className="flex flex-col gap-2.5 p-2.5 text-xs text-neutral-200">
        {activeTarget && (
          <div className="flex items-center justify-between rounded bg-neutral-900 px-2 py-1 text-[10px] text-neutral-400">
            <span>{scopeLabel}</span>
            <span className="truncate font-medium text-neutral-200">{activeTarget.name}</span>
          </div>
        )}

        {/* Motion Blur section */}
        <div className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
          <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-white">
            <span className="inline-flex items-center gap-1.5">
              <Wind className="h-3.5 w-3.5 text-sky-400" />
              {tm.enableBlur}
            </span>
            <input
              type="checkbox"
              data-testid="motion-blur-enable-toggle"
              checked={current.enabled}
              disabled={!canEdit || !activeTarget}
              onChange={(e) => patch({ enabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-neutral-300">{tm.shutterAngle}</span>
              <span className="font-mono text-sky-300">{current.shutterAngle}°</span>
            </div>
            <input
              type="range"
              data-testid="motion-blur-shutter-slider"
              min={0}
              max={360}
              step={5}
              value={current.shutterAngle}
              disabled={!canEdit || !activeTarget}
              onChange={(e) => patch({ shutterAngle: Number(e.target.value) })}
              className="w-full accent-sky-500"
            />
            <div className="flex gap-1">
              {SHUTTER_PRESETS.map((ang) => (
                <button
                  key={ang}
                  type="button"
                  disabled={!canEdit || !activeTarget}
                  onClick={() => patch({ shutterAngle: ang })}
                  className={`flex-1 rounded px-1 py-0.5 font-mono text-[10px] ${
                    current.shutterAngle === ang ? 'bg-sky-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                  }`}
                >
                  {ang}°
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-neutral-300">{tm.previewSamples}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={2}
                max={8}
                step={1}
                value={current.previewSamples}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patch({ previewSamples: Number(e.target.value) })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-4 text-right font-mono text-[10px]">{current.previewSamples}</span>
            </div>
          </label>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-neutral-300">{tm.exportSamples}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={8}
                max={32}
                step={2}
                value={current.exportSamples}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patch({ exportSamples: Number(e.target.value) })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-4 text-right font-mono text-[10px]">{current.exportSamples}</span>
            </div>
          </label>
        </div>

        {/* Afterimage Ghosting section */}
        <div className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
          <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-white">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              {tm.enableGhosting}
            </span>
            <input
              type="checkbox"
              data-testid="ghosting-enable-toggle"
              checked={ghost.enabled}
              disabled={!canEdit || !activeTarget}
              onChange={(e) => patchGhost({ enabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-neutral-300">{tm.ghostCount}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={1}
                max={12}
                value={ghost.count}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patchGhost({ count: Number(e.target.value) })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-4 text-right font-mono text-[10px]">{ghost.count}</span>
            </div>
          </label>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-neutral-300">{tm.ghostInterval}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={1}
                max={6}
                value={ghost.interval}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patchGhost({ interval: Number(e.target.value) })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-4 text-right font-mono text-[10px]">{ghost.interval}</span>
            </div>
          </label>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-neutral-300">{tm.ghostOpacity}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={Math.round(ghost.opacity * 100)}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patchGhost({ opacity: Number(e.target.value) / 100 })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-7 text-right font-mono text-[10px]">{Math.round(ghost.opacity * 100)}%</span>
            </div>
          </label>

          <div className="flex gap-1 text-[10px]">
            <button
              type="button"
              disabled={!canEdit || !activeTarget}
              onClick={() => patchGhost({ fadeCurve: 'linear' })}
              className={`flex-1 rounded px-2 py-1 ${ghost.fadeCurve === 'linear' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}
            >
              {tm.fadeLinear}
            </button>
            <button
              type="button"
              disabled={!canEdit || !activeTarget}
              onClick={() => patchGhost({ fadeCurve: 'easeOut' })}
              className={`flex-1 rounded px-2 py-1 ${ghost.fadeCurve === 'easeOut' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}
            >
              {tm.fadeEaseOut}
            </button>
          </div>

          <div className="flex items-center gap-1 text-[10px]">
            <button
              type="button"
              disabled={!canEdit || !activeTarget}
              onClick={() => patchGhost({ tintMode: 'original' })}
              className={`flex-1 rounded px-2 py-1 ${ghost.tintMode === 'original' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}
            >
              {tm.colorOriginal}
            </button>
            <button
              type="button"
              disabled={!canEdit || !activeTarget}
              onClick={() => patchGhost({ tintMode: 'tint' })}
              className={`flex-1 rounded px-2 py-1 ${ghost.tintMode === 'tint' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}
            >
              {tm.colorTint}
            </button>
            {ghost.tintMode === 'tint' && (
              <input
                type="color"
                value={ghost.tintColor}
                disabled={!canEdit || !activeTarget}
                onChange={(e) => patchGhost({ tintColor: e.target.value })}
                className="h-6 w-7 cursor-pointer rounded border border-neutral-700 bg-transparent p-0"
                title={tm.tintColor}
              />
            )}
          </div>
        </div>

        <p className="text-[10px] leading-relaxed text-neutral-400">{tm.hintStill}</p>
      </div>
    </ToolWindow>
  );
};
