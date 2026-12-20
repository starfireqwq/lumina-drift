import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Clapperboard, Copy, FileDown, FileUp, Film, Pencil, Plus, Square, Trash2 } from 'lucide-react';
import {
  SHOT_NOTE_MAX, SHOT_NUMBER_MAX, STORYBOARD_COLOR_TAGS, shotLabel,
  type LayerModel, type ShotMeta,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { useShotThumbnails, type ShotThumbSource } from './useShotThumbnails';
import { useShotPresence } from './useShotPresence';

export interface ShotStripPanelProps {
  /** Shot folders in strip order */
  shots: LayerModel[];
  currentId: string | null;
  /** Frames per shot (its longest track) */
  framesOf: (shotId: string) => number;
  /** This viewer (left out of the strip's who-is-where marks) */
  selfId?: string | null;
  /** Where the shots' first-frame pictures come from */
  thumbSource?: ShotThumbSource | null;
  canEdit: boolean;
  /** 全片播放 is running */
  filmPlaying?: boolean;
  onPlayFilm?: () => void;
  /** 一般 .lumina → a new shot at the end of the strip */
  onImportLumina?: () => void;
  /** One shot (plus the shared layers) → an ordinary .lumina */
  onExportLumina?: (shotId: string) => void;
  /** A copy of the shot with all its layers, right after it in the strip */
  onDuplicate?: (shotId: string) => void;
  onSelect(shotId: string): void;
  onConvert(): void;
  onAdd(): void;
  onDelete(shotId: string): void;
  onMove(shotId: string, dir: -1 | 1): void;
  onReorder?: (shotId: string, toIndex: number) => void;
  onRename(shotId: string, name: string): void;
  onUpdateShot(shotId: string, patch: ShotMeta): void;
}

/** 鏡頭列: one tile per shot (number, name, frames, color); click to switch */
export const ShotStripPanel: React.FC<ShotStripPanelProps> = ({
  shots, currentId, framesOf, thumbSource, selfId, canEdit, filmPlaying, onPlayFilm, onImportLumina, onExportLumina, onDuplicate, onSelect, onConvert, onAdd, onDelete, onMove, onReorder, onRename, onUpdateShot,
}) => {
  const { t } = useI18n();
  const tr = t.shots;
  const [editing, setEditing] = useState<string | null>(null);
  const [dragShotId, setDragShotId] = useState<string | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const current = shots.find((s) => s.id === editing) ?? null;
  const btn = 'atelier-icon-btn h-6 w-6 shrink-0 disabled:opacity-40';
  const thumbs = useShotThumbnails(thumbSource ?? null, shots.map((s) => s.id));
  const presence = useShotPresence(selfId);

  if (!shots.length) {
    return (
      <div className="flex h-full flex-col items-start gap-2 p-3 text-xs text-neutral-400" data-testid="shot-strip-empty">
        <p className="leading-snug">{tr.emptyHint}</p>
        <button type="button" className="atelier-btn atelier-btn--primary" disabled={!canEdit} data-testid="shot-convert"
          onClick={onConvert} title={tr.convertHint}>
          <Clapperboard className="h-3.5 w-3.5" />{tr.convert}
        </button>
        <p className="text-[10px] text-neutral-500">{tr.convertHint}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" data-testid="shot-strip">
      <div className="flex shrink-0 items-center gap-1 border-b border-neutral-800 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-neutral-300">{tr.title} · {shots.length}</span>
        {onPlayFilm && (
          <button type="button" className={`${btn} ${filmPlaying ? 'text-amber-300' : ''}`} title={filmPlaying ? tr.stopFilm : tr.playFilm}
            aria-label={filmPlaying ? tr.stopFilm : tr.playFilm} aria-pressed={Boolean(filmPlaying)} data-testid="shot-play-film" onClick={onPlayFilm}>
            {filmPlaying ? <Square className="h-3.5 w-3.5" /> : <Film className="h-3.5 w-3.5" />}
          </button>
        )}
        {onImportLumina && (
          <button type="button" className={btn} disabled={!canEdit} title={tr.importLumina} aria-label={tr.importLumina} data-testid="shot-import-lumina" onClick={onImportLumina}>
            <FileUp className="h-3.5 w-3.5" />
          </button>
        )}
        <button type="button" className={btn} disabled={!canEdit} title={tr.add} aria-label={tr.add} data-testid="shot-add" onClick={onAdd}>
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-1.5">
        {shots.map((shot, index) => {
          const meta = shot.meta?.shot ?? {};
          const active = shot.id === currentId;
          const thumb = thumbs[shot.id] ?? null;
          const isDragging = dragShotId === shot.id;
          const isDropTarget = dropTargetIndex === index && dragShotId !== null && dragShotId !== shot.id;
          return (
            <li key={shot.id} data-testid="shot-tile" data-shot-id={shot.id} data-active={active || undefined}
              draggable={canEdit}
              onDragStart={(e) => {
                if (!canEdit) return;
                setDragShotId(shot.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', shot.id);
              }}
              onDragOver={(e) => {
                if (!canEdit || !dragShotId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropTargetIndex !== index) setDropTargetIndex(index);
              }}
              onDragLeave={() => {
                if (dropTargetIndex === index) setDropTargetIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const dragged = dragShotId || e.dataTransfer.getData('text/plain');
                setDragShotId(null);
                setDropTargetIndex(null);
                if (!canEdit || !dragged || dragged === shot.id) return;
                if (onReorder) {
                  onReorder(dragged, index);
                } else {
                  const from = shots.findIndex((s) => s.id === dragged);
                  if (from >= 0 && from !== index) onMove(dragged, index < from ? -1 : 1);
                }
              }}
              onDragEnd={() => {
                setDragShotId(null);
                setDropTargetIndex(null);
              }}
              className={`group flex items-stretch gap-2 rounded-md border p-1 transition ${active ? 'border-indigo-400/70 bg-indigo-600/15' : 'border-neutral-800 bg-neutral-950/40 hover:border-neutral-700'} ${meta.disabled ? 'opacity-60' : ''} ${isDragging ? 'opacity-40' : ''} ${isDropTarget ? 'ring-2 ring-cyan-400/80' : ''}`}>
              <button type="button" className="flex min-w-0 flex-1 items-stretch gap-2 text-left" onClick={() => onSelect(shot.id)}
                aria-current={active || undefined} title={meta.note || shot.name}>
                <span className="relative flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-neutral-800 text-[10px] text-neutral-500"
                  style={meta.color ? { boxShadow: `inset 3px 0 0 ${meta.color}` } : undefined}>
                  {thumb ? <img src={thumb} alt="" data-testid="shot-thumb" className="h-full w-full object-contain" /> : <Clapperboard className="h-4 w-4" />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col justify-center">
                  <span className="flex items-center gap-1">
                    <span className="rounded bg-neutral-800 px-1 font-mono text-[10px] text-neutral-300">{shotLabel(shot, index)}</span>
                    <span className="truncate text-neutral-100">{shot.name}</span>
                    {(presence[shot.id] ?? []).length > 0 && (
                      <span className="ml-auto flex shrink-0 -space-x-1" data-testid="shot-presence" title={(presence[shot.id] ?? []).map((u) => u.name).join(', ')}>
                        {(presence[shot.id] ?? []).slice(0, 3).map((u) => (
                          <span key={u.userId} className="flex h-4 w-4 items-center justify-center rounded-full border border-neutral-900 text-[9px] font-bold text-neutral-950"
                            style={{ background: u.color }}>{u.name.slice(0, 1)}</span>
                        ))}
                        {(presence[shot.id] ?? []).length > 3 && <span className="pl-1.5 text-[9px] text-neutral-400">+{(presence[shot.id] ?? []).length - 3}</span>}
                      </span>
                    )}
                  </span>
                  <span className="text-[10px] text-neutral-500">{tr.frames.replace('{n}', String(framesOf(shot.id)))}{meta.note ? ` · ${meta.note}` : ''}</span>
                </span>
              </button>
              <span className="flex shrink-0 flex-col justify-center gap-0.5 opacity-70 group-hover:opacity-100">
                <span className="flex gap-0.5">
                  <button type="button" className={btn} disabled={!canEdit || index === 0} title={tr.moveUp} aria-label={tr.moveUp}
                    onClick={() => onMove(shot.id, -1)}><ArrowUp className="h-3 w-3" /></button>
                  <button type="button" className={btn} disabled={!canEdit || index === shots.length - 1} title={tr.moveDown} aria-label={tr.moveDown}
                    onClick={() => onMove(shot.id, 1)}><ArrowDown className="h-3 w-3" /></button>
                </span>
                <span className="flex gap-0.5">
                  <button type="button" className={btn} disabled={!canEdit} title={tr.edit} aria-label={tr.edit} data-testid="shot-edit"
                    onClick={() => setEditing(editing === shot.id ? null : shot.id)}><Pencil className="h-3 w-3" /></button>
                  <button type="button" className={`${btn} hover:!text-rose-400`} disabled={!canEdit} title={`${tr.remove} · ${tr.removeHint}`} aria-label={tr.remove}
                    data-testid="shot-delete" onClick={() => onDelete(shot.id)}><Trash2 className="h-3 w-3" /></button>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {current && canEdit && (
        <ShotEditor key={current.id} shot={current} onRename={(name) => onRename(current.id, name)}
          onExport={onExportLumina ? () => onExportLumina(current.id) : undefined}
          onDuplicate={onDuplicate ? () => onDuplicate(current.id) : undefined}
          onUpdate={(patch) => onUpdateShot(current.id, patch)} onClose={() => setEditing(null)} />
      )}
    </div>
  );
};

const ShotEditor: React.FC<{ shot: LayerModel; onRename(name: string): void; onUpdate(patch: ShotMeta): void; onClose(): void; onExport?: () => void; onDuplicate?: () => void }> = ({ shot, onRename, onUpdate, onClose, onExport, onDuplicate }) => {
  const { t } = useI18n();
  const tr = t.shots;
  const meta = shot.meta?.shot ?? {};
  const [name, setName] = useState(shot.name);
  const [number, setNumber] = useState(meta.number ?? '');
  const [note, setNote] = useState(meta.note ?? '');
  const field = 'atelier-field h-7 w-full min-w-0 px-2';
  const commitText = () => {
    if (name.trim() && name.trim() !== shot.name) onRename(name.trim());
    const next: ShotMeta = { ...meta, number: number.trim() || undefined, note: note || undefined };
    if ((next.number ?? '') !== (meta.number ?? '') || (next.note ?? '') !== (meta.note ?? '')) onUpdate(next);
  };
  return (
    <form className="shrink-0 space-y-1.5 border-t border-neutral-800 p-2" data-testid="shot-editor"
      onSubmit={(e) => { e.preventDefault(); commitText(); onClose(); }}>
      <div className="grid grid-cols-[4.5rem_1fr] gap-1.5">
        <label className="flex flex-col gap-0.5 text-[10px] text-neutral-500">{tr.number}
          <input className={field} value={number} maxLength={SHOT_NUMBER_MAX} placeholder={tr.numberPlaceholder} data-testid="shot-number"
            onChange={(e) => setNumber(e.target.value)} onBlur={commitText} />
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] text-neutral-500">{tr.rename}
          <input className={field} value={name} maxLength={80} data-testid="shot-name" onChange={(e) => setName(e.target.value)} onBlur={commitText} />
        </label>
      </div>
      <label className="flex flex-col gap-0.5 text-[10px] text-neutral-500">{tr.note}
        <textarea className="atelier-field min-h-[3rem] w-full px-2 py-1" value={note} maxLength={SHOT_NOTE_MAX}
          onChange={(e) => setNote(e.target.value)} onBlur={commitText} />
      </label>
      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label={tr.color}>
        <span className="mr-1 text-[10px] text-neutral-500">{tr.color}</span>
        <button type="button" role="radio" aria-checked={!meta.color} title={tr.noColor} onClick={() => onUpdate({ ...meta, color: null })}
          className={`h-4 w-4 rounded-full border ${!meta.color ? 'border-white' : 'border-neutral-600'} bg-neutral-800`} />
        {STORYBOARD_COLOR_TAGS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={meta.color === c} aria-label={c} onClick={() => onUpdate({ ...meta, color: c })}
            className={`h-4 w-4 rounded-full border ${meta.color === c ? 'border-white' : 'border-transparent'}`} style={{ background: c }} />
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-[11px] text-neutral-300">
        <input type="checkbox" className="accent-indigo-500" checked={Boolean(meta.disabled)} onChange={(e) => onUpdate({ ...meta, disabled: e.target.checked || undefined })} />
        {tr.skip}
      </label>
      <div className="flex gap-1">
        {onDuplicate && (
          <button type="button" className="atelier-btn flex-1 justify-center" data-testid="shot-duplicate" onClick={onDuplicate}>
            <Copy className="h-3.5 w-3.5" />{tr.duplicate}
          </button>
        )}
        {onExport && (
          <button type="button" className="atelier-btn flex-1 justify-center" data-testid="shot-export-lumina" onClick={onExport}>
            <FileDown className="h-3.5 w-3.5" />{tr.exportLumina}
          </button>
        )}
      </div>
    </form>
  );
};
