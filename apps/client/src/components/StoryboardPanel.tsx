import React, { useEffect, useMemo, useState } from 'react';
import { NumericDraftInput } from './NumericDraftInput';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Camera,
  Clapperboard,
  Copy,
  Download,
  Film,
  GripVertical,
  Hash,
  LayoutGrid,
  List,
  Maximize2,
  PanelRight,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  STORYBOARD_CAMERA_HINTS,
  STORYBOARD_COLOR_TAGS,
  STORYBOARD_ASPECT_PRESETS, formatStoryboardAspectLabel, parseStoryboardAspectInput,
  resolveStoryboardAspect, storyboardAspectKey, type StoryboardAspectSpec,
  type StoryboardCameraHint,
  type StoryboardCut,
  type StoryboardDocument,
  applySubtitlesToStoryboard,
  buildSubtitlesFromStoryboard,
  clampStoryboardFps,
  computeStoryboardTiming,
  planAnimaticPlayback,
  planStoryboardToMultiShotProject,
  deleteStoryboardCut,
  duplicateStoryboardCut,
  filterStoryboardCuts,
  formatSecondsPlusFrames,
  formatSrt,
  formatVtt,
  insertStoryboardCut,
  listStoryboardScenes,
  parseSecondsPlusFrames,
  parseSubtitleContent,
  renumberStoryboardCuts,
  reorderStoryboardCuts,
  updateStoryboardCut,
} from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import {
  downloadStoryboardCsv,
  downloadStoryboardPrintableHtml,
  renderStoryboardPngSheets,
  triggerBlobDownload,
} from '../engine/storyboardExport';
import { createPortal } from 'react-dom';
import type { StoryboardCropRect } from '../engine/storyboardCapture';
import { loadStoryboardAspectHistory, recordStoryboardAspectHistory, removeStoryboardAspectHistory } from '../services/storyboardAspectHistory';
import { computeStoryboardPdfLayout, renderStoryboardPdf } from '../engine/storyboardPdf';
import { sanitizeFileNameSegment } from '../engine/animationExport';
import { useStoryboardPictures, type StoryboardPictureSource } from './workspace/useStoryboardPictures';
import {
  StoryboardAnimaticModal,
  StoryboardMiniSketchModal,
} from './StoryboardMiniSketchModal';

export interface StoryboardApplyOptions {
  importSketches: boolean;
  replaceMarkers: boolean;
}

export interface StoryboardPanelProps {
  open: boolean;
  doc: StoryboardDocument;
  onChange: (next: StoryboardDocument) => void;
  onClose: () => void;
  canvasTitle?: string;
  canvasWidth?: number;
  canvasHeight?: number;
  onStartInteractiveCapture?: (cutId: string, cutLabel: string, aspectSpec?: StoryboardAspectSpec) => void;
  onCaptureCanvas?: (cropRect?: StoryboardCropRect) => Promise<string | null>;
  /** Where a cut without a picture of its own gets one: its shot, or the canvas */
  pictureSource?: StoryboardPictureSource | null;
  onApplyToTimeline?: (doc: StoryboardDocument, options: StoryboardApplyOptions) => Promise<void> | void;
  onStartAudio?: (startFrame: number, fps: number, endFrame: number, loop?: boolean) => void;
  onStopAudio?: () => void;
  hasAudioTracks?: boolean;
  onNotify?: (message: string) => void;
  /** 多鏡頭: cut id → the shot made from it */
  shotLinks?: Record<string, string>;
  /** 多鏡頭: make a shot for every cut that has none yet (name, number, colour and frames from the cut) */
  onCreateShots?: () => void;
  onConvertToShots?: (project: ReturnType<typeof planStoryboardToMultiShotProject>) => void;
  audioDurationFrames?: number;
  onJumpToShot?: (shotId: string) => void;
}

const NO_LINKS: Record<string, string> = {};

function AnimaticBar({ doc, audioDurationFrames, onStartAudio, onStopAudio, hasAudioTracks, pictureOf }:
  Pick<StoryboardPanelProps, 'doc' | 'audioDurationFrames' | 'onStartAudio' | 'onStopAudio' | 'hasAudioTracks'> &
  { pictureOf: (cut: StoryboardCut) => string | null }) {
  const { t } = useI18n();
  const labels = t.storyboard.animatic;
  const { cuts, fps, totalFrames } = useMemo(() => planAnimaticPlayback(doc, audioDurationFrames),
    [doc, audioDurationFrames]);
  const last = Math.max(0, totalFrames - 1);
  const [frame, setFrame] = useState(0);
  const [start, setStart] = useState<{ frame: number } | null>(null);
  const current = Math.min(frame, last);
  const entry = cuts.find(c => current < c.endFrame) ?? cuts[cuts.length-1];
  const picture = entry && pictureOf(entry.cut);
  const audio = React.useRef({ onStartAudio, onStopAudio });
  useEffect(() => { audio.current = { onStartAudio, onStopAudio }; }, [onStartAudio, onStopAudio]);
  useEffect(() => {
    if (!start) return;
    const origin = performance.now();
    const from = Math.min(start.frame, last);
    const { onStartAudio: play, onStopAudio: stop } = audio.current;
    if (hasAudioTracks) play?.(from, fps, last, false);
    let request = 0;
    function tick(now: number) {
      const next = from + Math.floor(Math.max(0, now-origin)*fps/1000);
      setFrame(Math.min(next, last));
      if (next > last) setStart(null);
      else request = requestAnimationFrame(tick);
    }
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      if (hasAudioTracks && play) stop?.();
    };
  }, [start, last, fps, hasAudioTracks]);
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-neutral-800 px-4 py-1 text-xs">
      <button type="button" data-testid="storyboard-animatic-play" className="atelier-btn px-2"
        aria-pressed={!!start} onClick={() => {
          const from = current === last ? 0 : current;
          if (!start) setFrame(from);
          setStart(start ? null : { frame: from });
        }}>{start ? labels.pause : labels.play}</button>
      <div className="h-14 w-24 shrink-0 bg-black">
        {picture && <img className="h-full w-full object-contain" src={picture} alt={entry.cut.cutNumber} />}
      </div>
      <span>{entry?.cut.cutNumber} {entry?.cut.cameraHint}</span>
      <input className="min-w-0 flex-1" type="range" min={0} max={last} value={current}
        aria-label={labels.open} onChange={e => {
          const frame = e.currentTarget.valueAsNumber;
          setFrame(frame);
          if (start) setStart({ frame });
        }} />
      <output className="tabular-nums">{formatSecondsPlusFrames(current, fps)} / {formatSecondsPlusFrames(totalFrames, fps)}</output>
    </div>
  );
}

type ViewMode = 'grid' | 'sheet';
type DockMode = 'float' | 'docked';

const aspectControl = 'min-h-9 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-1 text-sm hover:border-indigo-400 aria-pressed:border-indigo-400 aria-pressed:bg-indigo-950';

