import React, { useEffect, useSyncExternalStore } from 'react';
import type { ShotThumbLayer } from '../workspace/useShotThumbnails';
import { ArrowRightToLine, ChevronDown, ChevronRight, Folder, Lamp, Repeat } from 'lucide-react';
import { celLayerOf, entryIndexAt, trackClipsOf, trackLength, type AnimationClip, type AnimationTrack } from '../../engine/AnimationEngine';
import { useI18n } from '../../context/I18nContext';
import { getPaletteContrastColor } from '../../utils/layerColorDisplay';
import { getUserColor } from '../../utils/userColors';

const noopSubscribe = () => () => {};

export const AnimThumbImg: React.FC<{
  layerId: string;
  thumbnails: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  className: string;
  /** Pixels its long side is shown with */
  side?: number;
  onWant?: (layerId: string, side: number) => void;
}> = ({ layerId, thumbnails, subscribeThumbnails, getThumbnailsSnapshot, className, side = 64, onWant }) => {
  useEffect(() => { onWant?.(layerId, side); }, [layerId, side, onWant]);
  const url = useSyncExternalStore(
    subscribeThumbnails ?? noopSubscribe,
    () => (getThumbnailsSnapshot ? getThumbnailsSnapshot()[layerId] : thumbnails[layerId]),
  );
  return url ? <img src={url} alt="" loading="lazy" decoding="async" className={className} /> : null;
};

/** A cel that is a folder: the small pictures of its layers on top of each other */
export const CelStackThumb: React.FC<Omit<React.ComponentProps<typeof AnimThumbImg>, 'layerId'> & { stack: ShotThumbLayer[] }> = ({ stack, className, ...rest }) => (
  <span className="pointer-events-none relative isolate h-full w-full">
    {stack.map((l) => (
      <span key={l.id} className="absolute inset-0" style={{ opacity: l.opacity, mixBlendMode: l.blend === 'source-over' ? undefined : l.blend === 'lighter' ? 'plus-lighter' : l.blend as React.CSSProperties['mixBlendMode'] }}>
        <AnimThumbImg {...rest} layerId={l.id} className={className} />
      </span>
    ))}
  </span>
);

export interface CelMenuSpot { entryId: string | null; folderId: string; frame: number; clipIndex: number; x: number; y: number }

/** What a row asks the timeline to do; the same object for as long as the timeline is there */
export interface TrackRowActions {
  /** Frame under a point of the window */
  frameAt: (clientX: number) => number | null;
  /** The track at the playhead */
  selectTrack: (folderId: string) => void;
  clickLane: (e: React.MouseEvent<HTMLElement>, folderId: string) => void;
  dragCel: (e: React.PointerEvent, track: AnimationTrack, index: number) => void;
  /** True when the click only changed the selection */
  pickCel: (e: React.MouseEvent, track: AnimationTrack, entryId: string) => boolean;
  dragClip: (e: React.PointerEvent, track: AnimationTrack, clip: AnimationClip) => void;
  trimClip: (e: React.PointerEvent, track: AnimationTrack, clip: AnimationClip, edge: 'start' | 'end') => void;
  openCelMenu: (spot: CelMenuSpot) => void;
  toggleFold: (rowId: string) => void;
  dragRow: (e: React.PointerEvent, rowId: string) => void;
  openRowMenu: (e: React.MouseEvent, rowId: string) => void;
  resizeRows: (e: React.PointerEvent<HTMLElement>, rowId: string) => void;
}

/** The part of a drag this row draws */
export interface RowDrag {
  mode: 'move' | 'hold' | 'clip' | 'trim';
  /** Cels being dragged */
  ids: ReadonlySet<string>;
  hold: number;
  delta: number;
  clipIndices: readonly number[];
  trimEdge?: 'start' | 'end';
  clipStartFrame: number;
  clipEndFrame: number;
  /** Where the dragged cels will land on this row */
  landing: ReadonlyArray<{ id: string; start: number; hold: number }>;
}

export type LayerDrop = (ids: string[], folderId: string | null, frame: number, copy: boolean) => void;
const layerMime = 'application/x-atelier-layers';

