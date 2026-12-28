import React, { useState } from 'react';
import {
  type DeformAnimMeta,
  type DeformAnimMode,
  type KeyframeEasing,
  type LayerModel,
  evaluateDeformKeyframeAt,
  normalizeDeformGridSize,
  removeDeformKeyframe,
  updateDeformKeyframeEasing,
  upsertDeformKeyframe,
} from '@atelier/shared';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Film,
  Grid,
  Pin,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';

export interface DeformAnimationWindowProps {
  open: boolean;
  onClose: () => void;
  activeLayer: LayerModel | null;
  canEdit: boolean;
  currentFrame: number;
  timelineEndFrame: number;
  shapeChanged?: boolean;
  addPinMode?: boolean;
  onToggleAddPinMode?: (next: boolean) => void;
  selectedPinId?: string | null;
  onDeleteSelectedPin?: () => void;
  onGoToFrame: (frame: number) => void;
  onEnableOrRebuild: (mode: DeformAnimMode, opts: { gridCols?: number; gridRows?: number; preservePins?: boolean }) => Promise<void>;
  onUpdateDeformMeta: (next: DeformAnimMeta | null) => void;
  onBakeToCels: (startFrame: number, endFrame: number) => Promise<void>;
  bakeProgress?: { current: number; total: number } | null;
}

const UNSUPPORTED_TYPES = new Set(['group', 'adjustment', 'mask', 'scene3d']);

