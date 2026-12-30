import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Download, Hash, TableProperties, X } from 'lucide-react';
import {
  formatAudioCueBadge,
  type CelMark,
  type LayerModel,
  type TimelineLabel,
} from '@atelier/shared';
import type { useTimelineClipOps } from './workspace/useTimelineClipOps';
import { useI18n } from '../context/I18nContext';
import {
  type AnimationTrack,
  folderCelsOf, entryIndexAt, MAX_TIMELINE_FRAMES,
  buildXSheetCsv,
  buildXSheetRows,
} from '../engine/AnimationEngine';
import { triggerBlobDownload } from '../engine/storyboardExport';
import { sanitizeFileNameSegment } from '../engine/animationExport';
import { exportTracksToXdts } from '../engine/xdtsCodec';

const FULL_WIDTH = 460;
/** Below this window width the full drawer would reach over the canvas */
const ROOMY_WIDTH = 1600;

/** On a computer the drawer lies over the right panels: below the bars at the top, and in a small window no wider than they are */
function useDrawerPlace(open: boolean): React.CSSProperties | undefined {
  const [place, setPlace] = useState<React.CSSProperties>();
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const docks = [...document.querySelectorAll('[data-dock-side="right"]')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      const center = document.querySelector('[data-dock-center]')?.getBoundingClientRect();
      if (!docks.length || !center) return setPlace(undefined);
      const beside = window.innerWidth - Math.min(...docks.map((r) => r.left));
      setPlace({ top: center.top, bottom: Math.max(0, window.innerHeight - center.bottom), width: window.innerWidth >= ROOMY_WIDTH ? Math.max(FULL_WIDTH, beside) : Math.max(300, beside) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);
  return place;
}

export interface XSheetDrawerProps {
  layers: LayerModel[];
  workflow: ReturnType<typeof useTimelineClipOps>['celWorkflow'];
  open: boolean;
  onClose: () => void;
  tracks: AnimationTrack[];
  audioLayers?: LayerModel[];
  activeFolderId: string | null;
  currentFrame: number;
  totalFrames: number;
  fps: number;
  labels?: TimelineLabel[];
  editableEntryIds: Set<string>;
  onSelectCell: (folderId: string, frame: number) => void;
  onGoToFrame?: (frame: number) => void;
  onUpdateCelMeta: (entryId: string, patch: { mark?: CelMark | null; note?: string | null }) => void;
  onRenameInOrder: (folderId: string) => void;
  canvasTitle?: string;
}

export const XSheetDrawer: React.FC<XSheetDrawerProps> = ({
  open, layers, workflow,
  onClose,
  tracks,
  audioLayers,
  activeFolderId,
  currentFrame,
  totalFrames,
  fps,
  labels,
  editableEntryIds,
  onSelectCell,
  onGoToFrame,
  onUpdateCelMeta,
  onRenameInOrder,
  canvasTitle,
}) => {
  const { t } = useI18n();
  const place = useDrawerPlace(open);
  const xs = t.xsheet;
  const activeRowRef = useRef<HTMLTableRowElement | null>(null);

  const [spot, setSpot] = useState<{ folderId: string; frame: number } | null>(null);
  const effectiveTotal = Math.max(1, totalFrames);
  const visibleRows = Math.max(effectiveTotal, (spot?.frame ?? 0) + 1);
  const rows = useMemo(
    () => buildXSheetRows(tracks, visibleRows, fps, labels),
    [tracks, visibleRows, fps, labels],
  );

  const audioCuesByFrame = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!audioLayers?.length) return map;
    for (const layer of audioLayers) {
      const cues = layer.meta?.audio?.cueMarkers;
      if (!cues?.length) continue;
      for (const cue of cues) {
        const badge = formatAudioCueBadge(cue);
        if (!badge) continue;
        const list = map.get(cue.frame) ?? [];
        list.push(badge);
        map.set(cue.frame, list);
      }
    }
    return map;
  }, [audioLayers]);
  const showAudioCueCol = Boolean(audioLayers && audioLayers.length > 0);

  useEffect(() => {
    if (!open) return;
    activeRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, currentFrame]);

  useEffect(() => {
    if (spot && !tracks.some(track => track.folderId === spot.folderId)) setSpot(null);
  }, [spot, tracks]);
  const [draft, setDraft] = useState('');
  const [picked, setPicked] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const entries = tracks.find(track => track.folderId === spot?.folderId)?.entries ?? [];
  const entry = spot && entries[entryIndexAt(entries, spot.frame)];
  const pool = spot ? folderCelsOf(layers, spot.folderId) : [];
  const target = pool.find(c => c.id === picked) ?? pool[0];
  const choose = (folderId: string, frame: number) => {
    if (pending) return;
    setDraft('');
    setInvalid(false);
    setPicked('');
    setSpot({ folderId, frame });
    onSelectCell(folderId, frame);
  };
  useLayoutEffect(() => {
    if (spot && !pending) input.current?.focus({ preventScroll: true });
  }, [spot, pending]);
  const edit = async (action: 'type' | 'assign' | 'duplicate' | 'blank' | 'unassign') => {
    if (!spot || pending) return;
    const { folderId, frame } = spot;
    const matches = pool.filter(c => c.label === draft.trim());
    if (action === 'type' && matches.length !== 1) {
      setInvalid(true);
      input.current?.select();
      return;
    }
    setPending(true);
    try {
      if (action === 'type') {
        if (await workflow.specifyCelAtFrame(folderId, matches[0].id, frame)) {
          const next = Math.min(MAX_TIMELINE_FRAMES - 1, frame + 1);
          setDraft('');
          setSpot({ folderId, frame: next });
          onSelectCell(folderId, next);
        }
        return;
      }
      if (action === 'assign' && target) await workflow.specifyCelAtFrame(folderId, target.id, frame);
      if (action === 'duplicate' && target) await workflow.duplicateSpecificCelToFrame(folderId, target.id, frame);
      if (action === 'blank') await workflow.insertBlankAtFrame(folderId, frame);
      if (action === 'unassign' && entry) await workflow.unassignCelEntry(folderId, entry.id);
      setSpot(null);
    } finally { setPending(false); }
  };

  if (!open) return null;

  const handleExportCsv = () => {
    const csv = buildXSheetCsv(tracks, effectiveTotal, fps, labels, true);
    const safeBase = (canvasTitle || 'xsheet').replace(/[\\/:*?"<>|]/g, '_').trim() || 'xsheet';
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${safeBase}-xsheet.csv`);
  };

  const handleExportXdts = () => {
    const name = canvasTitle?.trim() || 'xsheet';
    const safeBase = sanitizeFileNameSegment(name) || 'xsheet';
    const xdts = exportTracksToXdts(tracks, effectiveTotal, { name });
    triggerBlobDownload(new Blob([xdts], { type: 'application/json;charset=utf-8' }), `${safeBase}.xdts`);
  };

  const cycleMark = (entryId: string, current?: CelMark) => {
    if (!editableEntryIds.has(entryId)) return;
    const next: CelMark | null = !current ? 'key' : current === 'key' ? 'inbetween' : null;
    onUpdateCelMeta(entryId, { mark: next });
  };

  return (
    <aside
      data-testid="xsheet-drawer"
      style={place}
      className="fixed inset-y-12 right-0 z-[68] flex w-[min(460px,94vw)] flex-col border-l border-neutral-800 bg-neutral-950 shadow-2xl backdrop-blur-md"
    >
      {spot && <fieldset data-testid="xsheet-cell-menu" disabled={pending} className="order-1 flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-t border-neutral-700 bg-neutral-900 p-2 text-xs text-white [&_button]:min-h-8 [&_button]:rounded [&_button]:bg-neutral-800 [&_button]:px-2 [&_button:disabled]:opacity-40"
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Escape' && !pending) setSpot(null);
        }}>
        <span className="font-mono">{spot.frame + 1}</span>
        <input ref={input} data-testid="xsheet-cel-name" className="min-w-0 flex-1 rounded bg-black p-2" value={draft}
          autoComplete="off" aria-label={t.celStudio.name} placeholder={t.celStudio.name} aria-invalid={invalid}
          onChange={e => { setDraft(e.target.value); setInvalid(false); }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) {
              e.preventDefault();
              void edit('type');
            }
          }} />
        <button onClick={() => setSpot(null)} aria-label={t.common.close}>×</button>
        {invalid && <span role="alert" className="w-full text-amber-300">{t.celStudio.missing}</span>}
        <select className="w-full rounded bg-neutral-800 p-2" aria-label={t.celWorkflow.specify}
          value={target?.id ?? ''} onChange={e => setPicked(e.target.value)}>
          {pool.map(cel => <option key={cel.id} value={cel.id}>{cel.label}</option>)}
        </select>
        <button disabled={!target} onClick={() => void edit('assign')}>{t.celWorkflow.specify}</button>
        <button disabled={!target} onClick={() => void edit('duplicate')}>{t.celWorkflow.duplicate}</button>
        <button onClick={() => void edit('blank')}>× {t.animation.blankFrame}</button>
        <button disabled={!entry || !editableEntryIds.has(entry.id)} onClick={() => void edit('unassign')}>{t.celWorkflow.unassign}</button>
      </fieldset>}
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-neutral-800 bg-neutral-900/90 px-3 py-2">
        <div className="flex items-center gap-2 whitespace-nowrap text-xs font-semibold text-white">
          <TableProperties className="h-4 w-4 shrink-0 text-indigo-400" />
          <span>{xs.title}</span>
          <span className="rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-300">
            {fps} fps
          </span>
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap">
          {activeFolderId && (
            <button
              type="button"
              data-testid="xsheet-renumber-btn"
              onClick={() => onRenameInOrder(activeFolderId)}
              title={xs.renumberCels}
              className="atelier-btn !h-7 min-w-0 !shrink gap-1 px-2 text-[11px]"
            >
              <Hash className="h-3 w-3" />
              <span className="hidden truncate sm:inline">{xs.renumberCels}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="xsheet-export-csv-btn"
            onClick={handleExportCsv}
            disabled={tracks.length === 0}
            title={xs.exportCsv}
            className="atelier-btn !h-7 gap-1 px-2 text-[11px] disabled:opacity-40"
          >
            <Download className="h-3 w-3" />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <button
            type="button"
            data-testid="xsheet-export-xdts-btn"
            onClick={handleExportXdts}
            disabled={tracks.length === 0}
            title={xs.exportXdts}
            className="atelier-btn !h-7 gap-1 px-2 text-[11px] disabled:opacity-40"
          >
            <Download className="h-3 w-3" />
            <span>XDTS</span>
          </button>
          <button
            type="button"
            data-testid="xsheet-close-btn"
            onClick={onClose}
            className="atelier-icon-btn h-7 w-7 shrink-0"
            aria-label={t.common.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Table Body */}
      <div className="min-h-0 flex-1 overflow-auto">
        {tracks.length === 0 ? (
          <div className="p-8 text-center text-xs text-neutral-400">{xs.emptyTracks}</div>
        ) : (
          <table className="w-full border-collapse font-mono text-[11px]">
            <thead className="sticky top-0 z-10 bg-neutral-900 text-neutral-300 shadow-xs">
              <tr className="border-b border-neutral-700">
                <th className="w-10 border-r border-neutral-800 px-1.5 py-1.5 text-right">{xs.frameCol}</th>
                <th className="w-12 border-r border-neutral-800 px-1.5 py-1.5 text-center">{xs.timeCol}</th>
                <th className="w-20 border-r border-neutral-800 px-1.5 py-1.5 text-left">{xs.markerCol}</th>
                {showAudioCueCol && (
                  <th
                    data-testid="xsheet-audio-cue-header"
                    className="w-24 border-r border-neutral-800 px-1.5 py-1.5 text-left text-emerald-300"
                  >
                    {xs.audioCueCol}
                  </th>
                )}
                {tracks.map((tr) => (
                  <th
                    key={tr.folderId}
                    className={`min-w-[68px] border-r border-neutral-800 px-2 py-1.5 text-center ${
                      tr.folderId === activeFolderId ? 'bg-indigo-950/60 text-indigo-200' : ''
                    }`}
                  >
                    <div className="truncate font-sans text-[11px] font-semibold">{tr.name}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isCurrent = row.frame === currentFrame;
                return (
                  <tr
                    key={row.frame}
                    ref={isCurrent ? activeRowRef : undefined}
                    data-testid={`xsheet-row-${row.frame}`}
                    className={`${
                      row.isSecondBoundary ? 'border-t-2 border-t-neutral-600' : 'border-t border-t-neutral-800/70'
                    } ${
                      isCurrent
                        ? 'bg-indigo-600/25 text-white'
                        : row.frame % 2 === 1
                          ? 'bg-neutral-900/35 text-neutral-300'
                          : 'bg-neutral-950 text-neutral-300'
                    }`}
                  >
                    <td className="border-r border-neutral-800 px-1.5 py-1 text-right tabular-nums text-neutral-400">
                      {row.frameNumber}
                    </td>
                    <td
                      className={`border-r border-neutral-800 px-1 py-1 text-center tabular-nums ${
                        row.isSecondBoundary ? 'font-bold text-indigo-300' : 'text-neutral-500'
                      }`}
                    >
                      {row.isSecondBoundary ? row.secFrame : ''}
                    </td>
                    <td className="max-w-[80px] truncate border-r border-neutral-800 px-1.5 py-1 font-sans text-[10px] text-amber-300">
                      {row.markerText ?? ''}
                    </td>
                    {showAudioCueCol && (() => {
                      const cues = audioCuesByFrame.get(row.frame);
                      const text = cues?.join(' · ') ?? '';
                      return (
                        <td
                          data-testid={`xsheet-audio-cue-${row.frame}`}
                          onClick={() => onGoToFrame?.(row.frame)}
                          title={text || undefined}
                          className="max-w-[96px] cursor-pointer truncate border-r border-neutral-800 px-1.5 py-1 font-sans text-[10px] text-emerald-300 hover:bg-neutral-800/70"
                        >
                          {text}
                        </td>
                      );
                    })()}
                    {row.cells.map((cell) => {
                      const canEdit = Boolean(cell.entryId && editableEntryIds.has(cell.entryId));
                      return (
                        <td
                          key={cell.folderId}
                          onClick={() => choose(cell.folderId, row.frame)}
                          onContextMenu={e => { e.preventDefault(); choose(cell.folderId, row.frame); }}
                          onDoubleClick={() => {
                            if (cell.kind === 'start' && cell.entryId) cycleMark(cell.entryId, cell.mark);
                          }}
                          title={cell.note || undefined}
                          className={`cursor-pointer border-r border-neutral-800 px-1.5 py-1 text-center transition hover:bg-neutral-800/70 ${
                            cell.folderId === activeFolderId && isCurrent ? 'ring-1 ring-inset ring-indigo-400' : ''
                          }`}
                        >
                          {cell.kind === 'start' ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-neutral-100">
                              <span>{cell.label}</span>
                              {cell.mark === 'key' && (
                                <button
                                  type="button"
                                  disabled={!canEdit}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (cell.entryId) cycleMark(cell.entryId, cell.mark);
                                  }}
                                  className="text-amber-300"
                                  title={xs.keyMark}
                                >
                                  ○
                                </button>
                              )}
                              {cell.mark === 'inbetween' && (
                                <button
                                  type="button"
                                  disabled={!canEdit}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (cell.entryId) cycleMark(cell.entryId, cell.mark);
                                  }}
                                  className="text-sky-300"
                                  title={xs.inbetweenMark}
                                >
                                  ●
                                </button>
                              )}
                              {cell.stop !== undefined && (
                                <span data-testid="xsheet-stop" className="font-mono text-[9px] font-normal text-neutral-400">{Math.round(cell.stop * 100)}%</span>
                              )}
                            </span>
                          ) : cell.kind === 'blank' ? (
                            <span className="text-neutral-500">×</span>
                          ) : cell.kind === 'hold' ? (
                            <span className="text-neutral-600">│</span>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </aside>
  );
};
