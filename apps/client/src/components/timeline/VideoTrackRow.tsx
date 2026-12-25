import React, { useRef, useState } from 'react';
import { Film, Link2, Unlink2 } from 'lucide-react';
import { LIVE_VIDEO_SPEEDS, liveVideoLength, movedVideo, trimmedVideo, videoAtSpeed, type LayerModel, type LiveVideoParams } from '@atelier/shared';
import { videoOf } from '../../engine/video/videoLayer';
import { useI18n } from '../../context/I18nContext';

export interface TimelineVideo {
  layer: LayerModel;
  canEdit: boolean;
  /** Has a sound track that moves along */
  linked: boolean;
  /** A sound track of the same file could be linked again */
  canLink: boolean;
}

interface Props {
  item: TimelineVideo;
  selected: boolean;
  /** Pixels per frame */
  cell: number;
  labelWidth: number;
  fps: number;
  thumbnail?: React.ReactNode;
  onSelect: (layerId: string) => void;
  onChange: (layerId: string, video: LiveVideoParams) => Promise<void> | void;
  /** What is being dragged now (its sound track follows on screen); null = nothing */
  onDraft: React.Dispatch<React.SetStateAction<{ layerId: string; video: LiveVideoParams } | null>>;
  onLink: (layerId: string, on: boolean) => void;
  onGoTo: (frame: number) => void;
  /** Its name is being dragged to another place */
  lifted?: boolean;
  onDragName?: (e: React.PointerEvent) => void;
  onNameMenu?: (e: React.MouseEvent) => void;
}

type Edge = 'move' | 'head' | 'tail';

