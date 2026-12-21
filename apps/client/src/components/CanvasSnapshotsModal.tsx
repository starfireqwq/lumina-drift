import React, { useState, useSyncExternalStore } from 'react';
import { Camera, Columns2, RotateCcw, Trash2, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { canvasSnapshotStore, type CanvasSnapshotEntry } from '../engine/canvasSnapshots';

export interface CanvasSnapshotsModalProps {
  isOpen: boolean;
  onClose: () => void;
  canvasId: string;
  currentPreviewDataUrl: string | null;
  onCaptureSnapshot: (name: string) => Promise<void>;
  onRestoreSnapshot: (entry: CanvasSnapshotEntry) => Promise<void>;
}

export const CanvasSnapshotsModal: React.FC<CanvasSnapshotsModalProps> = ({
  isOpen,
  onClose,
  canvasId,
  currentPreviewDataUrl,
  onCaptureSnapshot,
  onRestoreSnapshot,
}) => {
  const { t } = useI18n();
  const sn = t.canvasSnapshots;
  useSyncExternalStore(canvasSnapshotStore.subscribe, canvasSnapshotStore.getRevision, canvasSnapshotStore.getRevision);
  const snapshots = canvasSnapshotStore.list(canvasId);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [splitPercent, setSplitPercent] = useState(50);
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const selected = snapshots.find((s) => s.id === selectedId) ?? snapshots[0] ?? null;

  const handleCapture = async () => {
    setBusy(true);
    try {
      const label = `${sn.defaultPrefix} #${snapshots.length + 1}`;
      await onCaptureSnapshot(label);
      const newest = canvasSnapshotStore.list(canvasId)[0];
      if (newest) setSelectedId(newest.id);
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (entry: CanvasSnapshotEntry) => {
    setBusy(true);
    try {
      await onRestoreSnapshot(entry);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="canvas-snapshots-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-neutral-700/80 bg-neutral-900 text-neutral-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold">{sn.title}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="snapshot-capture-btn"
              disabled={busy}
              onClick={handleCapture}
              className="flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <Camera className="h-3.5 w-3.5" />
              <span>{sn.capture}</span>
            </button>
            <button type="button" onClick={onClose} className="atelier-icon-btn h-7 w-7" aria-label={t.common.close}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-4 md:grid-cols-[220px_1fr]">
          {/* Snapshot list */}
          <div className="flex flex-col gap-1.5 overflow-y-auto pr-1">
            {snapshots.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-700 p-4 text-center text-xs text-neutral-400">
                {sn.empty}
              </div>
            ) : (
              snapshots.map((item) => {
                const active = selected?.id === item.id;
                return (
                  <div
                    key={item.id}
                    data-testid={`snapshot-item-${item.id}`}
                    onClick={() => setSelectedId(item.id)}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border p-1.5 transition ${
                      active ? 'border-emerald-400/80 bg-emerald-500/15' : 'border-neutral-800 bg-neutral-950/60 hover:border-neutral-600'
                    }`}
                  >
                    <img
                      src={item.previewDataUrl}
                      alt={item.name}
                      className="h-11 w-14 shrink-0 rounded border border-neutral-700 bg-neutral-800 object-contain"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-neutral-100">{item.name}</div>
                      <div className="text-[10px] text-neutral-400">
                        {new Date(item.createdAt).toLocaleTimeString()} · {item.layers.length} {sn.layersUnit}
                      </div>
                    </div>
                    <button
                      type="button"
                      title={sn.delete}
                      onClick={(e) => { e.stopPropagation(); canvasSnapshotStore.remove(canvasId, item.id); }}
                      className="atelier-icon-btn h-6 w-6 text-neutral-400 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Split comparison & restore pane */}
          <div className="flex flex-col gap-2 rounded-xl border border-neutral-800 bg-neutral-950/60 p-3">
            {selected ? (
              <>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-neutral-200">
                    <Columns2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{sn.compareLabel}</span>
                  </span>
                  <button
                    type="button"
                    data-testid="snapshot-restore-btn"
                    disabled={busy}
                    onClick={() => handleRestore(selected)}
                    className="flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{sn.restore}</span>
                  </button>
                </div>

                <div className="relative flex min-h-[240px] flex-1 items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900">
                  {currentPreviewDataUrl && (
                    <img
                      src={currentPreviewDataUrl}
                      alt={sn.currentLabel}
                      className="max-h-[46vh] max-w-full select-none object-contain"
                    />
                  )}
                  <div
                    className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                  >
                    <img
                      src={selected.previewDataUrl}
                      alt={selected.name}
                      className="max-h-[46vh] max-w-full select-none object-contain"
                    />
                  </div>
                  <div
                    className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                    style={{ left: `${splitPercent}%` }}
                  />
                  <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-emerald-200">
                    {selected.name}
                  </span>
                  <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-neutral-200">
                    {sn.currentLabel}
                  </span>
                </div>

                <label className="flex items-center gap-2 text-[11px] text-neutral-400">
                  <span>{sn.splitSlider}</span>
                  <input
                    type="range"
                    data-testid="snapshot-split-slider"
                    min={0}
                    max={100}
                    value={splitPercent}
                    onChange={(e) => setSplitPercent(Number(e.target.value))}
                    className="flex-1 accent-emerald-400"
                  />
                  <span className="w-9 text-right font-mono text-neutral-200">{splitPercent}%</span>
                </label>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-neutral-400">
                <Camera className="h-8 w-8 text-neutral-600" />
                <p>{sn.emptyHint}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
