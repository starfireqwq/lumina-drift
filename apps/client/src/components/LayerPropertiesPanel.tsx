import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Folder, Grip, Plus, RotateCcw, Sliders, Sparkles, Trash2 } from 'lucide-react';
import {
  createDefaultLayerEffects,
  DEFAULT_LAYER_BORDER_EFFECT,
  DEFAULT_LAYER_COLOR_OVERLAY_EFFECT,
  DEFAULT_LAYER_DROP_SHADOW_EFFECT,
  DEFAULT_LAYER_OUTER_GLOW_EFFECT,
  defaultFilterMaskParams,
  hasActiveLayerEffects,
  normalizeHexColor,
  normalizeLayerEffectsMeta,
  normalizeLayerFilterMasks,
  type FilterMaskKind,
  type LayerBorderEffect,
  type LayerColorOverlayEffect,
  type LayerDropShadowEffect,
  type LayerEffectOverlayBlendMode,
  type LayerEffectsMeta,
  type LayerFilterMask,
  type LayerModel,
  type LayerOuterGlowEffect,
} from '@atelier/shared';
import type { Translations } from '../locales';
import { atelierConfirm } from './atelierDialogStore';

type PropertyTab = 'border' | 'screentone' | 'filterMask';

interface LayerPropertiesPanelProps {
  layer: LayerModel | null;
  disabled?: boolean;
  t: Translations;
  panelWin?: typeof window | null;
  openSignal?: number;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => void;
  onPreviewLayerEffects?: (layerId: string, effects: LayerEffectsMeta | null) => void;
  onBakeScreentone?: (layerId: string, opts: { density: number; angleRad: number; dotScale: number }) => void;
  onOpenFilterMaskModal?: (layerId: string) => void;
}

const QUICK_FILTER_KINDS: readonly FilterMaskKind[] = [
  'gaussian',
  'colorAdjust',
  'levels',
  'bloom',
  'glow',
  'chromatic',
  'grayscale',
  'invert',
];

function hydrateEffects(raw: LayerEffectsMeta | null | undefined): LayerEffectsMeta {
  const norm = normalizeLayerEffectsMeta(raw);
  const def = createDefaultLayerEffects();
  if (!norm) return { ...def, enabled: false };
  return {
    enabled: norm.enabled,
    border: { ...DEFAULT_LAYER_BORDER_EFFECT, ...(norm.border ?? {}) },
    dropShadow: { ...DEFAULT_LAYER_DROP_SHADOW_EFFECT, ...(norm.dropShadow ?? {}) },
    outerGlow: { ...DEFAULT_LAYER_OUTER_GLOW_EFFECT, ...(norm.outerGlow ?? {}) },
    colorOverlay: { ...DEFAULT_LAYER_COLOR_OVERLAY_EFFECT, ...(norm.colorOverlay ?? {}) },
  };
}

function MiniSlider({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = '',
  testId,
  trackColor,
  onChange,
  onRelease,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  testId?: string;
  trackColor?: string;
  onChange: (next: number) => void;
  onRelease?: () => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
      <span className="w-14 shrink-0 truncate">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
        data-opacity-track={trackColor}
        style={trackColor ? { ['--op-color' as string]: trackColor } : undefined}
        className={trackColor ? 'atelier-opacity-range min-w-0 flex-1' : 'h-1.5 min-w-0 flex-1 accent-indigo-500'}
      />
      <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums text-neutral-400">
        {Math.round(value * 10) / 10}{suffix}
      </span>
    </label>
  );
}