function StoryboardPdfModal({ doc, onChange, activeSpec, resolvedAspect, onClose, onExport, exporting }: {
  doc: StoryboardDocument;
  onChange: StoryboardPanelProps['onChange'];
  activeSpec: StoryboardAspectSpec;
  resolvedAspect: number;
  onClose: () => void;
  onExport: () => void;
  exporting: boolean;
}) {
  const a = useI18n().t.storyboard.aspect;
  const [history, setHistory] = useState(() => loadStoryboardAspectHistory());
  const [mode, setMode] = useState<'ratio' | 'pixels'>(activeSpec.mode === 'pixels' ? 'pixels' : 'ratio');
  const [width, setWidth] = useState(String(activeSpec.width));
  const [height, setHeight] = useState(String(activeSpec.height));
  const custom = parseStoryboardAspectInput(width + (mode === 'pixels' ? 'x' : ':') + height);
  const layout = computeStoryboardPdfLayout(resolvedAspect);
  const apply = (spec: StoryboardAspectSpec) => {
    if (spec.mode === 'pixels' || spec.mode === 'ratio') {
      setHistory(recordStoryboardAspectHistory(spec));
      setMode(spec.mode);
    } else setMode('ratio');
    setWidth(String(spec.width));
    setHeight(String(spec.height));
    if (storyboardAspectKey(activeSpec) !== storyboardAspectKey(spec)) {
      onChange({ ...doc, aspectSpec: spec, updatedAt: Date.now() });
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return createPortal(
    <div data-testid="storyboard-pdf-modal" role="dialog" aria-modal="true" aria-label={a.modalTitle}
      className="fixed inset-0 z-[96] flex items-center justify-center bg-black/70 p-3 text-sm text-neutral-100"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-neutral-700 bg-neutral-950 shadow-2xl">
        <h2 className="border-b border-neutral-800 p-4 text-base font-semibold">{a.modalTitle}</h2>
        <div className="grid min-h-0 gap-5 overflow-y-auto p-4 md:grid-cols-[minmax(0,1fr)_14rem]">
          <div className="min-w-0 space-y-5">
            <section>
              <h3 className="mb-2 font-semibold">{a.presetsTitle}</h3>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {STORYBOARD_ASPECT_PRESETS.map(p => (
                  <button key={p.id} type="button" data-testid={'storyboard-aspect-preset-' + p.id}
                    className={aspectControl + (p.mode === 'canvas' ? ' col-span-2' : '')}
                    aria-pressed={p.mode === 'canvas' ? activeSpec.mode === 'canvas' : activeSpec.presetId === p.id}
                    onClick={() => apply({ mode: p.mode, width: p.width, height: p.height, presetId: p.id })}>
                    {p.mode === 'canvas' ? a.canvasDefault : p.id}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <h3 className="mb-2 font-semibold">{a.customTitle}</h3>
              <div className="flex flex-wrap gap-2">
                {(['ratio', 'pixels'] as const).map(m => (
                  <button type="button" key={m} className={aspectControl} aria-pressed={mode === m}
                    data-testid={'storyboard-aspect-mode-' + m} onClick={() => setMode(m)}>
                    {m === 'pixels' ? a.modePixels : a.modeRatio}
                  </button>
                ))}
              </div>
              <form className="my-2 flex items-end gap-2" onSubmit={e => { e.preventDefault(); if (custom) apply(custom); }}>
                <label className="min-w-0 flex-1">{a.widthLabel}
                  <input type="number" step="any" inputMode="decimal" data-testid="storyboard-aspect-w"
                    className={aspectControl + ' block w-full'} value={width} onChange={e => setWidth(e.target.value)} />
                </label>
                <span className="py-2">{mode === 'ratio' ? ':' : '×'}</span>
                <label className="min-w-0 flex-1">{a.heightLabel}
                  <input type="number" step="any" inputMode="decimal" data-testid="storyboard-aspect-h"
                    className={aspectControl + ' block w-full'} value={height} onChange={e => setHeight(e.target.value)} />
                </label>
                <button type="submit" data-testid="storyboard-aspect-apply" disabled={!custom}
                  className={aspectControl + ' shrink-0 disabled:opacity-50'}>{a.applyBtn}</button>
              </form>
              <p aria-live="polite" className={custom ? 'break-all text-indigo-300' : 'text-rose-300'}>
                {custom ? `${custom.width} ${mode === 'ratio' ? ':' : '×'} ${custom.height} → ${Number((custom.width / custom.height).toFixed(2))}:1` : a.invalidRange}
              </p>
            </section>
            <section>
              <h3 className="mb-2 font-semibold">{a.recentTitle}</h3>
              <div className="flex flex-wrap gap-2">
                {!history.length && <span className="text-neutral-400">{a.recentEmpty}</span>}
                {history.map(spec => {
                  const key = storyboardAspectKey(spec);
                  return <div key={key} className="flex max-w-full rounded-lg bg-neutral-800">
                    <button type="button" className="min-w-0 break-all px-3" onClick={() => apply(spec)}>{formatStoryboardAspectLabel(spec)}</button>
                    <button type="button" className="h-9 w-9 shrink-0 text-lg hover:text-rose-300" aria-label={a.removeRecent}
                      onClick={() => setHistory(removeStoryboardAspectHistory(key))}>×</button>
                  </div>;
                })}
              </div>
            </section>
            <fieldset className="space-y-2">
              <legend className="font-semibold">{a.fitModeTitle}</legend>
              {(['uniform', 'perCut'] as const).map(fit => (
                <label key={fit} className="flex items-center gap-2">
                  <input type="radio" name="storyboard-fit" value={fit} checked={(doc.pdfImageFitMode ?? 'uniform') === fit}
                    onChange={() => onChange({ ...doc, pdfImageFitMode: fit, updatedAt: Date.now() })} />
                  {fit === 'uniform' ? a.fitUniform : a.fitPerCut}
                </label>
              ))}
            </fieldset>
          </div>
          <figure className="text-center">
            <h3 className="mb-3 font-semibold">{a.previewTitle}</h3>
            <svg className="mx-auto w-full max-w-56 rounded bg-white" viewBox={`0 0 ${layout.pageWidth} ${layout.pageHeight}`}>
              {layout.columns.map(col => (
                <g key={col.key} stroke="#64748b" strokeWidth="4">
                  <rect x={col.x} y={layout.tableTop} width={col.width} height={layout.headRowH} fill="#334155" />
                  {Array.from({ length: layout.rowsPerPage }, (_, i) => (
                    <rect key={i} x={col.x} y={layout.tableTop + layout.headRowH + i * layout.rowH}
                      width={col.width} height={layout.rowH} fill={col.key === 'picture' ? '#a5b4fc' : '#f8fafc'} />
                  ))}
                </g>
              ))}
            </svg>
            <figcaption className="mt-3 text-xs text-neutral-300">
              {a.previewMeta.replace('{rows}', String(layout.rowsPerPage)).replace('{ratio}', Number(resolvedAspect.toFixed(2)) + ':1')}
            </figcaption>
          </figure>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-neutral-800 p-3">
          <button type="button" className={aspectControl} onClick={onClose}>{a.saveOnly}</button>
          <button type="button" data-testid="storyboard-pdf-confirm-export" disabled={exporting}
            className={aspectControl + ' !bg-indigo-600'} onClick={onExport}>{a.exportPdfNow}</button>
        </div>
      </div>
    </div>, document.body,
  );
}

export const StoryboardPanel: React.FC<StoryboardPanelProps> = ({
  open,
  doc,
  onChange,
  onClose,
  canvasTitle,
  canvasWidth, canvasHeight, onStartInteractiveCapture,
  onCaptureCanvas,
  pictureSource = null,
  onApplyToTimeline,
  onStartAudio,
  onStopAudio,
  hasAudioTracks = false,
  onNotify,
  shotLinks,
  onCreateShots,
  onConvertToShots,
  audioDurationFrames,
  onJumpToShot,
}) => {
  const { t } = useI18n();
  const sb = t.storyboard;
  const [pdfOpen, setPdfOpen] = useState(false);
  const activeSpec = doc.aspectSpec ?? STORYBOARD_ASPECT_PRESETS[0];
  const resolvedAspect = resolveStoryboardAspect(activeSpec, canvasWidth ?? pictureSource?.width, canvasHeight ?? pictureSource?.height);
  const aspectLabel = formatStoryboardAspectLabel(activeSpec, sb.aspect.canvasDefault);
  const thumbnailStyle = (cut: StoryboardCut) => {
    const ratio = cut.captureAspect && doc.pdfImageFitMode === 'perCut' ? cut.captureAspect : resolvedAspect;
    return { aspectRatio: String(ratio), maxWidth: 260 * ratio };
  };
  const imageClass = 'h-full w-full bg-white ' + (doc.pdfImageFitMode === 'perCut' ? 'object-contain' : 'object-cover');

  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [dockMode, setDockMode] = useState<DockMode>('float');
  const [sceneFilter, setSceneFilter] = useState<string>('ALL');
  const [colorFilter, setColorFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dragCutId, setDragCutId] = useState<string | null>(null);
  const [dragOverCutId, setDragOverCutId] = useState<string | null>(null);
  const [sketchCutId, setSketchCutId] = useState<string | null>(null);
  const [animaticOpen, setAnimaticOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [applyDialogOpen, setApplyDialogOpen] = useState(false);
  const [importSketches, setImportSketches] = useState(true);
  const [replaceMarkers, setReplaceMarkers] = useState(true);
  const [applying, setApplying] = useState(false);

  const scenes = useMemo(() => listStoryboardScenes(doc.cuts), [doc.cuts]);
  const timing = useMemo(() => computeStoryboardTiming(doc.cuts, doc.fps), [doc.cuts, doc.fps]);
  const timingById = useMemo(
    () => new Map(timing.entries.map((entry) => [entry.cut.id, entry])),
    [timing.entries],
  );
  const { pictures, settle } = useStoryboardPictures(open ? pictureSource : null, timing.entries, shotLinks ?? NO_LINKS);
  const pictureOf = (cut: StoryboardCut) => cut.thumbnailDataUrl || pictures[cut.id] || null;
  /** The storyboard with the automatic pictures filled in, for the preview and for files (never saved) */
  const illustrated = (made: Record<string, string>): StoryboardDocument => ({
    ...doc,
    cuts: doc.cuts.map((cut) => (cut.thumbnailDataUrl || !made[cut.id] ? cut : { ...cut, thumbnailDataUrl: made[cut.id] })),
  });
  const filteredCuts = useMemo(
    () =>
      filterStoryboardCuts(doc.cuts, {
        scene: sceneFilter,
        colorTag: colorFilter,
        query: searchQuery,
      }),
    [doc.cuts, sceneFilter, colorFilter, searchQuery],
  );
  const sketchCut = useMemo(
    () => (sketchCutId ? doc.cuts.find((c) => c.id === sketchCutId) ?? null : null),
    [doc.cuts, sketchCutId],
  );

  // Esc closes what is on top: a window of the storyboard first, then the storyboard (a docked one stays).
  // A sketch being drawn is left alone, and a text field only loses the focus.
  useEffect(() => {
    if (!open || dockMode !== 'float') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || sketchCutId || applying) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      const field = e.target instanceof HTMLElement && e.target.matches('input, textarea, select') ? e.target : null;
      if (field) field.blur();
      else if (applyDialogOpen) setApplyDialogOpen(false);
      else if (animaticOpen) setAnimaticOpen(false);
      else if (exportMenuOpen) setExportMenuOpen(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, dockMode, sketchCutId, applying, applyDialogOpen, animaticOpen, exportMenuOpen, onClose]);

  if (!open) return null;

  const summaryText = sb.totalSummary
    .replace('{cuts}', String(doc.cuts.length))
    .replace('{time}', timing.totalSecondsPlusFrames)
    .replace('{frames}', String(timing.totalFrames))
    .replace('{fps}', String(timing.fps));

  const handleAddCut = (atIndex?: number) => {
    const res = insertStoryboardCut(doc, {}, atIndex);
    onChange(res.doc);
  };

  const handleDuplicateCut = (cutId: string) => {
    const res = duplicateStoryboardCut(doc, cutId);
    onChange(res.doc);
  };

  const handleDeleteCut = (cutId: string) => {
    onChange(deleteStoryboardCut(doc, cutId));
  };

  const handlePatchCut = (cutId: string, patch: Partial<Omit<StoryboardCut, 'id'>>) => {
    onChange(updateStoryboardCut(doc, cutId, patch));
  };

  const handleMoveCut = (cutId: string, delta: -1 | 1) => {
    const idx = doc.cuts.findIndex((c) => c.id === cutId);
    if (idx < 0) return;
    const nextIdx = Math.max(0, Math.min(doc.cuts.length - 1, idx + delta));
    if (nextIdx === idx) return;
    onChange(reorderStoryboardCuts(doc, idx, nextIdx));
  };

  const handleDropOnCut = (targetCutId: string) => {
    if (!dragCutId || dragCutId === targetCutId) {
      setDragCutId(null);
      setDragOverCutId(null);
      return;
    }
    const fromIdx = doc.cuts.findIndex((c) => c.id === dragCutId);
    const toIdx = doc.cuts.findIndex((c) => c.id === targetCutId);
    if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
      onChange(reorderStoryboardCuts(doc, fromIdx, toIdx));
    }
    setDragCutId(null);
    setDragOverCutId(null);
  };

  const handleRenumber = () => {
    onChange(renumberStoryboardCuts(doc, 'C', 3));
    onNotify?.(sb.renumberDone);
  };

  const handleCaptureForCut = async (cutId: string) => {
    if (onStartInteractiveCapture) {
      const cut = doc.cuts.find(c => c.id === cutId);
      if (cut) onStartInteractiveCapture(cutId, cut.cutNumber, activeSpec);
      return;
    }
    if (!onCaptureCanvas) return;
    const dataUrl = await onCaptureCanvas();
    if (dataUrl) handlePatchCut(cutId, { thumbnailDataUrl: dataUrl, captureAspect: undefined });
  };

  const exportLabels = {
    documentTitle: doc.title || canvasTitle || sb.title,
    cutCol: sb.exportMenu.colCut,
    pictureCol: sb.exportMenu.colPicture,
    actionCol: sb.exportMenu.colAction,
    dialogueCol: sb.exportMenu.colDialogue,
    specialTechCol: sb.exportMenu.colSpecialTech,
    audioCol: sb.exportMenu.colAudio,
    timeCol: sb.exportMenu.colTime,
    pageLabel: sb.exportMenu.pageLabel,
    sfxPrefix: sb.exportMenu.sfxPrefix,
    musicPrefix: sb.exportMenu.musicPrefix,
    noImage: sb.noSketch,
  };

  const handleExportPng = async (mode: 'long' | 'paged') => {
    setExportMenuOpen(false);
    setExporting(true);
    try {
      const sheets = await renderStoryboardPngSheets(illustrated(await settle()), {
        mode,
        cutsPerPage: 5,
        baseName: canvasTitle || doc.title || 'storyboard',
        labels: exportLabels,
      });
      for (const sheet of sheets) {
        triggerBlobDownload(sheet.blob, sheet.filename);
      }
      onNotify?.(sb.exportMenu.exportedPng.replace('{count}', String(sheets.length)));
    } finally {
      setExporting(false);
    }
  };

  const handleExportCsv = () => {
    setExportMenuOpen(false);
    downloadStoryboardCsv(doc, canvasTitle || doc.title || 'storyboard');
    onNotify?.(sb.exportMenu.exportedCsv);
  };

  const handleExportHtml = async () => {
    setExportMenuOpen(false);
    downloadStoryboardPrintableHtml(illustrated(await settle()), canvasTitle || doc.title || 'storyboard', exportLabels);
    onNotify?.(sb.exportMenu.exportedHtml);
  };

  const handleExportPdf = async () => {
    setExportMenuOpen(false);
    setExporting(true);
    try {
      const blob = await renderStoryboardPdf(illustrated(await settle()), {
        labels: exportLabels,
        aspect: resolvedAspect,
        aspectLabel,
        fitMode: doc.pdfImageFitMode ?? 'uniform',
      });
      triggerBlobDownload(blob, `${sanitizeFileNameSegment(canvasTitle || doc.title || 'storyboard')}-storyboard.pdf`);
      onNotify?.(sb.exportMenu.exportedPdf);
    } catch (error) {
      console.warn('[Storyboard] PDF export failed:', error);
      onNotify?.(sb.exportMenu.pdfFailed);
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmApplyTimeline = async () => {
    if (!onApplyToTimeline || doc.cuts.length === 0) return;
    setApplying(true);
    try {
      await onApplyToTimeline(doc, { importSketches, replaceMarkers });
      setApplyDialogOpen(false);
      onNotify?.(
        sb.applyTimeline.applied
          .replace('{cuts}', String(doc.cuts.length))
          .replace('{frames}', String(timing.totalFrames)),
      );
    } finally {
      setApplying(false);
    }
  };

  const containerClass =
    dockMode === 'docked'
      ? 'fixed inset-y-12 right-0 z-[72] flex w-[min(640px,95vw)] flex-col border-l border-neutral-800 bg-neutral-950 shadow-2xl backdrop-blur-md'
      : 'fixed inset-0 z-[72] flex items-center justify-center bg-black/65 p-3 sm:p-5 backdrop-blur-xs';

  const panelClass =
    dockMode === 'docked'
      ? 'flex h-full w-full flex-col overflow-hidden'
      : 'atelier-modal flex h-[min(86dvh,840px)] w-full max-w-[1220px] flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 shadow-2xl';

  const renderDurationEditor = (cut: StoryboardCut) => {
    const secFrames = formatSecondsPlusFrames(cut.durationFrames, doc.fps);
    return (
      <div className="flex items-center gap-1.5">
        <NumericDraftInput integer
          min={1}
          max={6000}
          value={cut.durationFrames}
          aria-label={sb.durationFrames}
          onCommit={(durationFrames) => handlePatchCut(cut.id, { durationFrames })}
          className="atelier-field h-7 w-16 px-1.5 text-center font-mono text-xs"
        />
        <span className="text-[10px] text-neutral-500">f</span>
        <input
          type="text"
          key={`${cut.id}-${cut.durationFrames}-${doc.fps}`}
          defaultValue={secFrames}
          aria-label={sb.durationSecFrames}
          title={sb.durationSecFrames}
          onBlur={(e) => {
            const parsed = parseSecondsPlusFrames(e.target.value, doc.fps);
            if (parsed !== null && parsed !== cut.durationFrames) {
              handlePatchCut(cut.id, { durationFrames: parsed });
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
          className="atelier-field h-7 w-16 px-1.5 text-center font-mono text-xs text-indigo-300"
        />
      </div>
    );
  };

  const renderColorTagPicker = (cut: StoryboardCut) => (
    <div className="flex items-center gap-1">
      <button
        type="button"
        title={sb.noColor}
        onClick={() => handlePatchCut(cut.id, { colorTag: null })}
        className={`h-4 w-4 rounded-full border text-[9px] leading-none ${
          !cut.colorTag ? 'border-white bg-neutral-700 text-white' : 'border-neutral-700 bg-neutral-900 text-neutral-500'
        }`}
      >
        ×
      </button>
      {STORYBOARD_COLOR_TAGS.map((hex) => (
        <button
          key={hex}
          type="button"
          title={hex}
          onClick={() => handlePatchCut(cut.id, { colorTag: hex })}
          className={`h-4 w-4 rounded-full border transition ${
            cut.colorTag?.toUpperCase() === hex ? 'scale-110 border-white ring-1 ring-white/50' : 'border-neutral-800'
          }`}
          style={{ backgroundColor: hex }}
        />
      ))}
    </div>
  );

  return (
    <div
      data-testid="storyboard-panel"
      data-dock-mode={dockMode}
      data-view-mode={viewMode}
      className={containerClass}
      onMouseDown={(e) => {
        if (dockMode === 'float' && e.target === e.currentTarget) onClose();
      }}
    >
      {pdfOpen && <StoryboardPdfModal doc={doc} onChange={onChange} activeSpec={activeSpec}
        resolvedAspect={resolvedAspect} exporting={exporting} onClose={() => setPdfOpen(false)}
        onExport={() => { setPdfOpen(false); void handleExportPdf(); }} />}
      <div className={panelClass}>
        {/* Header Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900/80 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Film className="h-4 w-4 text-indigo-400" />
            <span>{sb.title}</span>
            <span
              data-testid="storyboard-summary"
              className="hidden rounded-md border border-neutral-800 bg-neutral-950 px-2 py-0.5 font-mono text-[11px] font-normal text-neutral-300 md:inline"
            >
              {summaryText}
            </span>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {/* FPS Selector */}
            <select
              aria-label="Storyboard FPS"
              value={doc.fps}
              onChange={(e) =>
                onChange({ ...doc, fps: clampStoryboardFps(Number(e.target.value), 24), updatedAt: Date.now() })
              }
              className="atelier-field h-7 px-2 font-mono text-xs"
            >
              {[8, 12, 15, 24, 30, 60].map((fpsVal) => (
                <option key={fpsVal} value={fpsVal}>
                  {fpsVal} fps
                </option>
              ))}
            </select>

            <button type="button" data-testid="storyboard-aspect-btn" title={sb.aspect.buttonLabel}
              aria-label={sb.aspect.buttonLabel + ' · ' + aspectLabel}
              className="max-w-full break-words rounded-full border border-indigo-500/50 bg-indigo-950 px-3 py-1.5 text-xs text-indigo-100"
              onClick={() => setPdfOpen(true)}>{aspectLabel}</button>

            {/* View Toggle */}
            <div className="inline-flex overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950">
              <button
                type="button"
                data-testid="storyboard-view-grid"
                onClick={() => setViewMode('grid')}
                className={`inline-flex h-7 items-center gap-1 px-2 text-xs ${
                  viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:text-white'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{sb.gridView}</span>
              </button>
              <button
                type="button"
                data-testid="storyboard-view-sheet"
                onClick={() => setViewMode('sheet')}
                className={`inline-flex h-7 items-center gap-1 px-2 text-xs ${
                  viewMode === 'sheet' ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:text-white'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{sb.sheetView}</span>
              </button>
            </div>

            {/* Dock / Pop-out Toggle */}
            <button
              type="button"
              data-testid="storyboard-dock-toggle"
              onClick={() => setDockMode((m) => (m === 'float' ? 'docked' : 'float'))}
              title={dockMode === 'float' ? sb.dockMode : sb.floatMode}
              className="atelier-btn !h-7 gap-1 px-2 text-xs"
            >
              {dockMode === 'float' ? <PanelRight className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span className="hidden lg:inline">{dockMode === 'float' ? sb.dockMode : sb.floatMode}</span>
            </button>

            <button
              type="button"
              data-testid="storyboard-add-cut"
              onClick={() => handleAddCut()}
              className="atelier-btn atelier-btn-primary !h-7 gap-1 px-2.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> {sb.addCut}
            </button>

            <button
              type="button"
              data-testid="storyboard-renumber-btn"
              onClick={handleRenumber}
              disabled={doc.cuts.length === 0}
              className="atelier-btn !h-7 gap-1 px-2 text-xs disabled:opacity-40"
            >
              <Hash className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{sb.renumberCuts}</span>
            </button>

            <button
              type="button"
              data-testid="storyboard-animatic-btn"
              onClick={() => setAnimaticOpen(true)}
              disabled={doc.cuts.length === 0}
              className="atelier-btn !h-7 gap-1 border-emerald-700/60 bg-emerald-950/50 px-2.5 text-xs text-emerald-200 hover:bg-emerald-900/60 disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{sb.animatic.open}</span>
            </button>

            <button
              type="button"
              data-testid="storyboard-to-shots"
              onClick={async () => {
                if (!onConvertToShots) return onCreateShots?.();
                onConvertToShots(planStoryboardToMultiShotProject(illustrated(await settle())));
              }}
              disabled={!doc.cuts.length || (!onConvertToShots && !onCreateShots) || doc.cuts.every(c => shotLinks?.[c.id])}
              title={t.shots.fromStoryboardHint}
              className="atelier-btn !h-7 gap-1 border-amber-700/60 bg-amber-950/40 px-2.5 text-xs text-amber-200 hover:bg-amber-900/60 disabled:opacity-40"
            >
              <Clapperboard className="h-3.5 w-3.5" />
              <span data-testid="storyboard-create-shots-btn" className="hidden sm:inline">
                {t.shots.fromStoryboard}
              </span>
            </button>

            {onApplyToTimeline && (
              <button
                type="button"
                data-testid="storyboard-apply-timeline-btn"
                onClick={() => setApplyDialogOpen(true)}
                disabled={doc.cuts.length === 0}
                className="atelier-btn !h-7 gap-1 border-indigo-600/60 bg-indigo-950/60 px-2.5 text-xs text-indigo-200 hover:bg-indigo-900/60 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{sb.applyTimeline.button}</span>
              </button>
            )}

            {/* Export Menu */}
            <div className="relative">
              <button
                type="button"
                data-testid="storyboard-export-menu-btn"
                disabled={exporting}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="atelier-btn !h-7 gap-1 px-2 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{sb.exportMenu.button}</span>
              </button>
              {exportMenuOpen && (
                <div
                  data-testid="storyboard-export-menu"
                  className="absolute right-0 top-8 z-30 w-56 rounded-lg border border-neutral-800 bg-neutral-900 p-1 text-xs shadow-2xl"
                >
                  <button
                    type="button"
                    data-testid="storyboard-export-pdf"
                    onClick={() => { setExportMenuOpen(false); setPdfOpen(true); }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                  >
                    {sb.exportMenu.pdf}
                  </button>
                  <button
                    type="button"
                    data-testid="storyboard-export-long-png"
                    onClick={() => void handleExportPng('long')}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                  >
                    {sb.exportMenu.longPng}
                  </button>
                  <button
                    type="button"
                    data-testid="storyboard-export-paged-png"
                    onClick={() => void handleExportPng('paged')}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                  >
                    {sb.exportMenu.pagedPng}
                  </button>
                  <div className="my-1 border-t border-neutral-800" />
                  <button
                    type="button"
                    data-testid="storyboard-export-html"
                    onClick={() => void handleExportHtml()}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                  >
                    {sb.exportMenu.htmlFile}
                  </button>
                  <button
                    type="button"
                    data-testid="storyboard-export-csv"
                    onClick={handleExportCsv}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                  >
                    {sb.exportMenu.csvSheet}
                  </button>
                  <div className="my-1 border-t border-neutral-800" />
                  <button
                    type="button"
                    data-testid="storyboard-export-srt"
                    onClick={() => {
                      const cues = buildSubtitlesFromStoryboard(doc);
                      const blob = new Blob(['\uFEFF' + formatSrt(cues, doc.fps)], { type: 'application/x-subrip;charset=utf-8' });
                      triggerBlobDownload(blob, `${sanitizeFileNameSegment(canvasTitle || doc.title || 'storyboard')}.srt`);
                      setExportMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sky-200 hover:bg-neutral-800"
                  >
                    {t.animation.subtitleExportSrt}
                  </button>
                  <button
                    type="button"
                    data-testid="storyboard-export-vtt"
                    onClick={() => {
                      const cues = buildSubtitlesFromStoryboard(doc);
                      const blob = new Blob(['\uFEFF' + formatVtt(cues, doc.fps)], { type: 'text/vtt;charset=utf-8' });
                      triggerBlobDownload(blob, `${sanitizeFileNameSegment(canvasTitle || doc.title || 'storyboard')}.vtt`);
                      setExportMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sky-200 hover:bg-neutral-800"
                  >
                    {t.animation.subtitleExportVtt}
                  </button>
                  <label className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-emerald-200 hover:bg-neutral-800">
                    <span>{t.animation.subtitleImport}</span>
                    <input
                      type="file"
                      accept=".srt,.vtt,text/plain,text/vtt"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        const text = await file.text();
                        const cues = parseSubtitleContent(text, doc.fps, file.name);
                        if (cues.length > 0) {
                          onChange(applySubtitlesToStoryboard(doc, cues));
                          onNotify?.(t.animation.subtitleSyncedStoryboard);
                        }
                        setExportMenuOpen(false);
                      }}
                    />
                  </label>
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="storyboard-close-btn"
              onClick={onClose}
              className="atelier-icon-btn h-7 w-7"
              aria-label={t.common.close}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {!animaticOpen && doc.cuts.length > 0 && (
          <AnimaticBar doc={doc} pictureOf={pictureOf} audioDurationFrames={audioDurationFrames}
            hasAudioTracks={hasAudioTracks} onStartAudio={onStartAudio} onStopAudio={onStopAudio} />
        )}
        {/* Filter Bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-800/80 bg-neutral-950 px-4 py-2 text-xs">
          <label className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
            <input
              type="search"
              data-testid="storyboard-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={sb.searchPlaceholder}
              className="atelier-field h-7 w-full pl-8 pr-2 text-xs"
            />
          </label>
          <select
            data-testid="storyboard-scene-filter"
            value={sceneFilter}
            onChange={(e) => setSceneFilter(e.target.value)}
            className="atelier-field h-7 px-2 text-xs"
          >
            <option value="ALL">{sb.allScenes}</option>
            {scenes.map((scene) => (
              <option key={scene} value={scene}>
                {scene}
              </option>
            ))}
          </select>
          <select
            data-testid="storyboard-color-filter"
            value={colorFilter}
            onChange={(e) => setColorFilter(e.target.value)}
            className="atelier-field h-7 px-2 text-xs"
          >
            <option value="ALL">{sb.allColors}</option>
            {STORYBOARD_COLOR_TAGS.map((hex) => (
              <option key={hex} value={hex}>
                {hex}
              </option>
            ))}
          </select>
        </div>

        {/* Main Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {doc.cuts.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <Film className="h-10 w-10 text-neutral-700" />
              <div className="text-sm font-semibold text-neutral-200">{sb.emptyTitle}</div>
              <p className="max-w-md text-xs leading-relaxed text-neutral-400">{sb.emptyHint}</p>
              <button
                type="button"
                onClick={() => handleAddCut()}
                className="atelier-btn atelier-btn-primary !h-8 gap-1.5 px-3 text-xs"
              >
                <Plus className="h-3.5 w-3.5" /> {sb.addCut}
              </button>
            </div>
          ) : viewMode === 'grid' ? (
            <div
              data-testid="storyboard-grid-list"
              className={`grid gap-3 ${dockMode === 'docked' ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'}`}
            >
              {filteredCuts.map((cut) => {
                const entry = timingById.get(cut.id);
                const actualIndex = doc.cuts.findIndex((c) => c.id === cut.id);
                const isDragTarget = dragOverCutId === cut.id && dragCutId !== cut.id;
                return (
                  <article
                    key={cut.id}
                    data-testid={`storyboard-cut-card-${cut.cutNumber}`}
                    draggable
                    onDragStart={() => setDragCutId(cut.id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverCutId(cut.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverCutId === cut.id) setDragOverCutId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnCut(cut.id);
                    }}
                    onDragEnd={() => {
                      setDragCutId(null);
                      setDragOverCutId(null);
                    }}
                    className={`flex flex-col gap-2.5 rounded-xl border bg-neutral-900/70 p-3 transition ${
                      isDragTarget ? 'border-indigo-400 ring-2 ring-indigo-500/40' : 'border-neutral-800 hover:border-neutral-700'
                    }`}
                    style={cut.colorTag ? { borderLeftWidth: 4, borderLeftColor: cut.colorTag } : undefined}
                  >
                    {/* Card top row */}
                    <div className="flex items-center gap-1.5">
                      <span
                        title={sb.dragToReorder}
                        className="cursor-grab text-neutral-500 hover:text-neutral-300"
                      >
                        <GripVertical className="h-4 w-4" />
                      </span>
                      <input
                        type="text"
                        value={cut.cutNumber}
                        aria-label={sb.cutNumber}
                        onChange={(e) => handlePatchCut(cut.id, { cutNumber: e.target.value })}
                        className="atelier-field h-7 w-20 px-1.5 font-mono text-xs font-bold text-white"
                      />
                      <input
                        type="text"
                        value={cut.sceneNumber}
                        aria-label={sb.sceneNumber}
                        onChange={(e) => handlePatchCut(cut.id, { sceneNumber: e.target.value })}
                        className="atelier-field h-7 w-16 px-1.5 font-mono text-xs text-neutral-300"
                      />
                      <span className="ml-auto font-mono text-[11px] text-neutral-400">
                        F{(entry?.startFrame ?? 0) + 1}–{entry?.endFrame ?? cut.durationFrames}
                      </span>
                      <button
                        type="button"
                        title={sb.moveUp}
                        disabled={actualIndex <= 0}
                        onClick={() => handleMoveCut(cut.id, -1)}
                        className="atelier-icon-btn h-6 w-6 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title={sb.moveDown}
                        disabled={actualIndex < 0 || actualIndex >= doc.cuts.length - 1}
                        onClick={() => handleMoveCut(cut.id, 1)}
                        className="atelier-icon-btn h-6 w-6 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>

                    {/* Thumbnail preview & sketch actions */}
                    <div>
                      <div style={thumbnailStyle(cut)} className="mx-auto max-h-[260px] w-full overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950">
                        {pictureOf(cut) ? (
                          <img
                            src={pictureOf(cut)!}
                            alt={cut.cutNumber}
                            data-testid={`storyboard-picture-${cut.cutNumber}`}
                            data-auto={cut.thumbnailDataUrl ? undefined : 'true'}
                            title={cut.thumbnailDataUrl ? undefined : sb.autoPicture}
                            className={imageClass}
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center text-xs text-neutral-500">
                            {sb.noSketch}
                          </div>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
                        {shotLinks?.[cut.id] && onJumpToShot && (
                          <button
                            type="button"
                            data-testid={`storyboard-goto-shot-${cut.cutNumber}`}
                            onClick={() => onJumpToShot(shotLinks[cut.id])}
                            className="mr-auto inline-flex items-center gap-1 rounded bg-amber-600/90 px-2 py-1 text-[11px] text-white hover:bg-amber-500"
                          >
                            <Clapperboard className="h-3 w-3" /> {t.shots.gotoShot}
                          </button>
                        )}
                        {(onCaptureCanvas || onStartInteractiveCapture) && (
                          <button
                            type="button"
                            data-testid={`storyboard-capture-${cut.cutNumber}`}
                            onClick={() => void handleCaptureForCut(cut.id)}
                            className="inline-flex items-center gap-1 rounded bg-black/75 px-2 py-1 text-[11px] text-white hover:bg-indigo-600"
                          >
                            <Camera className="h-3 w-3" /> {sb.captureCanvas}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`storyboard-sketch-${cut.cutNumber}`}
                          onClick={() => setSketchCutId(cut.id)}
                          className="inline-flex items-center gap-1 rounded bg-black/75 px-2 py-1 text-[11px] text-white hover:bg-indigo-600"
                        >
                          <Brush className="h-3 w-3" /> {sb.openSketchPad}
                        </button>
                        {cut.thumbnailDataUrl && (
                          <button
                            type="button"
                            onClick={() => handlePatchCut(cut.id, { thumbnailDataUrl: null, captureAspect: undefined })}
                            title={sb.clearThumbnail}
                            className="inline-flex items-center rounded bg-black/75 p-1 text-neutral-300 hover:bg-rose-600 hover:text-white"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Title + Duration */}
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={cut.title}
                        placeholder={sb.cutTitlePlaceholder}
                        onChange={(e) => handlePatchCut(cut.id, { title: e.target.value })}
                        className="atelier-field h-7 min-w-[120px] flex-1 px-2 text-xs"
                      />
                      {renderDurationEditor(cut)}
                    </div>

                    {/* Camera Hint + Color Tag */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <select
                          value={cut.cameraHint}
                          onChange={(e) =>
                            handlePatchCut(cut.id, { cameraHint: e.target.value as StoryboardCameraHint })
                          }
                          className="atelier-field h-7 px-2 text-[11px]"
                        >
                          {STORYBOARD_CAMERA_HINTS.map((hint) => (
                            <option key={hint} value={hint}>
                              {sb.cameraHints[hint]}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={cut.cameraDetail ?? ''}
                          placeholder={sb.cameraDetailPlaceholder}
                          onChange={(e) => handlePatchCut(cut.id, { cameraDetail: e.target.value })}
                          className="atelier-field h-7 w-28 px-2 text-[11px]"
                        />
                      </div>
                      {renderColorTagPicker(cut)}
                    </div>

                    {/* Notes */}
                    <div className="space-y-1.5 text-xs">
                      <textarea
                        rows={2}
                        value={cut.actionNotes}
                        placeholder={sb.actionPlaceholder}
                        onChange={(e) => handlePatchCut(cut.id, { actionNotes: e.target.value })}
                        className="atelier-field w-full resize-none px-2 py-1.5 text-xs"
                      />
                      <textarea
                        rows={2}
                        data-testid={`storyboard-tech-${cut.cutNumber}`}
                        value={cut.specialTechNotes ?? ''}
                        aria-label={sb.specialTechNotes}
                        placeholder={sb.specialTechPlaceholder}
                        onChange={(e) => handlePatchCut(cut.id, { specialTechNotes: e.target.value })}
                        className="atelier-field w-full resize-none px-2 py-1.5 text-xs"
                      />
                      <textarea
                        rows={2}
                        value={cut.dialogue}
                        placeholder={sb.dialoguePlaceholder}
                        onChange={(e) => handlePatchCut(cut.id, { dialogue: e.target.value })}
                        className="atelier-field w-full resize-none px-2 py-1.5 text-xs"
                      />
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        <div className="space-y-0.5">
                          <label className="block text-[10px] font-medium text-neutral-400">{sb.sfxNotes}</label>
                          <textarea
                            rows={2}
                            value={cut.sfxNotes}
                            placeholder={sb.sfxPlaceholder}
                            onChange={(e) => handlePatchCut(cut.id, { sfxNotes: e.target.value })}
                            className="atelier-field w-full resize-none px-2 py-1.5 text-xs"
                          />
                        </div>
                        <div className="space-y-0.5">
                          <label className="block text-[10px] font-medium text-teal-400">{sb.musicNotes}</label>
                          <textarea
                            rows={2}
                            data-testid={`storyboard-music-${cut.cutNumber}`}
                            value={cut.musicNotes ?? ''}
                            placeholder={sb.musicPlaceholder}
                            onChange={(e) => handlePatchCut(cut.id, { musicNotes: e.target.value })}
                            className="atelier-field w-full resize-none px-2 py-1.5 text-xs"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Footer actions */}
                    <div className="flex items-center justify-end gap-1 border-t border-neutral-800/80 pt-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => handleAddCut(actualIndex + 1)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-neutral-300 hover:bg-neutral-800"
                      >
                        <Plus className="h-3 w-3" /> {sb.insertAfter}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDuplicateCut(cut.id)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-neutral-300 hover:bg-neutral-800"
                      >
                        <Copy className="h-3 w-3" /> {sb.duplicateCut}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCut(cut.id)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-400 hover:bg-rose-950/60"
                      >
                        <Trash2 className="h-3 w-3" /> {sb.deleteCut}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            /* Japanese Vertical Storyboard Table View */
            <div data-testid="storyboard-sheet-table" className="overflow-x-auto rounded-lg border border-neutral-800">
              <table className="w-full min-w-[1040px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-neutral-800 bg-neutral-900 text-left text-[11px] font-semibold text-neutral-300">
                    <th className="w-[110px] border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colCut}</th>
                    <th className="w-[210px] border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colPicture}</th>
                    <th className="border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colAction}</th>
                    <th className="w-[170px] border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colDialogue}</th>
                    <th className="w-[160px] border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colSpecialTech}</th>
                    <th className="w-[180px] border-r border-neutral-800 px-2.5 py-2">{sb.exportMenu.colAudio}</th>
                    <th className="w-[125px] px-2.5 py-2">{sb.exportMenu.colTime}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCuts.map((cut) => {
                    const entry = timingById.get(cut.id);
                    const actualIndex = doc.cuts.findIndex((c) => c.id === cut.id);
                    const isDragTarget = dragOverCutId === cut.id && dragCutId !== cut.id;
                    return (
                      <tr
                        key={cut.id}
                        data-testid={`storyboard-sheet-row-${cut.cutNumber}`}
                        draggable
                        onDragStart={() => setDragCutId(cut.id)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOverCutId(cut.id);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropOnCut(cut.id);
                        }}
                        onDragEnd={() => {
                          setDragCutId(null);
                          setDragOverCutId(null);
                        }}
                        className={`border-b border-neutral-800 align-top ${
                          isDragTarget ? 'bg-indigo-950/50' : 'bg-neutral-950 hover:bg-neutral-900/50'
                        }`}
                      >
                        <td
                          className="border-r border-neutral-800 p-2"
                          style={cut.colorTag ? { borderLeft: `4px solid ${cut.colorTag}` } : undefined}
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1">
                              <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-neutral-500" />
                              <input
                                type="text"
                                value={cut.cutNumber}
                                onChange={(e) => handlePatchCut(cut.id, { cutNumber: e.target.value })}
                                className="atelier-field h-6 w-full px-1.5 font-mono text-xs font-bold"
                              />
                            </div>
                            <input
                              type="text"
                              value={cut.sceneNumber}
                              onChange={(e) => handlePatchCut(cut.id, { sceneNumber: e.target.value })}
                              className="atelier-field h-6 w-full px-1.5 font-mono text-[11px]"
                            />
                            <input
                              type="text"
                              value={cut.title}
                              placeholder={sb.cutTitle}
                              onChange={(e) => handlePatchCut(cut.id, { title: e.target.value })}
                              className="atelier-field h-6 w-full px-1.5 text-[11px]"
                            />
                            <div className="flex flex-wrap gap-1 pt-1">
                              <button
                                type="button"
                                title={sb.insertAfter}
                                onClick={() => handleAddCut(actualIndex + 1)}
                                className="atelier-icon-btn h-6 w-6"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                title={sb.duplicateCut}
                                onClick={() => handleDuplicateCut(cut.id)}
                                className="atelier-icon-btn h-6 w-6"
                              >
                                <Copy className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                title={sb.deleteCut}
                                onClick={() => handleDeleteCut(cut.id)}
                                className="atelier-icon-btn h-6 w-6 text-rose-400"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="border-r border-neutral-800 p-2">
                          <div className="space-y-1.5">
                            <div style={thumbnailStyle(cut)} className="mx-auto max-h-[260px] w-full overflow-hidden rounded border border-neutral-800 bg-neutral-900">
                              {pictureOf(cut) ? (
                                <img
                                  src={pictureOf(cut)!}
                                  alt={cut.cutNumber}
                                  title={cut.thumbnailDataUrl ? undefined : sb.autoPicture}
                                  className={imageClass}
                                />
                              ) : (
                                <div className="flex h-full items-center justify-center text-[11px] text-neutral-500">
                                  {sb.noSketch}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              {(onCaptureCanvas || onStartInteractiveCapture) && (
                                <button
                                  type="button"
                                  onClick={() => void handleCaptureForCut(cut.id)}
                                  className="atelier-btn !h-6 flex-1 px-1.5 text-[11px]"
                                >
                                  <Camera className="h-3 w-3" /> {sb.captureCanvas}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setSketchCutId(cut.id)}
                                className="atelier-btn !h-6 flex-1 px-1.5 text-[11px]"
                              >
                                <Brush className="h-3 w-3" /> {sb.openSketchPad}
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="border-r border-neutral-800 p-2">
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <select
                                value={cut.cameraHint}
                                onChange={(e) =>
                                  handlePatchCut(cut.id, { cameraHint: e.target.value as StoryboardCameraHint })
                                }
                                className="atelier-field h-6 px-1.5 text-[11px]"
                              >
                                {STORYBOARD_CAMERA_HINTS.map((hint) => (
                                  <option key={hint} value={hint}>
                                    {sb.cameraHints[hint]}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                value={cut.cameraDetail ?? ''}
                                placeholder={sb.cameraDetailPlaceholder}
                                onChange={(e) => handlePatchCut(cut.id, { cameraDetail: e.target.value })}
                                className="atelier-field h-6 flex-1 px-1.5 text-[11px]"
                              />
                            </div>
                            <textarea
                              rows={4}
                              value={cut.actionNotes}
                              placeholder={sb.actionPlaceholder}
                              onChange={(e) => handlePatchCut(cut.id, { actionNotes: e.target.value })}
                              className="atelier-field w-full resize-none px-2 py-1 text-xs"
                            />
                          </div>
                        </td>
                        <td className="border-r border-neutral-800 p-2">
                          <textarea
                            rows={4}
                            value={cut.dialogue}
                            placeholder={sb.dialoguePlaceholder}
                            onChange={(e) => handlePatchCut(cut.id, { dialogue: e.target.value })}
                            className="atelier-field w-full resize-none px-2 py-1 text-xs"
                          />
                        </td>
                        <td className="border-r border-neutral-800 p-2">
                          <textarea
                            rows={4}
                            value={cut.specialTechNotes ?? ''}
                            aria-label={sb.specialTechNotes}
                            placeholder={sb.specialTechPlaceholder}
                            onChange={(e) => handlePatchCut(cut.id, { specialTechNotes: e.target.value })}
                            className="atelier-field w-full resize-none px-2 py-1 text-xs"
                          />
                        </td>
                        <td className="border-r border-neutral-800 p-2">
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={cut.sfxNotes}
                              aria-label={sb.sfxNotes}
                              placeholder={`${sb.exportMenu.sfxPrefix}: ${sb.sfxPlaceholder}`}
                              onChange={(e) => handlePatchCut(cut.id, { sfxNotes: e.target.value })}
                              className="atelier-field h-7 w-full px-2 text-xs"
                            />
                            <input
                              type="text"
                              value={cut.musicNotes ?? ''}
                              aria-label={sb.musicNotes}
                              placeholder={`${sb.exportMenu.musicPrefix}: ${sb.musicPlaceholder}`}
                              onChange={(e) => handlePatchCut(cut.id, { musicNotes: e.target.value })}
                              className="atelier-field h-7 w-full px-2 text-xs"
                            />
                          </div>
                        </td>
                        <td className="p-2">
                          <div className="space-y-2">
                            {renderDurationEditor(cut)}
                            <div className="font-mono text-[11px] text-neutral-400">
                              F{(entry?.startFrame ?? 0) + 1}–{entry?.endFrame ?? cut.durationFrames}
                            </div>
                            {renderColorTagPicker(cut)}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Mini Sketch Pad Modal */}
      {sketchCut && (
        <StoryboardMiniSketchModal
          cut={sketchCut}
          onCaptureCanvas={onCaptureCanvas}
          onSave={(dataUrl) => handlePatchCut(sketchCut.id, { thumbnailDataUrl: dataUrl, captureAspect: undefined })}
          onClose={() => setSketchCutId(null)}
        />
      )}

      {/* Animatic Preview Modal */}
      {animaticOpen && (
        <StoryboardAnimaticModal
          doc={illustrated(pictures)}
          onStartAudio={onStartAudio}
          onStopAudio={onStopAudio}
          hasAudioTracks={hasAudioTracks}
          onClose={() => setAnimaticOpen(false)}
        />
      )}

      {/* Apply to Timeline Confirm Dialog */}
      {applyDialogOpen && (
        <div
          data-testid="storyboard-apply-dialog"
          className="fixed inset-0 z-[96] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !applying) setApplyDialogOpen(false);
          }}
        >
          <div className="atelier-modal w-full max-w-md rounded-xl border border-neutral-800 bg-neutral-950 p-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-white">{sb.applyTimeline.title}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-300">{sb.applyTimeline.desc}</p>
            <div className="mt-3 space-y-2 text-xs text-neutral-200">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={importSketches}
                  onChange={(e) => setImportSketches(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>{sb.applyTimeline.importSketches}</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={replaceMarkers}
                  onChange={(e) => setReplaceMarkers(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>{sb.applyTimeline.replaceMarkers}</span>
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={applying}
                onClick={() => setApplyDialogOpen(false)}
                className="atelier-btn !h-8 text-xs"
              >
                {sb.applyTimeline.cancel}
              </button>
              <button
                type="button"
                data-testid="storyboard-apply-confirm"
                disabled={applying}
                onClick={() => void handleConfirmApplyTimeline()}
                className="atelier-btn atelier-btn-primary !h-8 text-xs"
              >
                {sb.applyTimeline.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
