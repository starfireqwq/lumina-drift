import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Grip, Plus, Sliders, Sparkles, Trash2 } from 'lucide-react';
import {
  defaultFilterMaskParams,
  FILTER_MASK_PARAMS,
  filterMaskParam,
  hasActiveLayerEffects,
  normalizeLayerEffectsMeta,
  normalizeLayerFilterMasks,
  type FilterMaskKind,
  type LayerEffectsMeta,
  type LayerFilterMask,
  type LayerModel,
} from '@atelier/shared';
import type { Translations } from '../locales';
import { atelierConfirm } from './atelierDialogStore';
import { FILTER_MASK_KINDS, filterMaskParamLabel } from './filterMaskControls';
import { LayerStylesSection, MiniSlider } from './LayerStylesSection';
import { foilLook } from './workspace/useFoilLayer';
import { fullLayerEffects, savedLayerEffects, withLightAngle, type FullLayerEffects } from '../engine/layerStyles';

type PropertyTab = 'border' | 'screentone' | 'filterMask';

interface LayerPropertiesPanelProps {
  layer: LayerModel | null;
  disabled?: boolean;
  t: Translations;
  panelWin?: typeof window | null;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => unknown;
  onPreviewLayerEffects?: (layerId: string, effects: LayerEffectsMeta | null) => void;
  onBakeScreentone?: (layerId: string, opts: { density: number; angleRad: number; dotScale: number }) => void;
  onOpenFilterMaskModal?: (layerId: string) => void;
  /** The light the effects of the canvas share, and turning it for every layer that follows it */
  light: number;
  onTurnLight?: (angle: number, commit: boolean) => void;
  /** How many layers a style goes to when it is pasted, and putting it on them (null: no style) */
  styleTargetCount: number;
  onApplyLayerStyle?: (effects: LayerEffectsMeta | null) => void;
}

type MetaPatch = Pick<NonNullable<LayerModel['meta']>, 'effects' | 'filterMasks'>;
type PropsPatch = Partial<Pick<LayerModel, 'screentoneEnabled' | 'screentoneLpi' | 'screentoneAngle' | 'screentoneDotScale'>>;
interface PendingEdit { layer: LayerModel; props: PropsPatch; meta: MetaPatch }
/** A slider being dragged saves this often, and once more when it is let go */
const SAVE_EVERY_MS = 120;

