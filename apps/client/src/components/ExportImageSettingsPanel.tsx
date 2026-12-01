import React from 'react';
import { Eye, FolderOpen, Link2, Link2Off, SlidersHorizontal, X } from 'lucide-react';
import { CANVAS_UNITS, clampDpi, formatUnitNumber, pixelsToUnit, type CanvasUnit } from '@atelier/shared';
import type { ExportFormat } from '../engine/ExportEngine';
import {
  computeExportDimensions,
  convertExportDimensionValue,
  type ExportResampleMethod,
  type ExportResizeMode,
} from '../engine/imageExportMetadata';
import { useI18n } from '../context/I18nContext';

export interface ExportImageOptionsState {
  resizeMode: ExportResizeMode;
  scalePercent: number;
  widthValue: number;
  heightValue: number;
  unit: CanvasUnit;
  lockAspect: boolean;
  dpi: number;
  resample: ExportResampleMethod;
  quality: number; // 10..100
  transparent: boolean;
  showPreview: boolean;
}

export function createDefaultExportImageOptions(
  canvasWidth: number,
  canvasHeight: number,
  canvasDpi: number,
  transparent = false,
): ExportImageOptionsState {
  return {
    resizeMode: 'scale',
    scalePercent: 100,
    widthValue: Math.max(1, Math.round(canvasWidth)),
    heightValue: Math.max(1, Math.round(canvasHeight)),
    unit: 'px',
    lockAspect: true,
    dpi: clampDpi(canvasDpi || 300),
    resample: 'smooth',
    quality: 92,
    transparent,
    showPreview: false,
  };
}

const DPI_PRESETS = [72, 150, 300, 350, 600] as const;
const SCALE_PRESETS = [50, 100, 200] as const;
const TRANSPARENCY_FORMATS: ReadonlySet<ExportFormat> = new Set(['merged_png', 'transparent_png', 'webp', 'tga']);
const QUALITY_FORMATS: ReadonlySet<ExportFormat> = new Set(['jpeg', 'webp']);
const DPI_METADATA_FORMATS: ReadonlySet<ExportFormat> = new Set([
  'merged_png', 'transparent_png', 'jpeg', 'bmp', 'cmyk_tiff', 'cmyk_psd', 'kra',
]);

interface ExportImageSettingsPanelProps {
  format: ExportFormat;
  isFlatImage: boolean;
  sourceWidth: number;
  sourceHeight: number;
  sourceDpi: number;
  value: ExportImageOptionsState;
  onChange: (next: ExportImageOptionsState) => void;
  canPickSaveLocation: boolean;
  pickedFilePath: string | null;
  onPickSaveLocation: () => void;
  onClearSaveLocation: () => void;
  previewDataUrl: string | null;
  previewLoading: boolean;
}