/** A video object on the timeline: one bar to move, trim at both ends and play faster or slower */
export const VideoTrackRow: React.FC<Props> = ({ item, selected, cell, labelWidth, fps, thumbnail, onSelect, onChange, onDraft, onLink, onGoTo, lifted, onDragName, onNameMenu }) => {
  const { t } = useI18n();
  const s = t.liveLayers;
  const { layer, canEdit, linked, canLink } = item;
  const video = videoOf(layer)?.video;
  const [draft, setDraft] = useState<LiveVideoParams | null>(null);
  const suppressClick = useRef(false);
  if (!video) return null;
  const shown = draft ?? video;
  const length = liveVideoLength(shown, fps);
  const seconds = ((shown.out - shown.in) / shown.speed).toFixed(1);

  const settle = (done: LiveVideoParams | null) => {
    setDraft((now) => (now === done ? null : now));
    onDraft((now) => (now?.video === done ? null : now));
  };
  const press = (e: React.PointerEvent<HTMLElement>, edge: Edge) => {
    if (e.button !== 0) return;
    // A finger moves along the timeline until the bar is picked with a tap
    if (e.pointerType === 'touch' && !selected) return;
    e.stopPropagation();
    if (!canEdit) return;
    suppressClick.current = false;
    const { pointerId, clientX } = e;
    let next: LiveVideoParams | null = null;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const delta = Math.round((ev.clientX - clientX) / cell);
      if (!next && !delta) return;
      suppressClick.current = true;
      next = edge === 'move' ? movedVideo(video, Math.max(0, video.start + delta))
        : edge === 'head' ? trimmedVideo(video, 'head', video.start + delta, fps)
          : trimmedVideo(video, 'tail', video.start + liveVideoLength(video, fps) - 1 + delta, fps);
      setDraft(next);
      onDraft({ layerId: layer.id, video: next });
    };
    const stop = (keep: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      // The bar stays where it was dropped until the change is there (a room answers a moment later)
      const wanted = next;
      if (keep && wanted) void Promise.resolve(onChange(layer.id, wanted)).finally(() => settle(wanted));
      else settle(wanted);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) stop(true); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) stop(false); };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      stop(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };

  const handle = (edge: 'head' | 'tail') => (
    <span
      data-testid={`timeline-video-${edge}-${layer.id}`}
      onPointerDown={(e) => press(e, edge)}
      className={`absolute inset-y-0 z-10 cursor-ew-resize touch-none bg-sky-300/50 hover:bg-amber-300 ${edge === 'head' ? 'left-0' : 'right-0'} ${selected ? 'w-1.5 [@media(pointer:coarse)]:w-4' : 'w-1.5'}`}
    />
  );
  const speeds = LIVE_VIDEO_SPEEDS.includes(shown.speed as (typeof LIVE_VIDEO_SPEEDS)[number]) ? [...LIVE_VIDEO_SPEEDS] : [...LIVE_VIDEO_SPEEDS, shown.speed].sort((a, b) => a - b);

  return (
    <div className={`flex border-b border-neutral-800/80 bg-sky-950/15 ${lifted ? 'opacity-50' : ''}`} style={{ height: 38 }} data-testid={`timeline-video-row-${layer.id}`} data-timeline-row={layer.id}>
      <div className="sticky left-0 z-20 flex shrink-0 flex-col justify-center gap-0.5 border-r border-neutral-800 bg-neutral-950/95 px-2 text-[10px] font-medium text-sky-300"
        style={{ width: labelWidth }} onContextMenu={onNameMenu}>
        <button type="button" onPointerDown={onDragName} onClick={() => onSelect(layer.id)} title={`${layer.name} · ${t.animation.trackNameHint}`}
          data-testid={`timeline-video-name-${layer.id}`} className="flex min-w-0 cursor-grab items-center gap-1 text-left hover:text-sky-200 active:cursor-grabbing">
          <Film className="h-3 w-3 shrink-0" />
          <span className="truncate">{layer.name}</span>
        </button>
        <span className="flex items-center gap-1">
          <select value={shown.speed} disabled={!canEdit} aria-label={s.videoSpeed} title={s.videoSpeed} data-testid={`timeline-video-speed-${layer.id}`}
            onChange={(e) => onChange(layer.id, videoAtSpeed(video, Number(e.target.value)))}
            className="atelier-field h-4 min-w-0 flex-1 !px-0.5 !py-0 text-[10px] leading-none">
            {speeds.map((n) => <option key={n} value={n}>{Math.round(n * 100) / 100}×</option>)}
          </select>
          {(linked || canLink) && (
            <button type="button" disabled={!canEdit} aria-pressed={linked} onClick={() => onLink(layer.id, !linked)} data-testid={`timeline-video-link-${layer.id}`}
              title={linked ? s.menuUnlinkSound : s.menuLinkSound} aria-label={linked ? s.menuUnlinkSound : s.menuLinkSound}
              className={`shrink-0 rounded p-0.5 ${linked ? 'text-emerald-300 hover:text-emerald-100' : 'text-neutral-500 hover:text-neutral-200'}`}>
              {linked ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
            </button>
          )}
        </span>
      </div>
      <div className="relative flex-1 cursor-pointer" onClick={(e) => onGoTo(Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / cell))}>
        <div
          data-testid={`timeline-video-clip-${layer.id}`}
          onPointerDown={(e) => press(e, 'move')}
          onClick={(e) => {
            if (suppressClick.current) {
              suppressClick.current = false;
              e.stopPropagation();
            } else onSelect(layer.id); // and the playhead goes there
          }}
          title={`${layer.name} · F${shown.start + 1}–F${shown.start + length} · ${seconds}s${canEdit ? ` · ${s.videoBarHint}` : ''}`}
          className={`absolute top-1 bottom-1 flex items-center gap-1 overflow-hidden rounded border bg-sky-900/60 px-2.5 text-[10px] text-sky-100 ${
            selected ? 'border-amber-400 ring-1 ring-amber-400/70' : 'border-sky-500/60'
          } ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''} ${layer.isVisible ? '' : 'opacity-50'}`}
          style={{ left: shown.start * cell + 1, width: Math.max(cell - 2, length * cell - 2), touchAction: selected && canEdit ? 'none' : undefined }}
        >
          {canEdit && handle('head')}
          {thumbnail}
          <span className="truncate">{layer.name}</span>
          <span className="ml-auto shrink-0 font-mono text-[9px] text-sky-300/80">{shown.speed === 1 ? '' : `${Math.round(shown.speed * 100) / 100}× `}{seconds}s</span>
          {canEdit && handle('tail')}
        </div>
      </div>
    </div>
  );
};