export function useLayerDrop(folderId: string | null, cell: number, labelWidth: number, onDropLayersToTimeline?: LayerDrop) {
  const { t } = useI18n();
  const [spot, show] = React.useState<{ frame: number; copy: boolean } | null>(null);
  const target = (e: React.DragEvent<HTMLDivElement>) => {
    if (!onDropLayersToTimeline || !e.dataTransfer.types.includes(layerMime)) return null;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const frame = Math.max(0, Math.floor((e.clientX - el.getBoundingClientRect().left + el.scrollLeft - labelWidth) / cell));
    e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
    return { frame, copy: e.altKey };
  };
  const handlers: React.HTMLAttributes<HTMLDivElement> = {
    onDragOverCapture(e) {
      if (folderId === null && (e.target as Element).closest('[data-cel-lane]')) show(null);
    },
    onDragOver(e) { show(target(e)); },
    onDragLeave(e) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) show(null);
    },
    onDrop(e) {
      const at = target(e);
      show(null);
      if (!at) return;
      let ids: unknown;
      try { ids = JSON.parse(e.dataTransfer.getData(layerMime)); } catch { return; }
      if (Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string')) {
        onDropLayersToTimeline?.(ids, folderId, at.frame, at.copy);
      }
    },
  };
  const indicator = spot && <div data-testid="timeline-layer-drop-indicator"
    className="pointer-events-none absolute inset-y-0 z-40 border-l-2 border-sky-300 bg-sky-400/30"
    style={{ left: labelWidth + spot.frame * cell, width: cell }}>
    <span className="absolute bottom-0 whitespace-nowrap rounded bg-sky-950 px-1 text-xs text-sky-100">
      #{spot.frame + 1} · {spot.copy ? 'Alt · ' + t.common.copy : t.celWorkflow.move}
    </span>
  </div>;
  return { handlers, indicator };
}

export interface CelTrackRowProps {
  onDropLayersToTimeline?: LayerDrop;
  track: AnimationTrack;
  height: number;
  folded: boolean;
  isActive: boolean;
  owner: string;
  /** Pixels per frame */
  cell: number;
  width: number;
  labelWidth: number;
  isPhone: boolean;
  visStart: number;
  visEnd: number;
  drag: RowDrag | null;
  /** The name is being dragged to another place */
  lifted: boolean;
  picked: ReadonlySet<string> | null;
  selectedClips: ReadonlySet<number> | null;
  /** The cel at the playhead, on the edited track */
  currentEntryId: string | null;
  onionMarks: ReadonlyMap<string, 'prev' | 'next'> | null;
  onionColors: { prev: string; next: string };
  lightNow: ReadonlySet<string> | null;
  editable: ReadonlySet<string>;
  canTrim: boolean;
  celPaletteColors?: Record<string, string | null>;
  thumbnails: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  /** The layers of a cel that is a folder, bottom first; null for a single layer */
  celStack?: (celId: string) => ShotThumbLayer[] | null;
  thumbSide: number;
  onWantThumbnail?: (layerId: string, side: number) => void;
  actions: TrackRowActions;
}