export const ExportImageSettingsPanel: React.FC<ExportImageSettingsPanelProps> = ({
  format,
  isFlatImage,
  sourceWidth,
  sourceHeight,
  sourceDpi,
  value,
  onChange,
  canPickSaveLocation,
  pickedFilePath,
  onPickSaveLocation,
  onClearSaveLocation,
  previewDataUrl,
  previewLoading,
}) => {
  const { t } = useI18n();
  const safeSrcW = Math.max(1, sourceWidth);
  const safeSrcH = Math.max(1, sourceHeight);
  const aspect = safeSrcW / safeSrcH;

  const computed = computeExportDimensions({
    sourceWidth: safeSrcW,
    sourceHeight: safeSrcH,
    sourceDpi: clampDpi(sourceDpi || 300),
    mode: isFlatImage ? value.resizeMode : 'scale',
    scalePercent: isFlatImage ? value.scalePercent : 100,
    targetWidthValue: value.widthValue,
    targetHeightValue: value.heightValue,
    unit: value.unit,
    targetDpi: value.dpi,
  });

  const supportsTransparency = TRANSPARENCY_FORMATS.has(format);
  const supportsQuality = QUALITY_FORMATS.has(format);
  const supportsDpiMetadata = DPI_METADATA_FORMATS.has(format);

  const physicalW = formatUnitNumber(pixelsToUnit(computed.width, 'mm', computed.dpi), 'mm');
  const physicalH = formatUnitNumber(pixelsToUnit(computed.height, 'mm', computed.dpi), 'mm');

  const update = (patch: Partial<ExportImageOptionsState>) => onChange({ ...value, ...patch });

  const handleUnitChange = (nextUnit: CanvasUnit) => {
    const nextW = convertExportDimensionValue(value.widthValue, value.unit, nextUnit, value.dpi);
    const nextH = convertExportDimensionValue(value.heightValue, value.unit, nextUnit, value.dpi);
    update({ unit: nextUnit, widthValue: nextW, heightValue: nextH });
  };

  const handleWidthChange = (raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return;
    if (value.lockAspect) {
      const nextH = value.unit === 'px' ? Math.max(1, Math.round(num / aspect)) : Math.round((num / aspect) * 100) / 100;
      update({ widthValue: num, heightValue: nextH });
    } else {
      update({ widthValue: num });
    }
  };

  const handleHeightChange = (raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return;
    if (value.lockAspect) {
      const nextW = value.unit === 'px' ? Math.max(1, Math.round(num * aspect)) : Math.round((num * aspect) * 100) / 100;
      update({ widthValue: nextW, heightValue: num });
    } else {
      update({ heightValue: num });
    }
  };

  return (
    <div
      data-testid="export-image-settings-panel"
      className="mt-1 space-y-3 rounded-xl border border-indigo-500/30 bg-neutral-900/75 p-3 text-xs text-neutral-200"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-indigo-200">
          <SlidersHorizontal className="h-3.5 w-3.5" />
          {t.export.imageSettingsTitle}
        </span>
        <span className="font-mono text-[10px] text-neutral-400" data-testid="export-computed-summary">
          {computed.width} × {computed.height} px · {computed.dpi} PPI ({physicalW} × {physicalH} mm)
        </span>
      </div>

      {/* Save location picker (Desktop Electron) */}
      {canPickSaveLocation && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-950/70 px-2.5 py-2">
          <span className="text-[11px] font-medium text-neutral-300">{t.export.saveLocation}</span>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[10px] text-neutral-400"
            title={pickedFilePath ?? t.export.saveLocationPromptHint}
            data-testid="export-save-location-path"
          >
            {pickedFilePath ?? t.export.saveLocationPromptHint}
          </span>
          {pickedFilePath && (
            <button
              type="button"
              onClick={onClearSaveLocation}
              title={t.common.close}
              className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            data-testid="export-choose-location-btn"
            onClick={onPickSaveLocation}
            className="inline-flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-800 px-2 py-1 text-[11px] font-medium text-neutral-100 hover:border-indigo-500 hover:bg-neutral-700"
          >
            <FolderOpen className="h-3 w-3" />
            {t.export.chooseSaveLocation}
          </button>
        </div>
      )}

      {/* Flat image sizing & PPI options (CSP-style) */}
      {isFlatImage && (
        <div className="space-y-2.5">
          <div className="text-[11px] font-medium text-neutral-300">{t.export.outputSizeTitle}</div>

          {/* Mode 1: Scale % */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-200">
              <input
                type="radio"
                name="export-resize-mode"
                data-testid="export-resize-mode-scale"
                checked={value.resizeMode === 'scale'}
                onChange={() => update({ resizeMode: 'scale' })}
                className="accent-indigo-500"
              />
              <span>{t.export.resizeByScale}</span>
            </label>
            <input
              type="number"
              min={1}
              max={400}
              step={1}
              disabled={value.resizeMode !== 'scale'}
              data-testid="export-scale-input"
              value={value.scalePercent}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) update({ scalePercent: Math.max(1, Math.min(400, n)) });
              }}
              className="w-20 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono text-[11px] text-neutral-100 disabled:opacity-45"
            />
            <span className="text-[11px] text-neutral-400">%</span>
            <div className="flex items-center gap-1">
              {SCALE_PRESETS.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={value.resizeMode !== 'scale'}
                  onClick={() => update({ scalePercent: pct })}
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition disabled:opacity-40 ${
                    value.resizeMode === 'scale' && value.scalePercent === pct
                      ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                      : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>

          {/* Mode 2: Explicit dimensions */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-200">
              <input
                type="radio"
                name="export-resize-mode"
                data-testid="export-resize-mode-dimensions"
                checked={value.resizeMode === 'dimensions'}
                onChange={() => update({ resizeMode: 'dimensions' })}
                className="accent-indigo-500"
              />
              <span>{t.export.resizeByDimensions}</span>
            </label>
            <input
              type="number"
              min={1}
              step={value.unit === 'px' ? 1 : 0.1}
              disabled={value.resizeMode !== 'dimensions'}
              data-testid="export-width-input"
              aria-label={t.export.outputWidth}
              value={value.widthValue}
              onChange={(e) => handleWidthChange(e.target.value)}
              className="w-20 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono text-[11px] text-neutral-100 disabled:opacity-45"
            />
            <span className="text-[11px] text-neutral-500">×</span>
            <input
              type="number"
              min={1}
              step={value.unit === 'px' ? 1 : 0.1}
              disabled={value.resizeMode !== 'dimensions'}
              data-testid="export-height-input"
              aria-label={t.export.outputHeight}
              value={value.heightValue}
              onChange={(e) => handleHeightChange(e.target.value)}
              className="w-20 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono text-[11px] text-neutral-100 disabled:opacity-45"
            />
            <select
              disabled={value.resizeMode !== 'dimensions'}
              data-testid="export-unit-select"
              value={value.unit}
              onChange={(e) => handleUnitChange(e.target.value as CanvasUnit)}
              className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 font-mono text-[11px] text-neutral-100 disabled:opacity-45"
            >
              {CANVAS_UNITS.map((u) => (
                <option key={u} value={u}>{u}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={value.resizeMode !== 'dimensions'}
              onClick={() => update({ lockAspect: !value.lockAspect })}
              title={t.export.lockAspectRatio}
              aria-pressed={value.lockAspect}
              className={`rounded border p-1 transition disabled:opacity-40 ${
                value.lockAspect
                  ? 'border-indigo-500/70 bg-indigo-500/20 text-indigo-200'
                  : 'border-neutral-700 bg-neutral-900 text-neutral-400'
              }`}
            >
              {value.lockAspect ? <Link2 className="h-3.5 w-3.5" /> : <Link2Off className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Mode 3: Resample by PPI */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-200">
              <input
                type="radio"
                name="export-resize-mode"
                data-testid="export-resize-mode-resolution"
                checked={value.resizeMode === 'resolution'}
                onChange={() => update({ resizeMode: 'resolution' })}
                className="accent-indigo-500"
              />
              <span>{t.export.resizeByResolution}</span>
            </label>
            <span className="text-[10px] text-neutral-500">
              ({t.export.sourceResolutionLabel.replace('{dpi}', String(clampDpi(sourceDpi || 300)))})
            </span>
          </div>
        </div>
      )}

      {/* PPI / DPI field (always available for flat images, CMYK, and KRA) */}
      {(isFlatImage || supportsDpiMetadata) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-neutral-800/80 pt-2.5">
          <label className="flex items-center gap-2 text-[11px] font-medium text-neutral-300">
            <span>{t.export.outputResolutionPpi}</span>
            <input
              type="number"
              min={30}
              max={1200}
              step={1}
              data-testid="export-dpi-input"
              value={value.dpi}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) update({ dpi: Math.max(30, Math.min(1200, Math.round(n))) });
              }}
              className="w-20 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono text-[11px] text-neutral-100"
            />
            <span className="font-mono text-[10px] text-neutral-400">PPI / DPI</span>
          </label>
          <div className="flex flex-wrap items-center gap-1">
            {DPI_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`export-dpi-preset-${preset}`}
                onClick={() => update({ dpi: preset })}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                  value.dpi === preset
                    ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                    : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Resample method, quality slider, transparency, and preview toggle */}
      {isFlatImage && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-neutral-800/80 pt-2.5">
          <label className="flex items-center gap-1.5 text-[11px] text-neutral-300">
            <span>{t.export.resampleMethod}</span>
            <select
              data-testid="export-resample-select"
              value={value.resample}
              onChange={(e) => update({ resample: e.target.value as ExportResampleMethod })}
              className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-neutral-100"
            >
              <option value="smooth">{t.export.resampleSmooth}</option>
              <option value="pixelated">{t.export.resamplePixelated}</option>
            </select>
          </label>

          {supportsQuality && (
            <label className="flex items-center gap-2 text-[11px] text-neutral-300">
              <span>{t.export.compressionQuality}</span>
              <input
                type="range"
                min={10}
                max={100}
                step={1}
                data-testid="export-quality-slider"
                value={value.quality}
                onChange={(e) => update({ quality: Number(e.target.value) })}
                className="w-24 accent-indigo-500"
              />
              <span className="w-8 font-mono text-[10px] text-neutral-200">{value.quality}%</span>
            </label>
          )}

          {supportsTransparency && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-300">
              <input
                type="checkbox"
                data-testid="export-transparent-checkbox"
                checked={value.transparent}
                onChange={(e) => update({ transparent: e.target.checked })}
                className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-800 accent-indigo-500"
              />
              <span>{t.export.exportTransparency}</span>
            </label>
          )}

          <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-300">
            <input
              type="checkbox"
              data-testid="export-preview-toggle"
              checked={value.showPreview}
              onChange={(e) => update({ showPreview: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-800 accent-indigo-500"
            />
            <Eye className="h-3 w-3 text-neutral-400" />
            <span>{t.export.previewRenderResult}</span>
          </label>
        </div>
      )}

      {/* Optional rendered preview box */}
      {isFlatImage && value.showPreview && (
        <div
          data-testid="export-render-preview"
          className="flex items-center gap-3 rounded-lg border border-neutral-800 bg-neutral-950/80 p-2.5"
        >
          <div
            className="flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded border border-neutral-700/80"
            style={{
              backgroundImage:
                'linear-gradient(45deg, #27272a 25%, transparent 25%), linear-gradient(-45deg, #27272a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #27272a 75%), linear-gradient(-45deg, transparent 75%, #27272a 75%)',
              backgroundSize: '12px 12px',
              backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0',
              backgroundColor: '#18181b',
            }}
          >
            {previewLoading ? (
              <span className="text-[10px] text-neutral-400">...</span>
            ) : previewDataUrl ? (
              <img src={previewDataUrl} alt={t.export.previewRenderResult} className="max-h-full max-w-full object-contain" />
            ) : null}
          </div>
          <div className="min-w-0 flex-1 space-y-1 text-[11px] text-neutral-300">
            <div className="font-semibold text-neutral-100">{t.export.previewRenderResult}</div>
            <div className="font-mono text-[10px] text-neutral-400">
              {computed.width} × {computed.height} px ({computed.scalePercent}%) · {computed.dpi} PPI
            </div>
            <div className="font-mono text-[10px] text-neutral-500">
              {physicalW} × {physicalH} mm
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