export const DeformAnimationWindow: React.FC<DeformAnimationWindowProps> = ({
  open,
  onClose,
  activeLayer,
  canEdit,
  currentFrame,
  timelineEndFrame,
  shapeChanged = false,
  addPinMode = false,
  onToggleAddPinMode,
  selectedPinId,
  onDeleteSelectedPin,
  onGoToFrame,
  onEnableOrRebuild,
  onUpdateDeformMeta,
  onBakeToCels,
  bakeProgress = null,
}) => {
  const { t } = useI18n();
  const isPhone = usePhoneLayout();
  const td = t.deformAnim;
  const [selectedMode, setSelectedMode] = useState<DeformAnimMode>('puppet');
  const [gridSize, setGridSize] = useState(4);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const isUnsupported =
    !activeLayer ||
    UNSUPPORTED_TYPES.has(activeLayer.layerType) ||
    Boolean(activeLayer.meta?.audio) ||
    Boolean(activeLayer.meta?.subtitle) ||
    Boolean(activeLayer.meta?.camera);

  const meta = activeLayer?.meta?.deformAnim ?? null;
  const pins = meta?.pins ?? [];
  const showPinActions = !isUnsupported && meta?.enabled && meta.mode === 'puppet';
  const compactPinPlacement = isPhone && showPinActions && addPinMode;
  const hasSelectedPin = pins.some((pin) => pin.id === selectedPinId);
  const deletePinHint = !canEdit ? td.noPermission
    : pins.length <= 1 ? td.minOnePinHint
    : hasSelectedPin ? td.deletePin : td.selectPinHint;
  const keyframes = meta?.keyframes ?? [];
  const activeKf = keyframes.find((k) => k.frame === currentFrame) ?? null;
  const prevKf = [...keyframes].reverse().find((k) => k.frame < currentFrame) ?? null;
  const nextKf = keyframes.find((k) => k.frame > currentFrame) ?? null;

  const handleEnable = async (mode: DeformAnimMode, preservePins = false) => {
    if (!canEdit || isUnsupported || busy) return;
    setBusy(true);
    try {
      await onEnableOrRebuild(mode, { gridCols: gridSize, gridRows: gridSize, preservePins });
    } finally {
      setBusy(false);
    }
  };

  const handleAddOrUpdateKeyframe = () => {
    if (!meta || !canEdit) return;
    const ev = evaluateDeformKeyframeAt(meta, currentFrame);
    const cols = normalizeDeformGridSize(meta.gridCols, 4);
    const rows = normalizeDeformGridSize(meta.gridRows, 4);
    const nextKfItem =
      meta.mode === 'puppet'
        ? {
            frame: currentFrame,
            easing: activeKf?.easing ?? ('easeInOut' as KeyframeEasing),
            ...(activeKf?.bezier ? { bezier: activeKf.bezier } : {}),
            pins: Object.fromEntries(
              (meta.pins ?? []).map((p) => {
                const d = ev.pins[p.id];
                return [p.id, { dx: d?.dx ?? 0, dy: d?.dy ?? 0, rotation: d?.rotation ?? 0 }];
              })
            ),
          }
        : {
            frame: currentFrame,
            easing: activeKf?.easing ?? ('easeInOut' as KeyframeEasing),
            ...(activeKf?.bezier ? { bezier: activeKf.bezier } : {}),
            gridDeltas: ev.gridDeltas.length ? [...ev.gridDeltas] : new Array((cols + 1) * (rows + 1) * 2).fill(0),
          };
    onUpdateDeformMeta({
      ...meta,
      enabled: true,
      keyframes: upsertDeformKeyframe(meta.keyframes, nextKfItem),
    });
  };

  const handleDeleteKeyframe = () => {
    if (!meta || !canEdit || !activeKf) return;
    onUpdateDeformMeta({
      ...meta,
      keyframes: removeDeformKeyframe(meta.keyframes, currentFrame),
    });
  };

  const handleEasingChange = (easing: KeyframeEasing, bezier?: [number, number, number, number]) => {
    if (!meta || !canEdit || !activeKf) return;
    onUpdateDeformMeta({
      ...meta,
      keyframes: updateDeformKeyframeEasing(meta.keyframes, currentFrame, easing, bezier),
    });
  };

  const handleBake = async () => {
    if (!meta || !canEdit || busy) return;
    const start = keyframes.length ? keyframes[0].frame : 0;
    const end = keyframes.length ? Math.max(keyframes[keyframes.length - 1].frame, timelineEndFrame) : timelineEndFrame;
    setBusy(true);
    try {
      await onBakeToCels(start, Math.max(start, end));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToolWindow
      id="deform-anim-window"
      title={td.title}
      onClose={onClose}
      closeOnEsc={!addPinMode}
      fitViewport
      initial={{ x: -24, y: 80, w: 296, h: 0 }}
      dataAttributes={{ 'data-testid': 'deform-anim-window' }}
    >
      <div className="flex flex-col gap-2.5 p-2.5 text-xs text-neutral-200">
        {showPinActions && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1" role="status">
              <span>{td.pinCount.replace('{n}', String(pins.length))}</span>
              {addPinMode && <span className="text-amber-200">{td.addPinModeActive}</span>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="deform-add-pin-mode-btn"
                aria-pressed={addPinMode}
                disabled={!canEdit || busy || !onToggleAddPinMode}
                onClick={() => onToggleAddPinMode?.(!addPinMode)}
                className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-50 ${
                  addPinMode ? 'border-amber-400 bg-amber-500/20 text-amber-200' : 'border-neutral-700 bg-neutral-800 hover:bg-neutral-700'
                }`}
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                {td.addPinMode}
              </button>
              <button
                type="button"
                data-testid="deform-delete-pin-btn"
                disabled={!canEdit || busy || !onDeleteSelectedPin || pins.length <= 1 || !hasSelectedPin}
                title={deletePinHint}
                onClick={onDeleteSelectedPin}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                {td.deletePin}
              </button>
            </div>
          </div>
        )}
        {isUnsupported ? (
          <div
            data-testid="deform-unsupported-notice"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-200"
          >
            {td.unsupportedLayer}
          </div>
        ) : !compactPinPlacement && (
          <>
            {shapeChanged && meta?.enabled && (
              <div
                data-testid="deform-shape-changed-banner"
                className="flex flex-col gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 p-2 text-[11px] text-amber-100"
              >
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>{td.shapeChangedWarning}</span>
                </div>
                <button
                  type="button"
                  disabled={!canEdit || busy}
                  onClick={() => void handleEnable(meta.mode, true)}
                  data-testid="deform-rebuild-btn"
                  className="inline-flex items-center justify-center gap-1 rounded bg-amber-500/90 px-2 py-1 text-[11px] font-medium text-neutral-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  <RefreshCw className="h-3 w-3" />
                  {td.rebuildMesh}
                </button>
              </div>
            )}

            {/* Mode selector */}
            <div className="flex items-center gap-1 rounded-lg bg-neutral-900 p-1">
              <button
                type="button"
                data-testid="deform-mode-puppet"
                onClick={() => setSelectedMode('puppet')}
                className={`flex flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-[11px] transition ${
                  (meta?.mode ?? selectedMode) === 'puppet'
                    ? 'bg-indigo-600 text-white'
                    : 'text-neutral-300 hover:bg-neutral-800'
                }`}
              >
                <Pin className="h-3 w-3" />
                {td.modePuppet}
              </button>
              <button
                type="button"
                data-testid="deform-mode-mesh"
                onClick={() => setSelectedMode('mesh')}
                className={`flex flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-[11px] transition ${
                  (meta?.mode ?? selectedMode) === 'mesh'
                    ? 'bg-indigo-600 text-white'
                    : 'text-neutral-300 hover:bg-neutral-800'
                }`}
              >
                <Grid className="h-3 w-3" />
                {td.modeMesh}
              </button>
            </div>

            {selectedMode === 'mesh' && !meta?.enabled && (
              <label className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
                <span>{td.gridSize}</span>
                <select
                  value={gridSize}
                  onChange={(e) => setGridSize(Number(e.target.value))}
                  className="rounded border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-white"
                >
                  <option value={3}>3×3</option>
                  <option value={4}>4×4</option>
                  <option value={5}>5×5</option>
                </select>
              </label>
            )}

            {!meta?.enabled ? (
              <button
                type="button"
                data-testid="deform-enable-btn"
                disabled={!canEdit || busy}
                onClick={() => void handleEnable(selectedMode, false)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {busy ? td.building : td.enableDeform}
              </button>
            ) : (
              <>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="deform-rebuild-switch-btn"
                    disabled={!canEdit || busy}
                    onClick={() => void handleEnable(selectedMode, selectedMode === meta.mode)}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-[11px] hover:bg-neutral-700 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {td.rebuildMesh}
                  </button>
                  <button
                    type="button"
                    data-testid="deform-disable-btn"
                    disabled={!canEdit || busy}
                    onClick={() => onUpdateDeformMeta(null)}
                    className="inline-flex items-center justify-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    {td.disableDeform}
                  </button>
                </div>

                {/* Keyframe navigation & actions */}
                <div className="rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
                  <div className="mb-1.5 flex items-center justify-between text-[11px]">
                    <span className="font-medium text-neutral-200">{td.keyframesTitle}</span>
                    <span className="font-mono text-[10px] text-neutral-400">
                      F{currentFrame + 1} · {keyframes.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!prevKf}
                      onClick={() => prevKf && onGoToFrame(prevKf.frame)}
                      className="rounded border border-neutral-700 bg-neutral-800 p-1 hover:bg-neutral-700 disabled:opacity-40"
                      title={td.prevKeyframe}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="deform-add-key-btn"
                      disabled={!canEdit}
                      onClick={handleAddOrUpdateKeyframe}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-indigo-600/90 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Diamond className="h-3 w-3" />
                      {activeKf ? td.updateKeyframe : td.addKeyframe}
                    </button>
                    <button
                      type="button"
                      data-testid="deform-del-key-btn"
                      disabled={!canEdit || !activeKf}
                      onClick={handleDeleteKeyframe}
                      className="rounded border border-neutral-700 bg-neutral-800 p-1 text-rose-300 hover:bg-neutral-700 disabled:opacity-40"
                      title={td.deleteKeyframe}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!nextKf}
                      onClick={() => nextKf && onGoToFrame(nextKf.frame)}
                      className="rounded border border-neutral-700 bg-neutral-800 p-1 hover:bg-neutral-700 disabled:opacity-40"
                      title={td.nextKeyframe}
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {activeKf && (
                    <div className="mt-2 border-t border-neutral-800 pt-2">
                      <KeyframeCurveEditor
                        mode="compact"
                        narrow
                        testIdPrefix="deform-kf"
                        easing={activeKf.easing}
                        bezier={activeKf.bezier}
                        disabled={!canEdit}
                        onChange={({ easing, bezier }) => handleEasingChange(easing, bezier)}
                      />
                    </div>
                  )}
                </div>

                {/* Hint */}
                <p className="text-[10px] leading-relaxed text-neutral-400">
                  {meta.mode === 'puppet' ? td.puppetHint : td.meshHint}
                </p>

                {/* Bake to Cels */}
                <button
                  type="button"
                  data-testid="deform-bake-btn"
                  disabled={!canEdit || busy || keyframes.length === 0}
                  onClick={() => void handleBake()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50"
                >
                  <Film className="h-3.5 w-3.5" />
                  {bakeProgress
                    ? `${td.baking} (${bakeProgress.current}/${bakeProgress.total})`
                    : td.bakeToCels}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </ToolWindow>
  );
};
