import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_STABILIZER_FAST_LEVEL, stabilizerLevelToPercent, stabilizerPercentToLevel, MAX_DAB_COUNT, MIN_BRUSH_SPACING } from '@atelier/shared';
import { Dices, Paintbrush, RotateCcw, Undo2, Upload } from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierConfirm } from './atelierDialogStore';
import { usePanelWindow } from './workspace/panelPopout';
import { AntiAliasSelector } from './AntiAliasSelector';
import { BrushEnginePanel } from './BrushEnginePanel';
import { BrushScratchpadCanvas } from './BrushScratchpadCanvas';
import { useWheelStep } from '../hooks/useWheelStep';
import type { BrushProperties } from '../engine/BrushRenderer';
import type { BrushToolId } from '../engine/brushToolSettings';
import { BRUSH_VARIATION_KEYS, type BrushVariationAmounts } from '../engine/brushVariation';
import {
  getTouchSimulatedPressure,
  setTouchSimulatedPressure,
  subscribeTouchSimulatedPressure,
} from '../engine/inputPreferences';
import { MAX_BRUSH_SIZE } from './workspace/toolCatalog';
import { sizeToSliderPos, sliderPosToSize } from './workspace/touchCanvasPrefs';
import { useI18n } from '../context/I18nContext';

interface BrushSettingsModalProps {
  tool: BrushToolId;
  brushProps: BrushProperties;
  onChange: (props: Partial<BrushProperties>) => void;
  onReset: () => void;
  onUploadTip: (file: File) => void;
  onClearTip: () => void;
  /** Present while there is a selection: use it as the tip */
  onTipFromSelection?: () => void;
  onImportBrushes: () => void;
  renderPreview: () => HTMLCanvasElement | null;
  onClose: () => void;
  savePresetName?: string | null;
  onSaveToPreset?: () => Promise<boolean> | boolean;
  /** 筆刷隨機變化 */
  variation?: BrushVariationAmounts;
  onChangeVariation?: (amounts: BrushVariationAmounts) => void;
  onVary?: () => void;
  onRevertVary?: () => void;
  canRevertVary?: boolean;
}

/** A switch row with a one-line explanation, styled like the other brush settings rows */
const CheckRow: React.FC<{ label: string; hint: string; setting: string; checked: boolean; onChange: (on: boolean) => void }> = ({
  label, hint, setting, checked, onChange,
}) => (
  <label className="flex items-start justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-2.5 py-2 text-[11px] text-neutral-200 cursor-pointer" title={hint}>
    <span className="flex flex-col gap-0.5">
      <span className="font-medium text-neutral-100">{label}</span>
      <span className="text-[10px] text-neutral-400">{hint}</span>
    </span>
    <input type="checkbox" data-setting={setting} checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 shrink-0" />
  </label>
);

const Field: React.FC<{ label: string; hint: string; value: number; min: number; max: number; step?: number; format: (v: number) => string; onChange: (v: number) => void; sizeScale?: boolean; trackColor?: string }> = ({
  label, hint, value, min, max, step = 1, format, onChange, sizeScale = false, trackColor,
}) => {
  const fieldRef = useRef<HTMLLabelElement>(null);
  useWheelStep(fieldRef, (steps) => {
    const next = Math.max(min, Math.min(max, Math.round((value + steps * step) * 1000) / 1000));
    if (next !== value) onChange(next);
  });
  return (
    <label ref={fieldRef} className="block space-y-0.5" title={hint}>
      <span className="flex justify-between text-[11px]">
        <span className="text-neutral-200">{label}{hint ? <span className="ml-1 text-neutral-500">{hint}</span> : null}</span>
        <span className="font-mono tabular-nums text-indigo-300">{format(value)}</span>
      </span>
      {sizeScale ? (
        <input type="range" min={0} max={1} step={0.002} value={sizeToSliderPos(value)} aria-valuetext={format(value)}
          onChange={(e) => onChange(sliderPosToSize(Number(e.target.value)))} aria-label={label} className="w-full" />
      ) : (
        <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}
          data-opacity-track={trackColor} className={`w-full ${trackColor ? 'atelier-opacity-range' : ''}`} style={trackColor ? { ['--op-color' as string]: trackColor } : undefined} />
      )}
    </label>
  );
};