export const LayerPropertiesPanel: React.FC<LayerPropertiesPanelProps> = ({
  layer,
  disabled,
  t,
  panelWin,
  openSignal,
  onUpdateLayerProps,
  onPreviewLayerEffects,
  onBakeScreentone,
  onOpenFilterMaskModal,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<PropertyTab>('border');
  const [showMoreFx, setShowMoreFx] = useState(false);
  const [newFilterKind, setNewFilterKind] = useState<FilterMaskKind>('gaussian');

  const draftRef = useRef<LayerEffectsMeta>(hydrateEffects(layer?.meta?.effects));
  const [draft, setDraft] = useState<LayerEffectsMeta>(() => hydrateEffects(layer?.meta?.effects));
  const lastSignalRef = useRef<number | undefined>(openSignal);

  const unsupported = !layer || layer.layerType === 'mask' || layer.layerType === 'adjustment';
  const isGroup = layer?.layerType === 'group';
  const canEdit = Boolean(!disabled && !unsupported && layer && onUpdateLayerProps);

  useEffect(() => {
    const next = hydrateEffects(layer?.meta?.effects);
    draftRef.current = next;
    setDraft(next);
  }, [layer?.id, layer?.meta?.effects]);

  useEffect(() => {
    if (openSignal !== undefined && openSignal !== lastSignalRef.current) {
      lastSignalRef.current = openSignal;
      if (!unsupported && !disabled) {
        setExpanded(true);
        setActiveTab('border');
      }
    }
  }, [openSignal, unsupported, disabled]);

  const fxActive = !unsupported && hasActiveLayerEffects(layer?.meta?.effects);
  const toneActive = !unsupported && Boolean(layer?.screentoneEnabled);
  const filterMasks = normalizeLayerFilterMasks(layer?.meta?.filterMasks);
  const activeMaskCount = filterMasks.filter((m) => m.enabled).length;

  const commitEffects = (next: LayerEffectsMeta) => {
    if (!layer || !onUpdateLayerProps) return;
    const normalized = normalizeLayerEffectsMeta(next);
    onPreviewLayerEffects?.(layer.id, null);
    onUpdateLayerProps(layer.id, { meta: { ...(layer.meta ?? {}), effects: normalized } });
  };

  const applyDraft = (next: LayerEffectsMeta, commitNow = false) => {
    draftRef.current = next;
    setDraft(next);
    if (!layer) return;
    if (commitNow) commitEffects(next);
    else onPreviewLayerEffects?.(layer.id, normalizeLayerEffectsMeta(next));
  };

  const updateBorder = (patch: Partial<LayerBorderEffect>, commitNow = false) => {
    const cur = draftRef.current;
    const border: LayerBorderEffect = { ...DEFAULT_LAYER_BORDER_EFFECT, ...(cur.border ?? {}), ...patch };
    applyDraft({ ...cur, enabled: border.enabled ? true : cur.enabled, border }, commitNow);
  };

  const updateShadow = (patch: Partial<LayerDropShadowEffect>, commitNow = false) => {
    const cur = draftRef.current;
    const dropShadow: LayerDropShadowEffect = { ...DEFAULT_LAYER_DROP_SHADOW_EFFECT, ...(cur.dropShadow ?? {}), ...patch };
    applyDraft({ ...cur, enabled: dropShadow.enabled ? true : cur.enabled, dropShadow }, commitNow);
  };

  const updateGlow = (patch: Partial<LayerOuterGlowEffect>, commitNow = false) => {
    const cur = draftRef.current;
    const outerGlow: LayerOuterGlowEffect = { ...DEFAULT_LAYER_OUTER_GLOW_EFFECT, ...(cur.outerGlow ?? {}), ...patch };
    applyDraft({ ...cur, enabled: outerGlow.enabled ? true : cur.enabled, outerGlow }, commitNow);
  };

  const updateOverlay = (patch: Partial<LayerColorOverlayEffect>, commitNow = false) => {
    const cur = draftRef.current;
    const colorOverlay: LayerColorOverlayEffect = { ...DEFAULT_LAYER_COLOR_OVERLAY_EFFECT, ...(cur.colorOverlay ?? {}), ...patch };
    applyDraft({ ...cur, enabled: colorOverlay.enabled ? true : cur.enabled, colorOverlay }, commitNow);
  };

  const saveFilterMasks = (nextMasks: LayerFilterMask[]) => {
    if (!layer || !onUpdateLayerProps) return;
    onUpdateLayerProps(layer.id, {
      meta: { ...(layer.meta ?? {}), filterMasks: nextMasks },
    });
  };

  const addFilterMask = (kind: FilterMaskKind) => {
    const next: LayerFilterMask = {
      id: `fmask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      enabled: true,
      opacity: 1,
      inverted: false,
      params: defaultFilterMaskParams(kind),
      maskDataUrl: null,
    };
    saveFilterMasks([...filterMasks, next]);
  };

  const patchFilterMask = (maskId: string, patch: Partial<LayerFilterMask>) => {
    saveFilterMasks(filterMasks.map((m) => (m.id === maskId ? { ...m, ...patch } : m)));
  };

  const removeFilterMask = (maskId: string) => {
    saveFilterMasks(filterMasks.filter((m) => m.id !== maskId));
  };

  const border = draft.border ?? DEFAULT_LAYER_BORDER_EFFECT;
  const shadow = draft.dropShadow ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT;
  const glow = draft.outerGlow ?? DEFAULT_LAYER_OUTER_GLOW_EFFECT;
  const overlay = draft.colorOverlay ?? DEFAULT_LAYER_COLOR_OVERLAY_EFFECT;
  const fxLabels = t.layers.effects;
  const propLabels = t.layers.properties;

  const filterKindLabel = (kind: FilterMaskKind): string =>
    (t.filters.items as Record<string, string>)[kind] ?? kind;

  const openTab = (tab: PropertyTab) => {
    if (expanded && activeTab === tab) {
      setExpanded(false);
    } else {
      setActiveTab(tab);
      setExpanded(true);
    }
  };

  return (
    <div
      data-testid="layer-properties-panel"
      className="rounded-md border border-neutral-700/80 bg-neutral-950/60"
    >
      {/* Compact Header with quick indicators for Stroke/Fx, Screentone, Filter Mask */}
      <div className="space-y-1 px-2 py-1.5">
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            data-testid="layer-properties-toggle"
            disabled={unsupported}
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-neutral-200 hover:text-white disabled:opacity-40"
          >
            {expanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
            <span className="whitespace-nowrap">{propLabels.title}</span>
          </button>
          {isGroup && (
            <span
              data-testid="layer-properties-folder-badge"
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[9px] text-indigo-300"
            >
              <Folder className="h-2.5 w-2.5" />
              {propLabels.folderBadge}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={unsupported}
            data-testid="layer-effects-trigger"
            aria-pressed={fxActive}
            onClick={() => openTab('border')}
            title={fxLabels.tooltip}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              fxActive
                ? 'bg-indigo-600/80 text-white'
                : expanded && activeTab === 'border'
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
            onClick={() => openTab('screentone')}
            title={t.layers.screentoneTooltip}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              toneActive
                ? 'bg-indigo-600/80 text-white'
                : expanded && activeTab === 'screentone'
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
            onClick={() => openTab('filterMask')}
            title={t.toolsM6.filterMaskTitle}
            className={`inline-flex items-center justify-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition ${
              activeMaskCount > 0
                ? 'bg-indigo-600/80 text-white'
                : expanded && activeTab === 'filterMask'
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
      {expanded && !unsupported && layer && (
        <div className="space-y-2 border-t border-neutral-800 px-2 py-2 text-[11px]">
          {activeTab === 'border' && (
            <div data-testid="layer-properties-border-section" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 font-medium text-neutral-200">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    data-testid="layer-effect-border-enable"
                    checked={Boolean(draft.enabled && border.enabled)}
                    onChange={(e) => updateBorder({ enabled: e.target.checked }, true)}
                    className="accent-indigo-500"
                  />
                  <span>{fxLabels.border}</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    disabled={!canEdit}
                    aria-label={fxLabels.color}
                    value={normalizeHexColor(border.color) ?? '#ffffff'}
                    onChange={(e) => updateBorder({ color: e.target.value, enabled: true }, false)}
                    onBlur={() => commitEffects(draftRef.current)}
                    className="h-5 w-7 cursor-pointer rounded border border-neutral-600 bg-transparent"
                  />
                  <button
                    type="button"
                    disabled={!canEdit}
                    title={fxLabels.reset}
                    onClick={() => applyDraft({ ...createDefaultLayerEffects(), enabled: false }, true)}
                    className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {draft.enabled && border.enabled && (
                <div className="space-y-1.5 pl-1">
                  <MiniSlider
                    label={fxLabels.width}
                    value={border.width}
                    min={1}
                    max={40}
                    step={1}
                    suffix="px"
                    testId="layer-effect-border-width"
                    onChange={(width) => updateBorder({ width })}
                    onRelease={() => commitEffects(draftRef.current)}
                  />
                  <MiniSlider
                    label={fxLabels.opacity}
                    value={Math.round(border.opacity * 100)} trackColor={border.color}
                    min={0}
                    max={100}
                    step={1}
                    suffix="%"
                    onChange={(pct) => updateBorder({ opacity: pct / 100 })}
                    onRelease={() => commitEffects(draftRef.current)}
                  />
                  <div className="flex items-center gap-1 text-[10px]">
                    {(['edge', 'watercolor'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => updateBorder({ mode: m }, true)}
                        className={`flex-1 rounded py-0.5 transition ${
                          border.mode === m ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200'
                        }`}
                      >
                        {m === 'edge' ? fxLabels.borderEdge : fxLabels.borderWatercolor}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Collapsible Extra Layer Fx (Drop Shadow / Outer Glow / Color Overlay) */}
              <div className="border-t border-neutral-800/80 pt-1.5">
                <button
                  type="button"
                  onClick={() => setShowMoreFx((v) => !v)}
                  className="flex w-full items-center justify-between text-[10px] text-neutral-400 hover:text-neutral-200"
                >
                  <span>{propLabels.moreEffects}</span>
                  {showMoreFx ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                </button>
                {showMoreFx && (
                  <div className="mt-1.5 space-y-2">
                    {/* Drop Shadow */}
                    <div className="space-y-1 rounded bg-neutral-900/70 p-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-[10px] text-neutral-200">
                          <input type="checkbox" disabled={!canEdit} checked={Boolean(draft.enabled && shadow.enabled)}
                            onChange={(e) => updateShadow({ enabled: e.target.checked }, true)} className="accent-indigo-500" />
                          <span>{fxLabels.dropShadow}</span>
                        </label>
                        <input type="color" disabled={!canEdit} value={normalizeHexColor(shadow.color) ?? '#000000'}
                          onChange={(e) => updateShadow({ color: e.target.value, enabled: true }, false)}
                          onBlur={() => commitEffects(draftRef.current)} className="h-4 w-6 rounded border border-neutral-600 bg-transparent" />
                      </div>
                      {draft.enabled && shadow.enabled && (
                        <>
                          <MiniSlider label={fxLabels.offsetX} value={shadow.offsetX} min={-48} max={48} suffix="px"
                            onChange={(offsetX) => updateShadow({ offsetX })} onRelease={() => commitEffects(draftRef.current)} />
                          <MiniSlider label={fxLabels.offsetY} value={shadow.offsetY} min={-48} max={48} suffix="px"
                            onChange={(offsetY) => updateShadow({ offsetY })} onRelease={() => commitEffects(draftRef.current)} />
                          <MiniSlider label={fxLabels.blur} value={shadow.blur} min={0} max={32} suffix="px"
                            onChange={(blur) => updateShadow({ blur })} onRelease={() => commitEffects(draftRef.current)} />
                          <MiniSlider label={fxLabels.opacity} value={Math.round(shadow.opacity * 100)} trackColor={shadow.color} min={0} max={100} suffix="%"
                            onChange={(pct) => updateShadow({ opacity: pct / 100 })} onRelease={() => commitEffects(draftRef.current)} />
                        </>
                      )}
                    </div>
                    {/* Outer Glow */}
                    <div className="space-y-1 rounded bg-neutral-900/70 p-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-[10px] text-neutral-200">
                          <input type="checkbox" disabled={!canEdit} checked={Boolean(draft.enabled && glow.enabled)}
                            onChange={(e) => updateGlow({ enabled: e.target.checked }, true)} className="accent-indigo-500" />
                          <span>{fxLabels.outerGlow}</span>
                        </label>
                        <input type="color" disabled={!canEdit} value={normalizeHexColor(glow.color) ?? '#7dd3fc'}
                          onChange={(e) => updateGlow({ color: e.target.value, enabled: true }, false)}
                          onBlur={() => commitEffects(draftRef.current)} className="h-4 w-6 rounded border border-neutral-600 bg-transparent" />
                      </div>
                      {draft.enabled && glow.enabled && (
                        <>
                          <MiniSlider label={fxLabels.radius} value={glow.radius} min={1} max={32} suffix="px"
                            onChange={(radius) => updateGlow({ radius })} onRelease={() => commitEffects(draftRef.current)} />
                          <MiniSlider label={fxLabels.opacity} value={Math.round(glow.opacity * 100)} trackColor={glow.color} min={0} max={100} suffix="%"
                            onChange={(pct) => updateGlow({ opacity: pct / 100 })} onRelease={() => commitEffects(draftRef.current)} />
                        </>
                      )}
                    </div>
                    {/* Color Overlay */}
                    <div className="space-y-1 rounded bg-neutral-900/70 p-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-[10px] text-neutral-200">
                          <input type="checkbox" disabled={!canEdit} checked={Boolean(draft.enabled && overlay.enabled)}
                            onChange={(e) => updateOverlay({ enabled: e.target.checked }, true)} className="accent-indigo-500" />
                          <span>{fxLabels.colorOverlay}</span>
                        </label>
                        <input type="color" disabled={!canEdit} value={normalizeHexColor(overlay.color) ?? '#6366f1'}
                          onChange={(e) => updateOverlay({ color: e.target.value, enabled: true }, false)}
                          onBlur={() => commitEffects(draftRef.current)} className="h-4 w-6 rounded border border-neutral-600 bg-transparent" />
                      </div>
                      {draft.enabled && overlay.enabled && (
                        <>
                          <MiniSlider label={fxLabels.opacity} value={Math.round(overlay.opacity * 100)} trackColor={overlay.color} min={0} max={100} suffix="%"
                            onChange={(pct) => updateOverlay({ opacity: pct / 100 })} onRelease={() => commitEffects(draftRef.current)} />
                          <select
                            disabled={!canEdit}
                            value={overlay.blendMode}
                            onChange={(e) => updateOverlay({ blendMode: e.target.value as LayerEffectOverlayBlendMode }, true)}
                            className="w-full rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[10px] text-neutral-200"
                          >
                            <option value="normal">{fxLabels.blendNormal}</option>
                            <option value="multiply">{fxLabels.blendMultiply}</option>
                            <option value="screen">{fxLabels.blendScreen}</option>
                            <option value="overlay">{fxLabels.blendOverlay}</option>
                          </select>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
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
                    onChange={(e) => onUpdateLayerProps?.(layer.id, { screentoneEnabled: e.target.checked })}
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
                    onChange={(screentoneLpi) => onUpdateLayerProps?.(layer.id, { screentoneLpi })}
                  />
                  <MiniSlider
                    label={t.layers.screentoneAngle}
                    value={layer.screentoneAngle ?? 45}
                    min={0}
                    max={90}
                    step={1}
                    suffix="°"
                    onChange={(screentoneAngle) => onUpdateLayerProps?.(layer.id, { screentoneAngle })}
                  />
                  <MiniSlider
                    label={t.layers.screentoneDotScale}
                    value={layer.screentoneDotScale ?? 1}
                    min={0.5}
                    max={1.5}
                    step={0.1}
                    suffix="x"
                    onChange={(screentoneDotScale) => onUpdateLayerProps?.(layer.id, { screentoneDotScale })}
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
                  {QUICK_FILTER_KINDS.map((k) => (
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
                <div className="max-h-40 space-y-1.5 overflow-y-auto pr-0.5">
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
                          {mask.kind === 'gaussian' && (
                            <MiniSlider
                              label={t.filters.params.radius}
                              value={Number(mask.params.radius ?? 6)}
                              min={1}
                              max={24}
                              suffix="px"
                              onChange={(radius) => patchFilterMask(mask.id, { params: { ...mask.params, radius } })}
                            />
                          )}
                          {mask.kind === 'colorAdjust' && (
                            <>
                              <MiniSlider
                                label={propLabels.hue}
                                value={Number(mask.params.hue ?? 0)}
                                min={-180}
                                max={180}
                                suffix="°"
                                onChange={(hue) => patchFilterMask(mask.id, { params: { ...mask.params, hue } })}
                              />
                              <MiniSlider
                                label={propLabels.saturation}
                                value={Number(mask.params.saturation ?? 0)}
                                min={-100}
                                max={100}
                                suffix="%"
                                onChange={(saturation) => patchFilterMask(mask.id, { params: { ...mask.params, saturation } })}
                              />
                            </>
                          )}
                          {(mask.kind === 'bloom' || mask.kind === 'glow') && (
                            <MiniSlider
                              label={propLabels.intensity}
                              value={Number(mask.params.intensity ?? 70)}
                              min={0}
                              max={200}
                              suffix="%"
                              onChange={(intensity) => patchFilterMask(mask.id, { params: { ...mask.params, intensity } })}
                            />
                          )}
                          {mask.kind === 'chromatic' && (
                            <MiniSlider
                              label={fxLabels.offsetX}
                              value={Number(mask.params.shiftX ?? 5)}
                              min={-20}
                              max={20}
                              suffix="px"
                              onChange={(shiftX) => patchFilterMask(mask.id, { params: { ...mask.params, shiftX } })}
                            />
                          )}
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
