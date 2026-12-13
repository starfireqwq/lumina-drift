import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, BookmarkPlus, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  addGradientStop,
  buildGradientCss,
  deleteCustomToolGradient,
  loadCustomToolGradients,
  removeGradientStop,
  resolveStopHex,
  reverseGradientStops,
  saveCustomToolGradient,
  updateGradientStop,
  type CustomGradientToolPreset,
  type GradientBlendMode,
  type GradientEdgeMode,
  type GradientShape,
  type GradientStopColorSource,
  type GradientToolConfig,
  type GradientToolStop,
} from '../../engine/gradientTool';

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #52525b 25%, transparent 25%), linear-gradient(-45deg, #52525b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #52525b 75%), linear-gradient(-45deg, transparent 75%, #52525b 75%)',
  backgroundSize: '8px 8px',
  backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0',
  backgroundColor: '#27272a',
};

export interface GradientToolEditorProps {
  config: GradientToolConfig;
  fgColor: string;
  bgColor: string;
  onChange: (next: GradientToolConfig) => void;
  /** Compact inline layout (for FloatingStudioPanel) vs expanded with custom presets (for popover). */
  showPresets?: boolean;
  /** Include shape / edge / blend / angle / opacity rows (true in FloatingStudioPanel, false in Bar popover). */
  showToolControls?: boolean;
}