/** 筆刷詳細設定: every setting of one brush tool, with reset to default, tip upload and brush import */
export const BrushSettingsModal: React.FC<BrushSettingsModalProps> = ({
  tool, brushProps: p, onChange, onReset, onUploadTip, onClearTip, onTipFromSelection, onImportBrushes, renderPreview, onClose,
  savePresetName, onSaveToPreset, variation, onChangeVariation, onVary, onRevertVary, canRevertVary,
}) => {
  const { t } = useI18n();
  const panelWin = usePanelWindow();
  const fileRef = useRef<HTMLInputElement>(null);
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved' | 'error' | null>(null);
  const touchSimulatedPressure = useSyncExternalStore(
    subscribeTouchSimulatedPressure,
    getTouchSimulatedPressure,
    getTouchSimulatedPressure,
  );
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  const isEraser = tool === 'eraser';
  const toolName = tool === 'brush' ? t.tools.brush : tool === 'pencil' ? t.tools.pencil : t.tools.eraser;

  useEffect(() => {
    if (saveStatus !== 'saved') return;
    const timeout = window.setTimeout(() => setSaveStatus(null), 2500);
    return () => window.clearTimeout(timeout);
  }, [saveStatus]);

  const saveToPreset = async () => {
    if (!onSaveToPreset || saveStatus === 'saving') return;
    setSaveStatus('saving');
    try {
      setSaveStatus(await onSaveToPreset() ? 'saved' : 'error');
    } catch {
      setSaveStatus('error');
    }
  };

  return (
    <AtelierModal
      title={`${t.studio.brushDetailSettings}：${toolName}`}
      subtitle={t.studio.brushDetailsSubtitle}
      icon={<Paintbrush />}
      width="lg"
      onClose={onClose}
      footer={
        <>
          {saveStatus === 'error' && <p role="alert" className="basis-full text-right text-xs text-red-300">{t.brushPreset.storageError}</p>}
          <button type="button" className={`${modalButton.secondary} mr-auto flex items-center gap-1`} onClick={async () => {
            if (await atelierConfirm(`${t.studio.restoreDefaultsConfirm} (${toolName})`, { tone: 'danger', targetWindow: panelWin })) onReset();
          }}>
            <RotateCcw className="h-3.5 w-3.5" />{t.studio.restoreBrushDefaults}
          </button>
          {!isEraser && <button type="button" className={modalButton.secondary} onClick={onImportBrushes}>{t.studio.importBrushFile}</button>}
          {savePresetName && onSaveToPreset && (
            <button type="button" className={modalButton.secondary} disabled={saveStatus === 'saving'} onClick={saveToPreset}>
              <span aria-live="polite">{saveStatus === 'saved' ? t.brushPreset.savedToPreset : t.brushPreset.saveToPreset.replace('{name}', () => savePresetName)}</span>
            </button>
          )}
          <button type="button" className={modalButton.primary} onClick={onClose}>{t.common.done}</button>
        </>
      }
    >
      <div className="mb-3">
        <BrushScratchpadCanvas brushProps={p} height={126} />
      </div>
      <div className={isEraser ? undefined : 'grid gap-4 sm:grid-cols-2 [&>*]:min-w-0'}>
        <div className="space-y-3">
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-white">{t.studio.sizeAndPressure}</h3>
            <Field label={t.toolOptions.size} hint="" value={p.size} min={1} max={MAX_BRUSH_SIZE} sizeScale format={(v) => `${v}px`} onChange={(v) => onChange({ size: v })} />
            <Field label={t.studio.minSize} hint={t.studio.minSizeHint}
              value={p.dynamics?.size?.min !== undefined ? Math.round(p.dynamics.size.min * 100) : Math.round((p.minSize / Math.max(1, p.size)) * 100)}
              min={0} max={100}
              format={(v) => `${v}%`}
              onChange={(v) => {
                const nextMinSize = Math.max(0, Math.round(((p.size * v) / 100) * 10) / 10);
                onChange(p.dynamics?.size
                  ? { minSize: nextMinSize, dynamics: { ...p.dynamics, size: { ...p.dynamics.size, min: v / 100 } } }
                  : { minSize: nextMinSize });
              }} />
          </section>
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-white">{t.studio.density}</h3>
            <Field label={t.toolOptions.opacity} hint={t.studio.opacityHint} value={p.opacity} min={0.01} max={1} step={0.01} format={pct} trackColor={isEraser ? undefined : p.color} onChange={(v) => onChange({ opacity: v })} />
            {!isEraser && <>
              <Field label={t.toolOptions.flow} hint={t.studio.flowHint} value={p.flow} min={0.01} max={1} step={0.01} format={pct} onChange={(v) => onChange({ flow: v })} />
              <Field label={t.toolOptions.hardness} hint={t.studio.hardnessHint} value={p.hardness} min={0} max={1} step={0.01} format={pct} onChange={(v) => onChange({ hardness: v })} />
            </>}
            <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-neutral-300">
              <span className="shrink-0">{t.studio.antiAlias}</span>
              <AntiAliasSelector compact requireCoverage={isEraser} value={p.antiAlias} onChange={(antiAlias) => onChange({ antiAlias })} />
            </div>
          </section>
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-white">{t.studio.strokeSection}</h3>
            {!isEraser && <>
              <Field label={t.studio.spacing} hint={t.studio.spacingHint} value={p.spacing} min={MIN_BRUSH_SPACING} max={1.5} step={0.01} format={pct} onChange={(v) => onChange({ spacing: v })} />
              <Field label={t.studio.scatter} hint={t.studio.scatterHint} value={p.scatter} min={0} max={1} step={0.01} format={pct} onChange={(v) => onChange({ scatter: v })} />
              {p.brushType === 'airbrush' && (
                <Field label={t.studio.airbrushBuildUp} hint={t.studio.airbrushBuildUpHint} value={p.airbrushBuildUp ?? 0} min={0} max={1} step={0.01} format={pct} onChange={(v) => onChange({ airbrushBuildUp: v })} />
              )}
              <CheckRow label={t.studio.scatterBoth} hint={t.studio.scatterBothHint} setting="scatter-both"
                checked={Boolean(p.scatterBoth)} onChange={(on) => onChange({ scatterBoth: on })} />
              <Field label={t.studio.dabCount} hint={t.studio.dabCountHint} value={p.dabCount ?? 1} min={1} max={MAX_DAB_COUNT} step={1} format={String} onChange={(v) => onChange({ dabCount: v })} />
              {(p.dabCount ?? 1) > 1 && (
                <Field label={t.studio.dabCountJitter} hint={t.studio.dabCountHint} value={p.dynamics?.count?.random ?? 0} min={0} max={1} step={0.01} format={pct}
                  onChange={(v) => onChange({ dynamics: { ...p.dynamics, count: { ...p.dynamics?.count, random: v } } })} />
              )}
              <CheckRow label={t.studio.flipTipX} hint={t.studio.flipTipHint} setting="flip-x"
                checked={Boolean(p.flipX)} onChange={(on) => onChange({ flipX: on })} />
              <CheckRow label={t.studio.flipTipY} hint={t.studio.flipTipHint} setting="flip-y"
                checked={Boolean(p.flipY)} onChange={(on) => onChange({ flipY: on })} />
            </>}
            <Field label={t.toolOptions.stabilizer} hint={t.studio.stabilizerHint} value={stabilizerLevelToPercent(p.stabilizerLevel)}
              min={0} max={100} step={1} format={String}
              onChange={(v) => onChange({ stabilizerLevel: stabilizerPercentToLevel(v) })} />
            <CheckRow label={t.studio.stabilizerSpeed} hint={t.studio.stabilizerSpeedHint} setting="stabilizer-speed"
              checked={Boolean(p.stabilizerSpeedAdaptive)}
              onChange={(on) => onChange({ stabilizerSpeedAdaptive: on, ...(on && p.stabilizerFastLevel === undefined ? { stabilizerFastLevel: DEFAULT_STABILIZER_FAST_LEVEL } : {}) })} />
            {p.stabilizerSpeedAdaptive && (
              <Field label={t.studio.stabilizerFast} hint={t.studio.stabilizerSpeedHint} value={stabilizerLevelToPercent(p.stabilizerFastLevel ?? DEFAULT_STABILIZER_FAST_LEVEL)}
                min={0} max={100} step={1} format={String}
                onChange={(v) => onChange({ stabilizerFastLevel: stabilizerPercentToLevel(v) })} />
            )}
            {!isEraser && (
              <CheckRow label={t.studio.pixelPerfect} hint={t.studio.pixelPerfectHint} setting="pixel-perfect"
                checked={Boolean(p.pixelPerfect)} onChange={(on) => onChange({ pixelPerfect: on })} />
            )}
            {!isEraser && (
              <CheckRow label={t.studio.markerMode} hint={t.studio.markerModeHint} setting="marker-mode"
                checked={Boolean(p.markerMode)} onChange={(on) => onChange({ markerMode: on })} />
            )}
            <label
              className="flex items-start justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-2.5 py-2 text-[11px] text-neutral-200 cursor-pointer"
              title={t.settings.touchSimulatedPressureDesc}
            >
              <span className="flex flex-col gap-0.5">
                <span className="font-medium text-neutral-100">{t.settings.touchSimulatedPressure}</span>
                <span className="text-[10px] text-neutral-400">{t.settings.touchSimulatedPressureDesc}</span>
              </span>
              <input
                type="checkbox"
                data-setting="touch-simulated-pressure"
                checked={touchSimulatedPressure}
                onChange={(e) => setTouchSimulatedPressure(e.target.checked)}
                className="mt-0.5 shrink-0"
              />
            </label>
          </section>
          {!isEraser && variation && onVary && <section className="space-y-2" data-section="brush-variation">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-white" title={t.studio.brushVariationHint}>{t.studio.brushVariation}</h3>
              <div className="flex items-center gap-1">
                <button type="button" data-action="brush-vary" onClick={onVary} title={t.studio.brushVariationHint}
                  className="flex items-center gap-1 rounded-md border border-indigo-500/60 bg-indigo-500/15 px-2 py-1 text-[11px] text-indigo-100 hover:bg-indigo-500/30">
                  <Dices className="h-3 w-3" />{t.studio.brushVary}
                </button>
                <button type="button" data-action="brush-vary-revert" onClick={onRevertVary} disabled={!canRevertVary}
                  className="flex items-center gap-1 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800 disabled:opacity-40 disabled:hover:bg-transparent">
                  <Undo2 className="h-3 w-3" />{t.studio.brushVaryRevert}
                </button>
              </div>
            </div>
            <p className="text-[10px] text-neutral-500">{t.studio.brushVariationHint}</p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {BRUSH_VARIATION_KEYS.map((key) => (
                <Field key={key} label={t.studio.brushVaryAmounts[key]} hint="" value={variation[key]} min={0} max={1} step={0.01} format={pct}
                  onChange={(v) => onChangeVariation?.({ ...variation, [key]: v })} />
              ))}
            </div>
          </section>}
          {!isEraser && <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-white">{t.studio.brushTipShape}</h3>
            <div className="flex items-center gap-2">
              <span className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg border border-neutral-700 bg-neutral-100">
                {p.customBrushUrl ? <img src={p.customBrushUrl} alt={t.studio.customTip} className="h-full w-full object-contain" /> : <span className="h-7 w-7 rounded-full bg-neutral-900" aria-label={t.studio.circleTip} />}
              </span>
              <div className="flex flex-col gap-1">
                <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-1 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
                  <Upload className="h-3 w-3" />{t.studio.uploadTipImage}
                </button>
                {onTipFromSelection && (
                  <button type="button" data-testid="brush-tip-from-selection" onClick={onTipFromSelection} title={t.selectionPlus.brushTipHint}
                    className="flex items-center gap-1 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
                    {t.studio.tipFromSelection}
                  </button>
                )}
                {p.customBrushUrl && (
                  <button type="button" onClick={onClearTip} className="rounded-md px-2 py-0.5 text-left text-[11px] text-neutral-400 hover:text-white">{t.studio.revertCircleTip}</button>
                )}
              </div>
              <input ref={fileRef} type="file" accept="image/png,image/webp,image/jpeg,image/svg+xml" className="hidden" aria-label={t.studio.uploadTipImage}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadTip(f); e.target.value = ''; }} />
            </div>
            <p className="text-[10px] text-neutral-500">{t.studio.tipPngHint}</p>
            {p.customBrushUrl && (
              <CheckRow label={t.studio.tipKeepColor} hint={t.studio.tipKeepColorHint} setting="tip-keep-color"
                checked={Boolean(p.tipKeepColor)} onChange={(on) => onChange({ tipKeepColor: on })} />
            )}
          </section>}
        </div>
        {!isEraser && <div>
          <BrushEnginePanel brushProps={p} onChange={onChange} renderPreview={renderPreview} />
        </div>}
      </div>
    </AtelierModal>
  );
};
