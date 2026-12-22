import { SlidersHorizontal } from 'lucide-react';
import { resolveEffectiveLayerColor, type LayerColorMeta, type LayerEffectsMeta, type LayerModel } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { LayerTintControls } from './LayerColorControls';
import { LayerPropertiesPanel } from './LayerPropertiesPanel';
import { documentLightAngle } from '../engine/layerStyles';
import { usePanelWindow } from './workspace/panelPopout';
import { dispatchOpenFilterMask } from './workspace/useM4ToolsBridge';

/** 圖層屬性: how the current layer is shown (display colour, border and effects, tone, live filters) */
export function LayerPropertiesDock({
  layers, activeLayerId, isOffline, readOnly, userId, localLayerColors, onChangeLocalLayerColor,
  onUpdateLayerProps, onPreviewLayerEffects, onBakeScreentone, onEditAdjustmentLayer, selectedLayerIds, onTurnLight, onApplyLayerStyle,
}: {
  layers: readonly LayerModel[];
  activeLayerId: string | null;
  isOffline: boolean;
  readOnly: boolean;
  userId?: string;
  localLayerColors: Record<string, LayerColorMeta | null>;
  onChangeLocalLayerColor: (id: string, config: LayerColorMeta | null | undefined) => void;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => unknown;
  onPreviewLayerEffects?: (layerId: string, effects: LayerEffectsMeta | null) => void;
  onBakeScreentone?: (layerId: string, opts: { density: number; angleRad: number; dotScale: number }) => void;
  onEditAdjustmentLayer?: (layerId: string) => void;
  selectedLayerIds: ReadonlySet<string>;
  onTurnLight?: (angle: number, commit: boolean) => void;
  onApplyLayerStyle?: (layerIds: string[], effects: LayerEffectsMeta | null) => void;
}) {
  const { t } = useI18n();
  const busy = useIsCanvasBusyLocked();
  const panelWin = usePanelWindow();
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const picked = activeLayerId ? byId.get(activeLayerId) : undefined;
  // A layer's mask has no settings of its own here: they belong to the layer it masks
  const layer = (picked?.layerType === 'mask' ? byId.get(picked.parentId ?? '') : picked) ?? null;
  const canEdit = Boolean(!busy && !readOnly && layer && onUpdateLayerProps && (isOffline || (userId && layer.ownerId === userId)));

  // A style goes to every picked layer when the one shown here is among them
  const styleTargets = layer && selectedLayerIds.size > 1 && selectedLayerIds.has(layer.id) ? [...selectedLayerIds] : layer ? [layer.id] : [];

  if (!layer) return <p className="px-3 py-4 text-center text-[11px] text-neutral-500">{t.layers.properties.pickLayer}</p>;
  return (
    <div data-testid="layer-properties-dock" className="flex h-full min-w-0 select-none flex-col bg-atelier-panel text-xs">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-atelier-border px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-neutral-200" title={layer.name}>{layer.name}</span>
        {layer.layerType === 'group' && (
          <span data-testid="layer-properties-folder-badge" className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
            {t.layers.properties.folderBadge}
          </span>
        )}
        <LayerTintControls
          key={layer.id}
          labels={t.layers.colors}
          layer={layer}
          isOffline={isOffline}
          canSync={canEdit}
          localConfig={localLayerColors[layer.id]}
          effective={resolveEffectiveLayerColor(layer.id, byId, isOffline ? undefined : localLayerColors)}
          onChangeLocal={onChangeLocalLayerColor}
          onChangeShared={(id, props) => { void onUpdateLayerProps?.(id, props); }}
        />
      </div>
      {layer.layerType === 'adjustment' ? (
        <div className="p-2">
          <button type="button" disabled={!canEdit || !onEditAdjustmentLayer} onClick={() => onEditAdjustmentLayer?.(layer.id)}
            className="flex w-full items-center justify-center gap-1.5 rounded bg-neutral-800 py-1.5 text-[11px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-40">
            <SlidersHorizontal aria-hidden className="h-3.5 w-3.5" />{t.layers.adjustment.edit}
          </button>
        </div>
      ) : (
        <LayerPropertiesPanel
          layer={layer}
          disabled={!canEdit}
          t={t}
          panelWin={panelWin}
          onUpdateLayerProps={onUpdateLayerProps}
          onPreviewLayerEffects={onPreviewLayerEffects}
          onBakeScreentone={onBakeScreentone}
          onOpenFilterMaskModal={dispatchOpenFilterMask}
          light={documentLightAngle(layers)}
          onTurnLight={onTurnLight}
          styleTargetCount={styleTargets.length}
          onApplyLayerStyle={(effects) => onApplyLayerStyle?.(styleTargets, effects)}
        />
      )}
    </div>
  );
}