export const GradientToolEditor: React.FC<GradientToolEditorProps> = ({
  config,
  fgColor,
  bgColor,
  onChange,
  showPresets = true,
  showToolControls = true,
}) => {
  const { t } = useI18n();
  const tr = t.toolOptions;
  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ stopId: string; pointerId: number } | null>(null);
  const [selectedStopId, setSelectedStopId] = useState<string>(() => config.stops[0]?.id ?? 's0');
  const [customPresets, setCustomPresets] = useState<CustomGradientToolPreset[]>(() => loadCustomToolGradients());
  const [presetName, setPresetName] = useState('');
  const [presetsExpanded, setPresetsExpanded] = useState(!showToolControls);

  const selectedStop: GradientToolStop = useMemo(
    () => config.stops.find((s) => s.id === selectedStopId) ?? config.stops[0],
    [config.stops, selectedStopId],
  );

  useEffect(() => {
    if (selectedStop && selectedStop.id !== selectedStopId) {
      setSelectedStopId(selectedStop.id);
    }
  }, [selectedStop, selectedStopId]);

  const isErase = config.blendMode === 'erase';
  const gradientCss = useMemo(
    () => buildGradientCss(config.stops, fgColor, bgColor, isErase),
    [config.stops, fgColor, bgColor, isErase],
  );

  const patchConfig = (patch: Partial<GradientToolConfig>) => {
    onChange({ ...config, ...patch });
  };

  const clientXToOffset = (clientX: number): number => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0.5;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-gradient-stop]')) return;
    const offset = clientXToOffset(e.clientX);
    const { stops, addedId } = addGradientStop(config.stops, offset, fgColor, bgColor);
    setSelectedStopId(addedId);
    patchConfig({ stops });
  };

  const handleStopPointerDown = (e: React.PointerEvent<HTMLButtonElement>, stopId: string) => {
    e.stopPropagation();
    setSelectedStopId(stopId);
    dragRef.current = { stopId, pointerId: e.pointerId };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  };

  const handleStopPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    const offset = clientXToOffset(e.clientX);
    patchConfig({ stops: updateGradientStop(config.stops, dragRef.current.stopId, { offset }) });
  };

  const handleStopPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
    }
  };

  const handleAddMidStop = () => {
    const idx = config.stops.findIndex((s) => s.id === selectedStop.id);
    const next = config.stops[idx + 1] ?? config.stops[idx - 1];
    const mid = next ? (selectedStop.offset + next.offset) / 2 : 0.5;
    const { stops, addedId } = addGradientStop(config.stops, mid, fgColor, bgColor);
    setSelectedStopId(addedId);
    patchConfig({ stops });
  };

  const handleDeleteStop = () => {
    if (config.stops.length <= 2) return;
    const nextStops = removeGradientStop(config.stops, selectedStop.id);
    setSelectedStopId(nextStops[0]?.id ?? 's0');
    patchConfig({ stops: nextStops });
  };

  const handleReverse = () => {
    patchConfig({ stops: reverseGradientStops(config.stops) });
  };

  const handleSavePreset = () => {
    const fallbackName = `${tr.gradientCustomPresets} #${customPresets.length + 1}`;
    const updated = saveCustomToolGradient(presetName.trim() || fallbackName, config);
    setCustomPresets(updated);
    setPresetName('');
  };

  const handleApplyPreset = (preset: CustomGradientToolPreset) => {
    setSelectedStopId(preset.stops[0]?.id ?? 's0');
    onChange({
      ...config,
      stops: preset.stops.map((s) => ({ ...s })),
      ...(preset.blendMode ? { blendMode: preset.blendMode } : {}),
      ...(preset.shape ? { shape: preset.shape } : {}),
      ...(preset.edgeMode ? { edgeMode: preset.edgeMode } : {}),
    });
  };

  const resolvedHex = selectedStop ? resolveStopHex(selectedStop, fgColor, bgColor) : fgColor;

  return (
    <div className="flex flex-col gap-2 text-[11px] text-neutral-200" data-testid="gradient-tool-editor">
      {/* Interactive Gradient Bar + Draggable Stop Nodes */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] text-neutral-400 truncate" title={tr.gradientAddStopHint}>
            {tr.gradientAddStopHint}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="gradient-add-stop"
              title={tr.gradientAddStopHint}
              onClick={handleAddMidStop}
              className="p-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white transition"
            >
              <Plus className="w-3 h-3" />
            </button>
            <button
              type="button"
              data-testid="gradient-reverse"
              title={tr.gradientReverse}
              onClick={handleReverse}
              className="p-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white transition"
            >
              <ArrowLeftRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              data-testid="gradient-delete-stop"
              title={tr.gradientDeleteStop}
              disabled={config.stops.length <= 2}
              onClick={handleDeleteStop}
              className="p-1 rounded bg-neutral-800 hover:bg-rose-900/70 text-neutral-300 hover:text-rose-200 disabled:opacity-35 disabled:pointer-events-none transition"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div className="relative pt-2 pb-4 select-none">
          <div
            ref={barRef}
            data-testid="gradient-preview-bar"
            onClick={handleBarClick}
            className="relative h-6 w-full rounded border border-neutral-600/80 cursor-crosshair overflow-hidden"
            style={CHECKERBOARD_STYLE}
          >
            <div className="absolute inset-0" style={{ background: gradientCss }} />
          </div>
          {config.stops.map((stop) => {
            const active = stop.id === selectedStop?.id;
            const hex = isErase ? '#ffffff' : resolveStopHex(stop, fgColor, bgColor);
            return (
              <button
                key={stop.id}
                type="button"
                data-gradient-stop={stop.id}
                aria-label={`${tr.gradientStopPosition} ${Math.round(stop.offset * 100)}%`}
                aria-pressed={active}
                onPointerDown={(e) => handleStopPointerDown(e, stop.id)}
                onPointerMove={handleStopPointerMove}
                onPointerUp={handleStopPointerUp}
                onPointerCancel={handleStopPointerUp}
                style={{ left: `${stop.offset * 100}%` }}
                className={`absolute bottom-0 -translate-x-1/2 flex flex-col items-center cursor-ew-resize group focus:outline-none ${
                  active ? 'z-20' : 'z-10'
                }`}
              >
                <span
                  className={`w-0 h-0 border-l-[4px] border-r-[4px] border-b-[5px] border-l-transparent border-r-transparent ${
                    active ? 'border-b-indigo-400' : 'border-b-neutral-400 group-hover:border-b-white'
                  }`}
                />
                <span
                  className={`w-3.5 h-3.5 rounded-[3px] border shadow-sm overflow-hidden relative ${
                    active ? 'border-indigo-400 ring-1 ring-indigo-400/70' : 'border-neutral-300/80'
                  }`}
                  style={CHECKERBOARD_STYLE}
                >
                  <span className="absolute inset-0" style={{ backgroundColor: hex, opacity: stop.opacity }} />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Stop Editor */}
      {selectedStop && (
        <div className="rounded-lg border border-neutral-700/70 bg-neutral-950/60 p-2 space-y-2">
          {!isErase && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-neutral-400">
                <span>{tr.gradientStopColor}</span>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="color"
                    data-testid="gradient-stop-color-input"
                    value={resolvedHex.length === 7 ? resolvedHex : '#000000'}
                    onChange={(e) =>
                      patchConfig({
                        stops: updateGradientStop(config.stops, selectedStop.id, {
                          colorSource: 'custom',
                          color: e.target.value,
                        }),
                      })
                    }
                    className="h-4 w-6 cursor-pointer rounded border border-neutral-600 bg-transparent p-0"
                  />
                  <span className="font-mono text-[10px] text-neutral-300 uppercase">{resolvedHex}</span>
                </label>
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px]">
                {(
                  [
                    ['fg', tr.gradientColorFg],
                    ['bg', tr.gradientColorBg],
                    ['custom', tr.gradientColorCustom],
                  ] as [GradientStopColorSource, string][]
                ).map(([src, label]) => (
                  <button
                    key={src}
                    type="button"
                    data-testid={`gradient-source-${src}`}
                    onClick={() =>
                      patchConfig({
                        stops: updateGradientStop(config.stops, selectedStop.id, {
                          colorSource: src,
                          ...(src === 'custom' ? { color: resolvedHex } : {}),
                        }),
                      })
                    }
                    className={`py-1 rounded border text-center truncate transition ${
                      selectedStop.colorSource === src
                        ? 'bg-indigo-600 border-indigo-400 text-white font-medium'
                        : 'bg-neutral-800/80 border-neutral-700 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-[10px] text-neutral-400">
              <span className="flex justify-between">
                <span>{tr.gradientStopPosition}</span>
                <span className="font-mono text-neutral-200">{Math.round(selectedStop.offset * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(selectedStop.offset * 100)}
                onChange={(e) =>
                  patchConfig({
                    stops: updateGradientStop(config.stops, selectedStop.id, {
                      offset: Number(e.target.value) / 100,
                    }),
                  })
                }
                className="w-full accent-indigo-500 h-1.5"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-neutral-400">
              <span className="flex justify-between">
                <span>{tr.gradientStopOpacity}</span>
                <span className="font-mono text-neutral-200">{Math.round(selectedStop.opacity * 100)}%</span>
              </span>
              <input
                type="range"
                data-testid="gradient-stop-opacity"
                min={0}
                max={100}
                value={Math.round(selectedStop.opacity * 100)}
                onChange={(e) =>
                  patchConfig({
                    stops: updateGradientStop(config.stops, selectedStop.id, {
                      opacity: Number(e.target.value) / 100,
                    }),
                  })
                }
                className="w-full accent-indigo-500 h-1.5"
              />
            </label>
          </div>
        </div>
      )}

      {/* Tool Controls: Shape, Edge Process, Angle Step, Opacity, Blend Mode */}
      {showToolControls && (
        <div className="space-y-2">
          <div className="space-y-1">
            <span className="text-[10px] text-neutral-400 block">{tr.gradientType}</span>
            <div className="grid grid-cols-3 gap-1 text-[10px]">
              {(
                [
                  ['linear', tr.gradientLinear],
                  ['radial', tr.gradientRadial],
                  ['ellipse', tr.gradientEllipse],
                ] as [GradientShape, string][]
              ).map(([shape, label]) => (
                <button
                  key={shape}
                  type="button"
                  onClick={() => patchConfig({ shape })}
                  className={`py-1 rounded border text-center transition ${
                    config.shape === shape
                      ? 'bg-indigo-600 border-indigo-400 text-white font-medium'
                      : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-[10px] text-neutral-400 block">{tr.gradientEdgeMode}</span>
            <div className="grid grid-cols-4 gap-1 text-[10px]">
              {(
                [
                  ['clamp', tr.gradientEdgeClamp],
                  ['repeat', tr.gradientEdgeRepeat],
                  ['mirror', tr.gradientEdgeMirror],
                  ['none', tr.gradientEdgeNone],
                ] as [GradientEdgeMode, string][]
              ).map(([edgeMode, label]) => (
                <button
                  key={edgeMode}
                  type="button"
                  onClick={() => patchConfig({ edgeMode })}
                  className={`py-1 px-0.5 rounded border text-center truncate transition ${
                    config.edgeMode === edgeMode
                      ? 'bg-indigo-600 border-indigo-400 text-white font-medium'
                      : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[10px] text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={config.angleStepEnabled}
                onChange={(e) => patchConfig({ angleStepEnabled: e.target.checked })}
                className="accent-indigo-500"
              />
              <span>{tr.gradientAngleStep}</span>
            </label>
            <select
              value={config.angleStepDeg}
              disabled={!config.angleStepEnabled}
              onChange={(e) => patchConfig({ angleStepDeg: Number(e.target.value) })}
              className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-200 disabled:opacity-40"
            >
              <option value={15}>15°</option>
              <option value={30}>30°</option>
              <option value={45}>45°</option>
            </select>
          </div>

          <label className="flex flex-col gap-0.5 text-[10px] text-neutral-400">
            <span className="flex justify-between">
              <span>{tr.gradientOpacity}</span>
              <span className="font-mono text-neutral-200">{Math.round(config.opacity * 100)}%</span>
            </span>
            <input
              type="range"
              min={1}
              max={100}
              value={Math.max(1, Math.round(config.opacity * 100))}
              onChange={(e) => patchConfig({ opacity: Number(e.target.value) / 100 })}
              className="w-full accent-indigo-500 h-1.5"
            />
          </label>

          <label className="flex items-center justify-between gap-2 text-[10px] text-neutral-400">
            <span>{tr.gradientBlendMode}</span>
            <select
              data-testid="gradient-blend-mode"
              value={config.blendMode}
              onChange={(e) => patchConfig({ blendMode: e.target.value as GradientBlendMode })}
              className="flex-1 max-w-[140px] rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] text-neutral-200"
            >
              <option value="normal">{tr.gradientBlendNormal}</option>
              <option value="multiply">{tr.gradientBlendMultiply}</option>
              <option value="screen">{tr.gradientBlendScreen}</option>
              <option value="overlay">{tr.gradientBlendOverlay}</option>
              <option value="erase">{tr.gradientBlendErase}</option>
            </select>
          </label>
        </div>
      )}

      {/* Custom Gradient Presets */}
      {showPresets && (
        <div className="border-t border-neutral-800 pt-2 space-y-1.5">
          <button
            type="button"
            onClick={() => setPresetsExpanded((v) => !v)}
            className="flex w-full items-center justify-between text-[10px] font-medium text-neutral-400 hover:text-neutral-200"
          >
            <span>{tr.gradientCustomPresets} ({customPresets.length})</span>
            <span>{presetsExpanded ? '▾' : '▸'}</span>
          </button>
          {presetsExpanded && (
            <div className="space-y-1.5">
              <div className="flex gap-1">
                <input
                  type="text"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder={tr.gradientPresetNamePlaceholder}
                  className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-[10px] text-neutral-200 placeholder:text-neutral-500"
                />
                <button
                  type="button"
                  data-testid="gradient-save-custom-preset"
                  onClick={handleSavePreset}
                  className="inline-flex items-center gap-1 shrink-0 rounded bg-indigo-600/80 hover:bg-indigo-600 px-2 py-1 text-[10px] text-white transition"
                >
                  <BookmarkPlus className="w-3 h-3" />
                  <span>{tr.gradientSavePreset}</span>
                </button>
              </div>
              {customPresets.length > 0 && (
                <div className="max-h-28 overflow-y-auto space-y-1 pr-0.5">
                  {customPresets.map((preset) => (
                    <div
                      key={preset.id}
                      className="flex items-center gap-1 rounded border border-neutral-800 bg-neutral-900/70 p-1"
                    >
                      <button
                        type="button"
                        onClick={() => handleApplyPreset(preset)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-white"
                      >
                        <span
                          className="h-3.5 w-14 shrink-0 rounded-sm border border-neutral-600 overflow-hidden relative"
                          style={CHECKERBOARD_STYLE}
                        >
                          <span
                            className="absolute inset-0"
                            style={{
                              background: buildGradientCss(
                                preset.stops,
                                fgColor,
                                bgColor,
                                preset.blendMode === 'erase',
                              ),
                            }}
                          />
                        </span>
                        <span className="truncate text-[10px] text-neutral-200">{preset.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomPresets(deleteCustomToolGradient(preset.id))}
                        className="p-0.5 text-neutral-500 hover:text-rose-400"
                        title={t.common.delete}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