/** One animation folder on the timeline: its name, its clips and its cels */
export const CelTrackRow: React.FC<CelTrackRowProps> = React.memo(({
  onDropLayersToTimeline, track, height, folded, isActive, owner, cell, width, labelWidth, isPhone, visStart, visEnd, drag, lifted, picked, selectedClips,
  currentEntryId, onionMarks, onionColors, lightNow, editable, canTrim, celPaletteColors, thumbnails, subscribeThumbnails, getThumbnailsSnapshot, celStack, thumbSide, onWantThumbnail, actions,
}) => {
  const { t } = useI18n();
  const layerDrop = useLayerDrop(track.folderId, cell, 0, onDropLayersToTimeline);
  const folderPaletteColor = track.paletteColor || null;
  const color = folderPaletteColor || getUserColor(track.ownerId).hex;
  const clips = trackClipsOf(track.entries);
  const clipIndexOfEntry = new Map<string, number>();
  for (const c of clips) for (const id of c.entryIds) clipIndexOfEntry.set(id, c.clipIndex);
  const shared = track.shared ? t.animation.trackShared : '';

  // Start frames once per track, so tracks with hundreds of cels stay quick. An edge being dragged moves the cels after it along
  const starts: number[] = [];
  const holds: number[] = [];
  const labelById = new Map<string, string>();
  let at = 0;
  track.entries.forEach((e, i) => {
    holds[i] = drag?.mode === 'hold' && drag.ids.has(e.id) ? drag.hold : e.hold;
    starts[i] = at + (e.gapBefore ?? 0);
    at = starts[i] + holds[i];
    labelById.set(e.id, e.label);
  });

  return (
    <div className={`flex border-b border-neutral-800/70 ${isActive ? 'bg-rose-950/20' : ''} ${lifted ? 'opacity-50' : ''}`} style={{ height }}
      data-timeline-row={track.folderId} data-folded={folded ? 'true' : undefined}>
      <div onPointerDown={(e) => actions.dragRow(e, track.folderId)} onContextMenu={(e) => actions.openRowMenu(e, track.folderId)}
        className={`sticky left-0 z-[21] flex shrink-0 select-none border-r border-l-4 border-neutral-800 bg-neutral-950 ${isActive ? 'text-white' : 'text-neutral-400'}`}
        style={{
          width: labelWidth,
          borderLeftColor: color,
          // A tint over the solid background: the frames pass behind the name
          backgroundImage: folderPaletteColor ? `linear-gradient(${folderPaletteColor}18, ${folderPaletteColor}18)` : undefined,
        }}>
        <button type="button" data-testid={`timeline-track-fold-${track.folderId}`} aria-expanded={!folded}
          aria-label={folded ? t.animation.unfoldTrack : t.animation.foldTrack} title={folded ? t.animation.unfoldTrack : t.animation.foldTrack}
          onPointerDown={(e) => e.stopPropagation()} onClick={() => actions.toggleFold(track.folderId)}
          className="flex w-4 shrink-0 items-center justify-center text-neutral-500 hover:bg-white/10 hover:text-white">
          {folded ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        <button type="button" onClick={() => actions.selectTrack(track.folderId)} aria-pressed={isActive}
          aria-label={`${track.name} (${owner}${shared ? ` · ${shared}` : ''})`}
          title={`${track.name} · ${t.animation.trackNameHint}`}
          data-testid={`timeline-track-label-${track.folderId}`}
          data-palette-color={folderPaletteColor ?? ''}
          className="flex min-w-0 flex-1 cursor-grab flex-col justify-center pr-1.5 text-left active:cursor-grabbing">
          <span className="flex w-full items-center gap-1 text-[11px] font-bold leading-4">
            {folderPaletteColor && (
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full ring-1 ring-black/40" style={{ backgroundColor: folderPaletteColor }} />
            )}
            <span className="truncate">{track.name}</span>
          </span>
          {!folded && <span className="w-full truncate text-[9px] text-neutral-500">{owner}{shared ? `・${shared}` : ''}・{trackLength(track.entries)}</span>}
        </button>
        {!folded && (
          <span aria-hidden data-testid={`timeline-track-height-${track.folderId}`} title={t.animation.trackHeight} onPointerDown={(e) => actions.resizeRows(e, track.folderId)}
            className="absolute inset-x-0 -bottom-0.5 z-10 h-1.5 cursor-ns-resize hover:bg-amber-400/60" />
        )}
      </div>
      <div className="relative" data-cel-lane data-folder-id={track.folderId} style={{ width }} {...layerDrop.handlers}
        onContextMenu={e => {
          e.preventDefault();
          e.stopPropagation();
          const frame = Math.max(0, actions.frameAt(e.clientX) ?? 0);
          actions.openCelMenu({ entryId: null, folderId: track.folderId, frame, clipIndex: -1, x: e.clientX, y: e.clientY });
        }} onClick={(e) => actions.clickLane(e, track.folderId)}>
        {layerDrop.indicator}
        {/* Clips: a header bar that moves the whole clip, with a handle at each end */}
        {!folded && (<>
          {clips.map((clip) => {
            if (clip.endFrame - 1 < visStart || clip.startFrame > visEnd) return null;
            const clipSpan = Math.max(1, clip.endFrame - clip.startFrame);
            const clipEditable = editable.has(clip.firstEntryId);
            const isClipSelected = Boolean(selectedClips?.has(clip.clipIndex));
            const isDraggingThisClip = drag?.mode === 'clip' && drag.clipIndices.includes(clip.clipIndex);
            const clipAccent = folderPaletteColor || '#6366F1';
            const headerText = getPaletteContrastColor(clipAccent);
            const leftPx = clip.startFrame * cell + (clip.clipIndex > 0 ? 1 : 0);
            const widthPx = Math.max(cell - 2, clipSpan * cell - (clip.clipIndex > 0 ? 2 : 1));
            const lastClipEntryId = clip.entryIds[clip.entryIds.length - 1];
            const canTrimEnd = Boolean(lastClipEntryId && editable.has(lastClipEntryId));
            return (
              <React.Fragment key={`clip-${track.folderId}-${clip.clipIndex}-${clip.firstEntryId}`}>
                <div
                  data-clip-bar
                  data-testid={`timeline-clip-${track.folderId}-${clip.clipIndex}`}
                  data-clip-selected={isClipSelected ? 'true' : undefined}
                  data-clip-start={clip.startFrame}
                  data-clip-end={clip.endFrame}
                  style={{
                    left: leftPx,
                    width: widthPx,
                    backgroundColor: folderPaletteColor ? `${folderPaletteColor}24` : 'rgba(99, 102, 241, 0.12)',
                    borderColor: isClipSelected ? '#F59E0B' : folderPaletteColor ? `${folderPaletteColor}80` : 'rgba(115, 115, 115, 0.5)',
                  }}
                  className={`pointer-events-none absolute top-0.5 bottom-0.5 rounded-md border transition-opacity ${
                    isClipSelected ? 'ring-1 ring-amber-400/70' : ''
                  } ${
                    isDraggingThisClip ? 'opacity-40' : ''
                  }`}
                />
                <div
                  data-clip-bar
                  data-clip-drag-handle
                  data-testid={`timeline-clip-handle-${track.folderId}-${clip.clipIndex}`}
                  title={`${t.animation.dragClipHint} · ${t.xsheet.batchSelectHint}`}
                  onPointerDown={(ev) => actions.dragClip(ev, track, clip)}
                  onContextMenu={(ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const clickedFrame = Math.max(clip.startFrame, Math.min(clip.endFrame - 1, actions.frameAt(ev.clientX) ?? clip.startFrame));
                    const hitIdx = entryIndexAt(track.entries, clickedFrame);
                    const hitEntry = track.entries[hitIdx] ?? track.entries[clip.startIndex];
                    if (!hitEntry) return;
                    actions.openCelMenu({ entryId: hitEntry.id, folderId: track.folderId, frame: clickedFrame, clipIndex: clip.clipIndex, x: ev.clientX, y: ev.clientY });
                  }}
                  style={{
                    left: leftPx,
                    width: widthPx,
                    backgroundColor: isClipSelected ? '#D97706' : folderPaletteColor ? `${folderPaletteColor}CC` : 'rgba(99, 102, 241, 0.55)',
                    color: isClipSelected ? '#FFFFFF' : folderPaletteColor ? headerText : '#F5F5F5',
                    touchAction: clipEditable ? 'none' : undefined,
                  }}
                  className={`absolute top-0.5 z-10 flex h-3.5 items-center gap-1 overflow-hidden rounded-t-[5px] px-2 text-[9px] font-bold leading-none select-none ${
                    clipEditable ? 'cursor-grab active:cursor-grabbing hover:brightness-110' : 'opacity-75'
                  } ${isDraggingThisClip ? 'opacity-40' : ''}`}
                >
                  {clipEditable && canTrim && (
                    <span
                      data-clip-trim-handle="start"
                      data-testid={`timeline-clip-trim-start-${track.folderId}-${clip.clipIndex}`}
                      title={t.xsheet.trimStartTip}
                      onPointerDown={(ev) => actions.trimClip(ev, track, clip, 'start')}
                      className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize bg-white/25 hover:bg-amber-300"
                    />
                  )}
                  <span className="truncate">{clips.length > 1 ? `${track.name} #${clip.clipIndex + 1}` : track.name}</span>
                  {canTrimEnd && canTrim && (
                    <span
                      data-clip-trim-handle="end"
                      data-testid={`timeline-clip-trim-end-${track.folderId}-${clip.clipIndex}`}
                      title={t.xsheet.trimEndTip}
                      onPointerDown={(ev) => actions.trimClip(ev, track, clip, 'end')}
                      className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize bg-white/25 hover:bg-amber-300"
                    />
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </>)}
          {/* Ghost target while trimming a clip edge */}
          {drag?.mode === 'trim' && (
            <div
              aria-hidden
              data-testid="timeline-clip-trim-ghost"
              className="pointer-events-none absolute top-0.5 bottom-0.5 z-20 flex items-start justify-end rounded-md border-2 border-dashed border-sky-400 bg-sky-400/20 px-1 pt-0.5"
              style={{
                left: Math.max(0, (drag.trimEdge === 'start' ? drag.clipStartFrame + drag.delta : drag.clipStartFrame) * cell),
                width: Math.max(
                  cell,
                  ((drag.trimEdge === 'end' ? drag.clipEndFrame + drag.delta : drag.clipEndFrame) -
                    (drag.trimEdge === 'start' ? drag.clipStartFrame + drag.delta : drag.clipStartFrame)) *
                    cell,
                ),
              }}
            >
              <span className="rounded bg-sky-500 px-1 font-mono text-[9px] font-bold text-black">
                {t.xsheet.trimBadge} {drag.delta > 0 ? `+${drag.delta}f` : `${drag.delta}f`}
              </span>
            </div>
          )}
          {/* Ghost drop target while dragging an entire animation folder clip */}
          {drag?.mode === 'clip' && (
            <div
              aria-hidden
              data-testid="timeline-clip-drag-ghost"
              className="pointer-events-none absolute top-0.5 bottom-0.5 z-20 flex items-start justify-end rounded-md border-2 border-dashed border-amber-400 bg-amber-400/20 px-1 pt-0.5"
              style={{
                left: Math.max(0, (drag.clipStartFrame + drag.delta) * cell),
                width: Math.max(cell, (drag.clipEndFrame - drag.clipStartFrame) * cell),
              }}
            >
              <span className="rounded bg-amber-500 px-1 font-mono text-[9px] font-bold text-black">
                {drag.delta > 0 ? `+${drag.delta}f` : `${drag.delta}f`}
              </span>
            </div>
          )}
        {/* Where the dragged cels will land */}
        {drag?.landing.map((x) => (
          <div key={`drop-${x.id}`} aria-hidden data-testid="timeline-cel-landing"
            className={`pointer-events-none absolute z-20 rounded-md border-2 border-dashed border-amber-400 bg-amber-400/15 ${folded ? 'top-px bottom-px' : 'top-[15px] bottom-1'}`}
            style={{ left: x.start * cell + 1, width: x.hold * cell - 2 }} />
        ))}
        {track.entries.map((e, i) => {
          const start = starts[i];
          const hold = holds[i];
          if (start + hold - 1 < visStart || start > visEnd) return null;
          const dragged = Boolean(drag?.ids.has(e.id));
          const moved = dragged && drag!.mode === 'move';
          const resized = dragged && drag!.mode === 'hold';
          const shownId = celLayerOf(e);
          // Shown on to the end: the picture sits at its start, where the drawing is
          const longTail = Boolean(e.open) && hold > (e.ownHold ?? hold);
          const isCurrent = e.id === currentEntryId;
          const onion = onionMarks?.get(e.id);
          const canEdit = editable.has(e.id);
          const isSelected = Boolean(picked?.has(e.id));
          const celPaletteColor = celPaletteColors?.[e.id] ?? folderPaletteColor;
          // A reuse whose drawing was deleted shows nothing too, but by accident: it is flagged
          const broken = e.ref === '' && !e.blank;
          const celTooltip = [
            e.mark === 'key' ? t.animation.celMarkKey : e.mark === 'inbetween' ? t.animation.celMarkInbetween : '',
            e.note ?? '',
            broken ? t.animation.missingCel : '',
          ].filter(Boolean).join(' · ') || undefined;
          return (
            <div key={e.id} data-entry data-entry-id={e.id} data-blank={e.blank ? '' : undefined} data-mark={e.mark ?? undefined}
              data-palette-color={celPaletteColor ?? ''}
              onPointerDown={(ev) => actions.dragCel(ev, track, i)}
              onClick={(ev) => { if (actions.pickCel(ev, track, e.id)) ev.stopPropagation(); }}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                const clickedFrame = Math.max(start, Math.min(start + hold - 1, actions.frameAt(ev.clientX) ?? start));
                actions.openCelMenu({ entryId: e.id, folderId: track.folderId, frame: clickedFrame, clipIndex: clipIndexOfEntry.get(e.id) ?? 0, x: ev.clientX, y: ev.clientY });
              }}
              aria-selected={isSelected}
              aria-label={`${track.name} #${start + 1}: ${e.blank ? t.animation.blankFrame : broken ? t.animation.missingCel : e.label} (${e.hold})${e.mark === 'key' ? ` ${t.animation.celMarkKey}` : e.mark === 'inbetween' ? ` ${t.animation.celMarkInbetween}` : ''}${e.note ? ` · ${e.note}` : ''}`}
              title={celTooltip}
              className={`absolute ${folded ? 'top-px bottom-px' : 'top-[15px] bottom-1'} flex flex-col overflow-hidden rounded-md border ${
                isSelected ? 'border-sky-400 ring-2 ring-sky-400/70' : isCurrent ? 'border-rose-400 ring-2 ring-rose-500/70' : broken ? 'border-amber-500/80' : onion === 'prev' ? 'border-red-500/70' : onion === 'next' ? 'border-emerald-500/70' : 'border-neutral-700'
              } ${e.blank ? 'atelier-blank-cel border-dashed' : e.ref !== undefined ? 'border-dashed bg-neutral-800/60' : 'bg-neutral-900'} ${canEdit ? 'cursor-grab' : ''} ${moved ? 'opacity-40' : ''}`}
              style={{
                left: start * cell + 1,
                width: hold * cell - 2,
                backgroundColor: !e.blank && celPaletteColor ? `${celPaletteColor}22` : undefined,
              }}>
              {canEdit && (
                <span data-hold-handle title={t.animation.celHoldFrames} aria-hidden style={{ touchAction: 'none' }}
                  className={`absolute inset-y-0 right-0 z-10 cursor-ew-resize hover:bg-amber-400/40 ${
                    isPhone ? 'w-3.5 bg-white/10 border-l border-white/15' : 'w-2 bg-white/0'
                  }`} />
              )}
              {resized && (
                <span className="absolute right-2 top-3.5 z-10 rounded bg-amber-500 px-1 font-mono text-[9px] font-bold text-black">{hold}</span>
              )}
              <span data-drag-handle style={canEdit ? { touchAction: 'none' } : undefined}
                className="flex h-3.5 shrink-0 items-center gap-0.5 truncate px-0.5 text-[9px] font-bold text-neutral-200">
                {e.ref !== undefined && !e.blank && <Repeat className={`h-2.5 w-2.5 shrink-0 ${broken ? 'text-amber-400' : 'text-sky-300'}`} />}
                {e.isGroup && e.ref === undefined && <Folder className="h-2.5 w-2.5 shrink-0" />}
                {shownId && lightNow?.has(shownId) && <Lamp aria-label={t.animation.lightTable} className="h-2.5 w-2.5 shrink-0 text-amber-300" />}
                <span className="truncate">{e.blank ? '' : e.ref !== undefined ? (labelById.get(e.ref) ?? '—') : e.label}</span>
                {e.mark && (
                  <span
                    aria-hidden
                    className={`ml-auto shrink-0 pr-0.5 text-[10px] leading-none ${e.mark === 'key' ? 'text-amber-300' : 'text-sky-300'}`}
                  >
                    {e.mark === 'key' ? '○' : '●'}
                  </span>
                )}
              </span>
              {e.note && (
                <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 z-10 h-1.5 w-1.5 rounded-full bg-amber-400 ring-1 ring-neutral-950" />
              )}
              {folded ? null : e.blank ? (
                <span aria-hidden className="atelier-blank-mark mx-0.5 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-sm text-lg font-light leading-none">×</span>
              ) : (
                <span className="mx-0.5 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-sm bg-white/90">
                  {shownId && (() => {
                    const picture = { thumbnails, subscribeThumbnails, getThumbnailsSnapshot, side: thumbSide, onWant: onWantThumbnail, className: `pointer-events-none h-full w-full object-contain ${longTail ? 'object-left' : ''}` };
                    const stack = celStack?.(shownId);
                    return stack ? <CelStackThumb stack={stack} {...picture} /> : <AnimThumbImg layerId={shownId} {...picture} />;
                  })()}
                </span>
              )}
              {e.open && hold * cell >= 36 && (
                <span aria-hidden data-stays-on title={t.animation.celStaysOnHint}
                  className={`absolute bottom-1.5 z-10 rounded bg-neutral-950/70 p-px text-sky-300 ${isPhone ? 'right-4' : 'right-2.5'}`}>
                  <ArrowRightToLine className="h-2.5 w-2.5" />
                </span>
              )}
              <span className="h-1 shrink-0" style={{ backgroundColor: onion === 'prev' ? onionColors.prev : onion === 'next' ? onionColors.next : (celPaletteColor || getUserColor(e.ownerId).hex), opacity: onion || celPaletteColor ? 1 : 0.7 }} />
            </div>
          );
        })}
      </div>
    </div>
  );
});
CelTrackRow.displayName = 'CelTrackRow';
