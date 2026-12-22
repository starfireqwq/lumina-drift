import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Camera, Check, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { CanvasSnapshotError, canvasSnapshotStore, MAX_CANVAS_SNAPSHOTS, type CanvasSnapshotEntry } from '../engine/canvasSnapshots';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierConfirm } from './atelierDialogStore';
import { restoreChangesNothing, type PreparedRestore } from './workspace/useCanvasSnapshots';

export interface CanvasSnapshotsModalProps {
  onClose: () => void;
  canvasId: string;
  canvasWidth: number;
  canvasHeight: number;
  /** Several painters: the snapshots are this painter's own */
  isRoom: boolean;
  readOnly: boolean;
  /** How the canvas looks now */
  currentPreview: string | null;
  onCapture: (name: string) => Promise<void>;
  onPrepareRestore: (entry: CanvasSnapshotEntry) => Promise<PreparedRestore>;
  onRestore: (prepared: PreparedRestore) => Promise<void>;
}

type Busy = 'capture' | 'compare' | 'restore' | null;

export const CanvasSnapshotsModal: React.FC<CanvasSnapshotsModalProps> = ({
  onClose, canvasId, canvasWidth, canvasHeight, isRoom, readOnly, currentPreview, onCapture, onPrepareRestore, onRestore,
}) => {
  const { t } = useI18n();
  const sn = t.canvasSnapshots;
  useSyncExternalStore(canvasSnapshotStore.subscribe, canvasSnapshotStore.getRevision, canvasSnapshotStore.getRevision);
  const snapshots = canvasSnapshotStore.list(canvasId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [split, setSplit] = useState(50);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedRestore | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const selected = snapshots.find((s) => s.id === selectedId) ?? snapshots[0] ?? null;
  const full = snapshots.length >= MAX_CANVAS_SNAPSHOTS;

  const explain = (error: unknown) => {
    console.warn('[Snapshots]', error);
    setMessage(error instanceof CanvasSnapshotError
      ? (error.code === 'full' ? sn.full.replace('{max}', String(MAX_CANVAS_SNAPSHOTS)) : sn.storageFailed)
      : sn.failed);
  };
  const work = async (kind: Busy, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setMessage(null);
    try {
      await task();
    } catch (error) {
      explain(error);
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => { canvasSnapshotStore.load(canvasId).catch(explain); }, [canvasId]);

  const capture = () => work('capture', async () => {
    const used = new Set(snapshots.map((s) => s.name));
    let n = snapshots.length + 1;
    while (used.has(`${sn.defaultPrefix} ${n}`)) n++;
    await onCapture(`${sn.defaultPrefix} ${n}`);
    setSelectedId(canvasSnapshotStore.list(canvasId)[0]?.id ?? null);
  });
  const prepare = (entry: CanvasSnapshotEntry) => work('compare', async () => {
    const next = await onPrepareRestore(entry);
    if (restoreChangesNothing(next) && !next.plan.skipped.length) setMessage(sn.sameAsNow);
    else setPrepared(next);
  });
  const restore = () => prepared && work('restore', async () => {
    try {
      await onRestore(prepared);
      setMessage(sn.restored);
    } finally {
      setPrepared(null);
    }
  });
  const remove = async (entry: CanvasSnapshotEntry) => {
    if (await atelierConfirm(sn.deleteConfirm.replace('{name}', () => entry.name), { tone: 'danger' })) {
      await work(null, async () => { await canvasSnapshotStore.remove(canvasId, entry.id); });
    }
  };
  const finishRename = () => {
    const next = renaming;
    setRenaming(null);
    if (next?.name.trim()) void work(null, async () => { await canvasSnapshotStore.rename(canvasId, next.id, next.name); });
  };

  const changeNames = { added: sn.changeAdded, removed: sn.changeRemoved, content: sn.changeContent, settings: sn.changeSettings };
  const status = busy === 'capture' ? sn.capturing : busy === 'compare' ? sn.comparing : busy === 'restore' ? sn.restoring : message;

  const list = (
    <div className="flex min-h-0 flex-col gap-1.5 md:max-h-[56vh] md:overflow-y-auto md:pr-1">
      {snapshots.map((item) => (
        <div
          key={item.id}
          data-testid={`snapshot-item-${item.id}`}
          className={`flex items-center gap-2 rounded-xl border p-1.5 transition ${
            selected?.id === item.id ? 'border-indigo-400/80 bg-indigo-500/15' : 'border-neutral-800 bg-neutral-950/60 hover:border-neutral-600'}`}
        >
          <button type="button" onClick={() => setSelectedId(item.id)} aria-pressed={selected?.id === item.id} aria-label={item.name} className="h-11 w-14 shrink-0">
            {item.previewDataUrl && <img src={item.previewDataUrl} alt="" className="h-full w-full rounded border border-neutral-700 bg-neutral-800 object-contain" />}
          </button>
          {renaming?.id === item.id ? (
            <>
              <input
                autoFocus
                data-testid="snapshot-rename-input"
                value={renaming.name}
                maxLength={60}
                aria-label={sn.rename}
                onChange={(e) => setRenaming({ id: item.id, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') finishRename();
                  else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null); }
                }}
                className="atelier-field h-7 min-w-0 flex-1 px-2 text-xs"
              />
              <button type="button" aria-label={t.common.confirm} onClick={finishRename} className="atelier-icon-btn h-7 w-7 shrink-0"><Check className="h-3.5 w-3.5" /></button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setSelectedId(item.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-xs font-medium text-neutral-100">{item.name}</span>
                <span className="block truncate text-[10px] text-neutral-400">
                  {new Date(item.createdAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {item.layers.filter((l) => l.model.layerType !== 'mask').length} {sn.layersUnit}
                </span>
              </button>
              <button type="button" title={sn.rename} aria-label={sn.rename} data-testid="snapshot-rename-btn" disabled={Boolean(busy)}
                onClick={() => setRenaming({ id: item.id, name: item.name })} className="atelier-icon-btn h-7 w-7 shrink-0"><Pencil className="h-3.5 w-3.5" /></button>
              <button type="button" title={sn.delete} aria-label={sn.delete} data-testid="snapshot-delete-btn" disabled={Boolean(busy)}
                onClick={() => void remove(item)} className="atelier-icon-btn h-7 w-7 shrink-0 hover:text-rose-400"><Trash2 className="h-3.5 w-3.5" /></button>
            </>
          )}
        </div>
      ))}
    </div>
  );

  const comparison = selected && (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="relative flex h-[38vh] items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950 md:h-[50vh]">
        {/* Both lie in a box of the canvas's shape, so the dividing line cuts them at the same place */}
        <div className="relative max-h-full max-w-full" style={{ aspectRatio: `${canvasWidth} / ${canvasHeight}`, ...(canvasWidth > canvasHeight ? { width: '100%' } : { height: '100%' }) }}>
          {currentPreview && <img src={currentPreview} alt={sn.currentLabel} draggable={false} className="absolute inset-0 h-full w-full select-none object-contain" />}
          <div className="absolute inset-0 bg-neutral-950" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
            {selected.previewDataUrl && <img src={selected.previewDataUrl} alt={selected.name} draggable={false} className="h-full w-full select-none object-contain" />}
          </div>
          <div className="pointer-events-none absolute bottom-0 top-0 w-0.5 -translate-x-1/2 bg-indigo-400 shadow-[0_0_8px_rgba(129,140,248,0.9)]" style={{ left: `${split}%` }} />
        </div>
        <span className="pointer-events-none absolute left-2 top-2 max-w-[45%] truncate rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-indigo-200">{selected.name}</span>
        <span className="pointer-events-none absolute right-2 top-2 max-w-[45%] truncate rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-neutral-200">{sn.currentLabel}</span>
      </div>
      <input type="range" data-testid="snapshot-split-slider" aria-label={sn.splitSlider} min={0} max={100} value={split}
        onChange={(e) => setSplit(Number(e.target.value))} className="w-full accent-indigo-400" />
    </div>
  );

  const review = prepared && (
    <div data-testid="snapshot-restore-review" className="space-y-3">
      <p className="text-neutral-200">{restoreChangesNothing(prepared) ? sn.nothingAllowed : sn.reviewIntro.replace('{name}', () => prepared.entry.name)}</p>
      {(prepared.plan.rows.length > 0 || prepared.plan.layoutChanged) && (
        <ul className="max-h-[40vh] space-y-1 overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-950/60 p-2">
          {prepared.plan.rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2 px-1 py-0.5">
              <span className="min-w-0 truncate text-neutral-100">{row.name}</span>
              <span className={`shrink-0 text-[11px] ${row.changes.includes('removed') ? 'text-rose-300' : row.changes.includes('added') ? 'text-emerald-300' : 'text-neutral-400'}`}>
                {row.changes.map((change) => changeNames[change]).join(sn.changeSeparator)}
              </span>
            </li>
          ))}
          {prepared.plan.layoutChanged && <li className="px-1 py-0.5 text-neutral-400">{sn.changeOrder}</li>}
        </ul>
      )}
      {prepared.plan.skipped.length > 0 && (
        <div data-testid="snapshot-restore-skipped" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2 text-amber-200">
          <p className="font-medium">{sn.skippedTitle}</p>
          <ul className="mt-1 max-h-[16vh] space-y-0.5 overflow-y-auto">
            {prepared.plan.skipped.map((layer) => (
              <li key={layer.id} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{layer.name}</span>
                <span className="shrink-0 text-[11px]">{layer.reason === 'locked' ? sn.skippedLocked : sn.skippedPermission}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {prepared.resized && <p className="text-amber-300">{sn.resized.replace('{size}', `${prepared.entry.width}×${prepared.entry.height}`)}</p>}
      <p className="text-neutral-400">{sn.oneUndo}</p>
    </div>
  );

  return (
    <div data-testid="canvas-snapshots-modal" className="contents">
      <AtelierModal
        title={sn.title}
        icon={<Camera />}
        subtitle={isRoom ? sn.onlyYou : `${snapshots.length} / ${MAX_CANVAS_SNAPSHOTS}`}
        width="2xl"
        onClose={() => { if (busy !== 'restore') onClose(); }}
        closeOnEsc={!renaming}
        footer={
          <>
            <span role="status" data-testid="snapshot-status" className={`mr-auto min-w-0 flex-1 text-[11px] text-neutral-300 ${busy ? 'animate-pulse' : ''}`}>{status}</span>
            {prepared ? (
              <>
                <button type="button" disabled={Boolean(busy)} onClick={() => setPrepared(null)} className={modalButton.secondary}>{t.common.cancel}</button>
                <button type="button" data-testid="snapshot-restore-confirm" disabled={Boolean(busy) || restoreChangesNothing(prepared)} onClick={restore} className={modalButton.primary}>
                  <RotateCcw className="h-3.5 w-3.5" />{sn.restore}
                </button>
              </>
            ) : (
              <>
                {selected && (
                  <button type="button" data-testid="snapshot-restore-btn" disabled={Boolean(busy) || readOnly} onClick={() => prepare(selected)} className={modalButton.secondary}>
                    {sn.restore}…
                  </button>
                )}
                <button type="button" data-testid="snapshot-capture-btn" disabled={Boolean(busy) || full} title={full ? sn.full.replace('{max}', String(MAX_CANVAS_SNAPSHOTS)) : undefined}
                  onClick={capture} className={modalButton.primary}>
                  <Camera className="h-3.5 w-3.5" />{sn.capture}
                </button>
              </>
            )}
          </>
        }
      >
        {review ?? (snapshots.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-neutral-400">
            <Camera className="h-8 w-8 text-neutral-600" />
            <p>{sn.empty}</p>
          </div>
        ) : (
          <div className="flex flex-col-reverse gap-3 md:grid md:grid-cols-[240px_1fr]">
            {list}
            {comparison}
          </div>
        ))}
      </AtelierModal>
    </div>
  );
};