export const LayerPropertiesPanel: React.FC<LayerPropertiesPanelProps> = ({
  layer: savedLayer,
  disabled,
  t,
  panelWin,
  onUpdateLayerProps,
  onPreviewLayerEffects,
  onBakeScreentone,
  onOpenFilterMaskModal,
  light,
  onTurnLight,
  styleTargetCount,
  onApplyLayerStyle,
}) => {
  const [activeTab, setActiveTab] = useState<PropertyTab>('border');
  const [newFilterKind, setNewFilterKind] = useState<FilterMaskKind>('gaussian');

  // Edits not saved yet: shown at once, so the next edit starts from them and not from the last saved copy
  const [unsaved, setUnsaved] = useState<{ id: string; props: PropsPatch; meta: MetaPatch } | null>(null);
  const layer = savedLayer && unsaved?.id === savedLayer.id
    ? { ...savedLayer, ...unsaved.props, meta: { ...(savedLayer.meta ?? {}), ...unsaved.meta } }
    : savedLayer;
  const savedLayerRef = useRef(savedLayer);
  savedLayerRef.current = savedLayer;
  const updateRef = useRef(onUpdateLayerProps);
  updateRef.current = onUpdateLayerProps;
  const previewRef = useRef(onPreviewLayerEffects);
  previewRef.current = onPreviewLayerEffects;
  const pendingRef = useRef<PendingEdit | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The effects being dragged, not saved yet: the canvas shows them as a preview */
  const previewingRef = useRef<{ layer: LayerModel; effects: LayerEffectsMeta } | null>(null);
  /** The shared light while it is turned */
  const turningRef = useRef<number | null>(null);
  const turnLightRef = useRef(onTurnLight);
  turnLightRef.current = onTurnLight;
  const savesRef = useRef(0);

  const flush = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    const current = savedLayerRef.current?.id === pending.layer.id ? savedLayerRef.current : pending.layer;
    const save = ++savesRef.current;
    const sent = updateRef.current?.(pending.layer.id, {
      ...pending.props,
      ...(Object.keys(pending.meta).length ? { meta: { ...(current.meta ?? {}), ...pending.meta } } : {}),
    });
    const settle = () => { if (save === savesRef.current && !pendingRef.current) setUnsaved(null); };
    void Promise.resolve(sent).then(settle, settle);
  }, []);

  const queue = (props: PropsPatch, meta: MetaPatch, now = false) => {
    if (!savedLayer || !onUpdateLayerProps) return;
    const before = pendingRef.current;
    pendingRef.current = { layer: savedLayer, props: { ...before?.props, ...props }, meta: { ...before?.meta, ...meta } };
    setUnsaved((prev) => (prev?.id === savedLayer.id
      ? { id: prev.id, props: { ...prev.props, ...props }, meta: { ...prev.meta, ...meta } }
      : { id: savedLayer.id, props, meta }));
    if (now) flush();
    else timerRef.current ??= setTimeout(flush, SAVE_EVERY_MS);
  };

  // Another layer picked, or the panel closed, in the middle of an edit: save it to the layer it was made on
  useEffect(() => () => {
    const preview = previewingRef.current;
    previewingRef.current = null;
    if (preview) {
      pendingRef.current = {
        layer: preview.layer, props: { ...pendingRef.current?.props },
        meta: { ...pendingRef.current?.meta, effects: savedLayerEffects(preview.effects) },
      };
      previewRef.current?.(preview.layer.id, null);
    }
    flush();
    const angle = turningRef.current;
    turningRef.current = null;
    if (angle !== null) turnLightRef.current?.(angle, true);
  }, [savedLayer?.id, flush]);

  const [draft, setDraft] = useState<FullLayerEffects>(() => fullLayerEffects(layer?.meta?.effects));
  const draftRef = useRef(draft);

  const unsupported = !layer || layer.layerType === 'mask' || layer.layerType === 'adjustment';
  const isGroup = layer?.layerType === 'group';
  const canEdit = Boolean(!disabled && !unsupported && layer && onUpdateLayerProps);

  useEffect(() => {
    if (previewingRef.current || turningRef.current !== null) return; // a save arriving mid-drag must not pull the slider back
    const next = fullLayerEffects(layer?.meta?.effects);
    draftRef.current = next;
    setDraft(next);
  }, [layer?.id, layer?.meta?.effects]);

  const fxActive = !unsupported && hasActiveLayerEffects(layer?.meta?.effects);
  const toneActive = !unsupported && Boolean(layer?.screentoneEnabled);
  const filterMasks = normalizeLayerFilterMasks(layer?.meta?.filterMasks);
  const activeMaskCount = filterMasks.filter((m) => m.enabled).length;

  const commitEffects = (next: LayerEffectsMeta) => {
    if (!layer || !onUpdateLayerProps) return;
    previewingRef.current = null;
    onPreviewLayerEffects?.(layer.id, null);
    queue({}, { effects: savedLayerEffects(next) }, true);
  };

  const applyDraft = (next: FullLayerEffects, commitNow = false) => {
    draftRef.current = next;
    setDraft(next);
    if (!layer) return;
    if (commitNow) commitEffects(next);
    else {
      previewingRef.current = { layer, effects: next };
      onPreviewLayerEffects?.(layer.id, normalizeLayerEffectsMeta(next));
    }
  };

  const turnLight = (angle: number, commit: boolean) => {
    const next = withLightAngle(draftRef.current, angle);
    if (next) {
      draftRef.current = next;
      setDraft(next);
    }
    turningRef.current = commit ? null : angle;
    onTurnLight?.(angle, commit);
  };

  const saveFilterMasks = (nextMasks: LayerFilterMask[]) => {
    queue({}, { filterMasks: nextMasks });
  };

  const addFilterMask = (kind: FilterMaskKind) => {
    const next: LayerFilterMask = {
      id: `fmask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      enabled: true,
      opacity: 1,
      inverted: false,
      params: defaultFilterMaskParams(kind),
    };
    saveFilterMasks([...filterMasks, next]);
  };

  const patchFilterMask = (maskId: string, patch: Partial<LayerFilterMask>) => {
    saveFilterMasks(filterMasks.map((m) => (m.id === maskId ? { ...m, ...patch } : m)));
  };

  const removeFilterMask = (maskId: string) => {
    saveFilterMasks(filterMasks.filter((m) => m.id !== maskId));
  };

  const fxLabels = t.layers.effects;
  const propLabels = t.layers.properties;

  const filterKindLabel = (kind: FilterMaskKind): string =>
    (t.filters.items as Record<string, string>)[kind] ?? kind;

  return (
    <div
      data-testid="layer-properties-panel"
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Compact Header with quick indicators for Stroke/Fx, Screentone, Filter Mask */}
      <div className="space-y-1 px-2 py-1.5">
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={unsupported}
            data-testid="layer-effects-trigger"
            aria-pressed={fxActive}
            onClick={() => setActiveTab('border')}
            title={fxLabels.tooltip}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              fxActive
                ? 'bg-indigo-600/80 text-white'
                : activeTab === 'border'
                  ? 'bg-neutral-700 text-white'
                  : 'bg-neutral-800/80 text-neutral-400 hover:text-neutral-200'
            } disabled:opacity-40`}
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{propLabels.tabBorder}</span>
          </button>
          <button
            type="button"
            disabled={unsupported}
            data-testid="layer-properties-screentone-tab"
            aria-pressed={toneActive}
            onClick={() => setActiveTab('screentone')}
            title={t.layers.screentoneTooltip}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              toneActive
                ? 'bg-indigo-600/80 text-white'
                : activeTab === 'screentone'
                  ? 'bg-neutral-700 text-white'
                  : 'bg-neutral-800/80 text-neutral-400 hover:text-neutral-200'
            } disabled:opacity-40`}
          >
            <Grip className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{propLabels.tabScreentone}</span>
          </button>
          <button
            type="button"
            disabled={unsupported}
            data-testid="layer-properties-filtermask-tab"
            aria-pressed={activeMaskCount > 0}
            onClick={() => setActiveTab('filterMask')}
            title={t.toolsM6.filterMaskTitle}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              activeMaskCount > 0
                ? 'bg-indigo-600/80 text-white'
                : activeTab === 'filterMask'
                  ? 'bg-neutral-700 text-white'
                  : 'bg-neutral-800/80 text-neutral-400 hover:text-neutral-200'
            } disabled:opacity-40`}
          >
            <Sliders className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{propLabels.tabFilterMask}{activeMaskCount > 0 ? ` (${activeMaskCount})` : ''}</span>
          </button>
        </div>
      </div>

      {/* Expandable Body */}
      {!unsupported && layer && (
        <div onPointerUp={flush} onKeyUp={flush} className="min-h-0 flex-1 space-y-2 overflow-y-auto border-t border-neutral-800 px-2 py-2 text-[11px]">
          {activeTab === 'border' && (
            <LayerStylesSection draft={draft} canEdit={canEdit} isGroup={Boolean(isGroup)} t={t} light={light} targetCount={styleTargetCount}
              onChange={applyDraft}
              onCommit={() => { if (previewingRef.current) commitEffects(draftRef.current); }}
              onLight={turnLight}
              onLookAtFoil={() => foilLook.set(true)}
              onReset={() => applyDraft(fullLayerEffects(null), true)}
              onApplyStyle={(effects) => { flush(); onApplyLayerStyle?.(effects); }} />
          )}

          {activeTab === 'screentone' && (
            <div data-testid="layer-properties-screentone-section" className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 font-medium text-neutral-200">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    data-testid="layer-properties-screentone-enable"
                    checked={toneActive}
                    onChange={(e) => queue({ screentoneEnabled: e.target.checked }, {}, true)}
                    className="accent-indigo-500"
                  />
                  <span>{t.layers.screentone}</span>
                </label>
                {isGroup && (
                  <span className="text-[10px] text-indigo-300/90">{propLabels.folderScopeHint}</span>
                )}
              </div>
              {toneActive && (
                <div className="space-y-1.5 pt-1">
                  <MiniSlider
                    label={t.layers.screentoneDensity}
                    value={layer.screentoneLpi ?? 40}
                    min={15}
                    max={100}
                    step={1}
                    testId="layer-properties-screentone-lpi"
                    onChange={(screentoneLpi) => queue({ screentoneLpi }, {})}
                  />
                  <MiniSlider
                    label={t.layers.screentoneAngle}
                    value={layer.screentoneAngle ?? 45}
                    min={0}
                    max={90}
                    step={1}
                    suffix="°"
                    onChange={(screentoneAngle) => queue({ screentoneAngle }, {})}
                  />
                  <MiniSlider
                    label={t.layers.screentoneDotScale}
                    value={layer.screentoneDotScale ?? 1}
                    min={0.5}
                    max={1.5}
                    step={0.1}
                    suffix="x"
                    onChange={(screentoneDotScale) => queue({ screentoneDotScale }, {})}
                  />
                  {!isGroup && onBakeScreentone && (
                    <button
                      type="button"
                      disabled={!canEdit}
                      className="w-full rounded bg-neutral-800 py-1 text-[10px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-40"
                      onClick={async () => {
                        if (await atelierConfirm(t.layers.bakeScreentoneConfirm.replace('{name}', layer.name), { tone: 'danger', targetWindow: panelWin ?? undefined })) {
                          onBakeScreentone(layer.id, {
                            density: layer.screentoneLpi ?? 40,
                            angleRad: ((layer.screentoneAngle ?? 45) * Math.PI) / 180,
                            dotScale: layer.screentoneDotScale ?? 1,
                          });
                        }
                      }}
                    >
                      {t.layers.bakeScreentone}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'filterMask' && (
            <div data-testid="layer-properties-filtermask-section" className="space-y-2">
              <div className="flex items-center gap-1">
                <select
                  disabled={!canEdit}
                  data-testid="layer-properties-filtermask-kind"
                  value={newFilterKind}
                  onChange={(e) => setNewFilterKind(e.target.value as FilterMaskKind)}
                  className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] text-neutral-200"
                >
                  {FILTER_MASK_KINDS.map((k) => (
                    <option key={k} value={k}>{filterKindLabel(k)}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="layer-properties-filtermask-add"
                  onClick={() => addFilterMask(newFilterKind)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  {propLabels.addFilter}
                </button>
              </div>

              {filterMasks.length === 0 ? (
                <div className="rounded bg-neutral-900/50 px-2 py-2 text-center text-[10px] text-neutral-500">
                  {propLabels.noFilterMasks}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filterMasks.map((mask) => (
                    <div
                      key={mask.id}
                      data-testid={`layer-prop-fmask-${mask.kind}`}
                      className="space-y-1 rounded border border-neutral-800 bg-neutral-900/70 p-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => patchFilterMask(mask.id, { enabled: !mask.enabled })}
                          className={`inline-flex items-center gap-1 text-[10px] font-medium ${mask.enabled ? 'text-neutral-100' : 'text-neutral-500 line-through'}`}
                        >
                          {mask.enabled ? <Eye className="h-3 w-3 text-indigo-400" /> : <EyeOff className="h-3 w-3" />}
                          <span>{filterKindLabel(mask.kind)}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => removeFilterMask(mask.id)}
                          className="rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      {mask.enabled && (
                        <>
                          <MiniSlider
                            label={fxLabels.opacity}
                            value={Math.round(mask.opacity * 100)}
                            min={0}
                            max={100}
                            suffix="%"
                            onChange={(pct) => patchFilterMask(mask.id, { opacity: pct / 100 })}
                          />
                          {mask.kind === 'heightToNormal' && (['fromAlpha','reverseHeight','invertY'] as const).map(key => (
                            <label key={key} className="flex items-center justify-between gap-1 text-[11px]">
                              {filterMaskParamLabel(t, key)}
                              <input type="checkbox" checked={mask.params[key] === true}
                                onChange={e => patchFilterMask(mask.id, { params: { ...mask.params, [key]: e.target.checked } })} />
                            </label>
                          ))}
                          {FILTER_MASK_PARAMS[mask.kind].map(({ key, min, max, step }) => (
                            <MiniSlider
                              key={key}
                              label={filterMaskParamLabel(t, key)}
                              value={filterMaskParam(mask, key)}
                              min={min}
                              max={max}
                              step={step}
                              testId={`layer-prop-fmask-${mask.kind}-${key}`}
                              onChange={(value) => patchFilterMask(mask.id, { params: { ...mask.params, [key]: value } })}
                            />
                          ))}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {onOpenFilterMaskModal && (
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="layer-properties-filtermask-edit-mask"
                  onClick={() => onOpenFilterMaskModal(layer.id)}
                  className="w-full rounded border border-neutral-700 bg-neutral-800/80 py-1 text-[10px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-40"
                >
                  {propLabels.editFilterMaskBtn}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
