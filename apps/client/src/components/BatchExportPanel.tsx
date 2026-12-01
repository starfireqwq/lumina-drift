import React, { useMemo } from 'react';
import { Folder, Layers, LayoutGrid, Tag } from 'lucide-react';
import type { CanvasModel } from '@atelier/shared';
import type { ExportFormat } from '../engine/ExportEngine';
import {
  buildBatchExportFilePlan,
  resolveBatchFormat,
  type BatchExportSourceMode,
  type BatchExportTargetInput,
  type BatchTopGroupTarget,
} from '../engine/batchExport';
import type { ExportImageOptionsState } from './ExportImageSettingsPanel';
import { useI18n } from '../context/I18nContext';

interface BatchExportPanelProps {
  sourceMode: BatchExportSourceMode;
  onChangeSourceMode: (mode: BatchExportSourceMode) => void;
  currentCanvas: CanvasModel;
  openCanvases: readonly CanvasModel[];
  topGroups: readonly BatchTopGroupTarget[];
  selectedIds: ReadonlySet<string>;
  onToggleTarget: (id: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  namingTemplate: string;
  onChangeNamingTemplate: (next: string) => void;
  format: ExportFormat;
  formatLabel: string;
  presetName?: string | null;
  imageOpts: ExportImageOptionsState;
  watermarkActive: boolean;
  disabled?: boolean;
}

const NAMING_TOKENS = ['{canvas}', '{group}', '{index}', '{preset}', '{date}'] as const;

export const BatchExportPanel: React.FC<BatchExportPanelProps> = ({
  sourceMode,
  onChangeSourceMode,
  currentCanvas,
  openCanvases,
  topGroups,
  selectedIds,
  onToggleTarget,
  onSelectAll,
  onClearAll,
  namingTemplate,
  onChangeNamingTemplate,
  format,
  formatLabel,
  presetName,
  imageOpts,
  watermarkActive,
  disabled = false,
}) => {
  const { t } = useI18n();

  const availableTargets: BatchExportTargetInput[] = useMemo(() => {
    if (sourceMode === 'canvases') {
      const list = openCanvases.length > 0 ? openCanvases : [currentCanvas];
      return list.map((c) => ({
        id: c.id,
        canvasId: c.id,
        canvasTitle: c.title || 'Untitled',
      }));
    }
    return topGroups.map((g) => ({
      id: g.id,
      canvasId: currentCanvas.id,
      canvasTitle: currentCanvas.title || 'Untitled',
      groupName: g.name,
    }));
  }, [sourceMode, openCanvases, currentCanvas, topGroups]);

  const selectedTargets = useMemo(
    () => availableTargets.filter((item) => selectedIds.has(item.id)),
    [availableTargets, selectedIds],
  );

  const previewPlan = useMemo(
    () =>
      buildBatchExportFilePlan(selectedTargets.slice(0, 4), {
        template: namingTemplate,
        format,
        presetName: presetName ?? undefined,
      }),
    [selectedTargets, namingTemplate, format, presetName],
  );

  const resolvedFormat = resolveBatchFormat(format);

  return (
    <div data-testid="export-batch-panel" className="space-y-3 text-xs text-neutral-200">
      {/* Source mode selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1.5" role="radiogroup" aria-label={t.export.modeBatch}>
          <button
            type="button"
            role="radio"
            aria-checked={sourceMode === 'canvases'}
            disabled={disabled}
            data-testid="batch-source-canvases"
            onClick={() => onChangeSourceMode('canvases')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
              sourceMode === 'canvases'
                ? 'border-indigo-400 bg-indigo-500/20 text-white'
                : 'border-neutral-700 bg-neutral-950/70 text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>
              {t.export.batchSourceCanvases} ({openCanvases.length || 1})
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={sourceMode === 'top_groups'}
            disabled={disabled}
            data-testid="batch-source-groups"
            onClick={() => onChangeSourceMode('top_groups')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
              sourceMode === 'top_groups'
                ? 'border-indigo-400 bg-indigo-500/20 text-white'
                : 'border-neutral-700 bg-neutral-950/70 text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <Folder className="h-3.5 w-3.5" />
            <span>
              {t.export.batchSourceGroups} ({topGroups.length})
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <span className="text-neutral-400" data-testid="batch-selected-count">
            {t.export.batchSelectedCount.replace('{count}', String(selectedTargets.length))}
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="batch-select-all"
            onClick={onSelectAll}
            className="rounded border border-neutral-700 px-2 py-0.5 text-neutral-300 hover:border-neutral-500 hover:text-white disabled:opacity-50"
          >
            {t.export.batchSelectAll}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="batch-clear-all"
            onClick={onClearAll}
            className="rounded border border-neutral-700 px-2 py-0.5 text-neutral-400 hover:border-neutral-500 hover:text-white disabled:opacity-50"
          >
            {t.export.batchClearAll}
          </button>
        </div>
      </div>

      {/* Targets checklist */}
      <div
        data-testid="batch-targets-list"
        className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-950/75 p-2"
      >
        {availableTargets.length === 0 ? (
          <p className="py-4 text-center text-[11px] text-neutral-500">{t.export.batchNoTargets}</p>
        ) : sourceMode === 'canvases' ? (
          (openCanvases.length > 0 ? openCanvases : [currentCanvas]).map((c) => {
            const checked = selectedIds.has(c.id);
            const isCurrent = c.id === currentCanvas.id;
            return (
              <label
                key={c.id}
                data-testid={`batch-target-canvas-${c.id}`}
                className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 transition ${
                  checked
                    ? 'border-indigo-500/50 bg-indigo-500/10 text-neutral-100'
                    : 'border-transparent hover:bg-neutral-900/70 text-neutral-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggleTarget(c.id)}
                  className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-900 accent-indigo-500"
                />
                <span className="min-w-0 flex-1 truncate font-medium">{c.title}</span>
                {isCurrent && (
                  <span className="rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
                    {t.export.batchCurrentCanvasBadge}
                  </span>
                )}
                <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                  {c.width}×{c.height} · {c.dpi || 300} PPI
                </span>
              </label>
            );
          })
        ) : (
          topGroups.map((g) => {
            const checked = selectedIds.has(g.id);
            return (
              <label
                key={g.id}
                data-testid={`batch-target-group-${g.id}`}
                className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 transition ${
                  checked
                    ? 'border-indigo-500/50 bg-indigo-500/10 text-neutral-100'
                    : 'border-transparent hover:bg-neutral-900/70 text-neutral-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggleTarget(g.id)}
                  className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-900 accent-indigo-500"
                />
                {g.isFolder ? (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                ) : (
                  <Layers className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium">{g.name}</span>
                <span className="shrink-0 rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] text-neutral-400">
                  {g.isFolder
                    ? t.export.batchFolderBadge.replace('{count}', String(g.childCount))
                    : t.export.batchLayerBadge}
                </span>
              </label>
            );
          })
        )}
      </div>

      {/* Naming rule */}
      <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/60 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <label htmlFor="batch-naming-input" className="flex items-center gap-1.5 font-semibold text-neutral-200">
            <Tag className="h-3.5 w-3.5 text-indigo-300" />
            <span>{t.export.batchNamingLabel}</span>
          </label>
          <div className="flex flex-wrap gap-1">
            {NAMING_TOKENS.map((token) => (
              <button
                key={token}
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChangeNamingTemplate(
                    namingTemplate.trim() ? `${namingTemplate}_${token}` : token,
                  )
                }
                className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 font-mono text-[10px] text-neutral-300 hover:border-indigo-400 hover:text-white disabled:opacity-50"
              >
                {token}
              </button>
            ))}
          </div>
        </div>
        <input
          id="batch-naming-input"
          type="text"
          value={namingTemplate}
          disabled={disabled}
          data-testid="batch-naming-template"
          onChange={(e) => onChangeNamingTemplate(e.target.value)}
          className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 focus:border-indigo-400 focus:outline-none"
        />
        <p className="text-[10px] text-neutral-500">{t.export.batchNamingHint}</p>

        {previewPlan.length > 0 && (
          <div
            data-testid="batch-naming-preview"
            className="mt-1 rounded-lg border border-neutral-800 bg-neutral-950/90 px-2.5 py-1.5 text-[10px] text-neutral-300"
          >
            <div className="mb-1 font-semibold text-neutral-400">{t.export.batchNamingPreview}</div>
            <ul className="space-y-0.5 font-mono">
              {previewPlan.map((item) => (
                <li key={`${item.index}_${item.id}`} className="truncate text-emerald-300/90">
                  {item.filename}
                </li>
              ))}
              {selectedTargets.length > previewPlan.length && (
                <li className="text-neutral-500">… +{selectedTargets.length - previewPlan.length}</li>
              )}
            </ul>
          </div>
        )}
      </div>

      {/* Applied settings summary */}
      <div className="rounded-xl border border-neutral-800 bg-neutral-900/50 px-3 py-2 text-[11px] text-neutral-300">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold text-neutral-200">{t.export.batchSummaryTitle}:</span>
          <span className="rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200">
            {formatLabel} ({resolvedFormat})
          </span>
          <span className="font-mono text-[10px] text-neutral-400">
            {imageOpts.resizeMode === 'scale'
              ? `${imageOpts.scalePercent}%`
              : `${imageOpts.widthValue}×${imageOpts.heightValue} ${imageOpts.unit}`}
          </span>
          <span className="font-mono text-[10px] text-neutral-400">{imageOpts.dpi} PPI</span>
          <span className="font-mono text-[10px] text-neutral-400">Q{imageOpts.quality}</span>
          {imageOpts.transparent && (
            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200">Alpha</span>
          )}
          {watermarkActive && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">WM</span>
          )}
          {presetName && (
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-200">
              {presetName}
            </span>
          )}
        </div>
        {format === 'lumina' && (
          <p className="mt-1 text-[10px] text-amber-300">{t.export.batchFormatLuminaFallback}</p>
        )}
      </div>
    </div>
  );
};
