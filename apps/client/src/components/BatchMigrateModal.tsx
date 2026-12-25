import { pickable } from '../utils/webApp';
import { ArrowLeftRight, Upload, X } from 'lucide-react';
import JSZip from 'jszip';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import {
  BATCH_MIGRATION_NOTES,
  BATCH_MIGRATION_NOTE_PREFIXES,
  runBatchProjectMigration,
  type BatchMigrationItemStatus,
  type BatchMigrationSummary,
} from '../engine/batchProjectMigrator';
import { decodeClipSummaryItemFromNote, formatClipImportSummaryItem } from '../engine/clipProjectImporter';
import { LUMINA_MIMETYPE } from '../engine/LuminaProjectEngine';
import { decodeProcreateSummaryItemFromNote, formatProcreateImportSummaryItem } from '../engine/procreateImporter';
import { canvasBusyLock } from '../services/canvasBusyLock';
import { AtelierModal, modalButton } from './AtelierModal';
import { OverlayPresence } from './OverlayPresence';

interface BatchMigrateModalProps {
  open: boolean;
  onClose: () => void;
}

interface DesktopExportFolder {
  pickDirectory: (title?: string) => Promise<{ canceled: boolean; dirId?: string }>;
  writeFile: (dirId: string, fileName: string, data: Uint8Array) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  closeDirectory: (dirId: string) => Promise<boolean>;
}

type OutputDestination = 'folder' | 'zip';

const statusClasses: Record<BatchMigrationItemStatus, string> = {
  success: 'bg-emerald-500/15 text-emerald-300',
  fallback: 'bg-amber-500/15 text-amber-300',
  skipped: 'bg-neutral-800 text-neutral-300',
  failed: 'bg-rose-500/15 text-rose-300',
  cancelled: 'bg-neutral-800 text-neutral-300',
};

function getExportFolder() {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { atelierDesktop?: { exportFolder?: DesktopExportFolder } }).atelierDesktop?.exportFolder;
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

export function BatchMigrateModal({ open, onClose }: BatchMigrateModalProps) {
  const { t } = useI18n();
  const labels = t.batchMigrate;
  const folderBridge = getExportFolder();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const [queue, setQueue] = useState<Array<{ id: string; file: File }>>([]);
  const [destination, setDestination] = useState<OutputDestination>(() => folderBridge ? 'folder' : 'zip');
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; detail: string; fileName?: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [summary, setSummary] = useState<BatchMigrationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = progress !== null;

  useEffect(() => () => abortRef.current?.abort(), []);

  function addFiles(files: FileList | null) {
    if (!files?.length || abortRef.current) return;
    const entries = Array.from(files, (file) => ({ id: String(nextId.current++), file }));
    setError(null);
    setQueue((previous) => [...previous, ...entries]);
  }

  function cancel() {
    const controller = abortRef.current;
    if (!controller || controller.signal.aborted) return;
    controller.abort();
    setCancelling(true);
  }

  function localizeNote(note: string): string {
    if (note === BATCH_MIGRATION_NOTES.unsupported) return labels.notes.unsupported;
    if (note === BATCH_MIGRATION_NOTES.empty) return labels.notes.empty;
    if (note === BATCH_MIGRATION_NOTES.unknown) return labels.notes.unknown;
    for (const key of Object.keys(BATCH_MIGRATION_NOTE_PREFIXES) as Array<keyof typeof BATCH_MIGRATION_NOTE_PREFIXES>) {
      const prefix = BATCH_MIGRATION_NOTE_PREFIXES[key];
      if (!note.startsWith(prefix)) continue;
      const value = note.slice(prefix.length);
      if (key === 'skippedItems') {
        const clipItem = decodeClipSummaryItemFromNote(value);
        if (clipItem) return labels.notes[key] + formatClipImportSummaryItem(clipItem, t.navbar);
        const procreateItem = decodeProcreateSummaryItemFromNote(value);
        if (procreateItem) return labels.notes[key] + formatProcreateImportSummaryItem(procreateItem, t.navbar);
      }
      return labels.notes[key] + value;
    }
    return note;
  }

  async function start() {
    if (abortRef.current || canvasBusyLock.isLocked() || queue.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setDragging(false);
    setCancelling(false);
    setFinalizing(false);
    const toFolder = destination === 'folder' ? folderBridge : undefined;
    const initialDetail = toFolder ? labels.pickFolder : labels.stages.reading;
    setProgress({ percent: 0, detail: initialDetail });
    let pickedDirId: string | undefined;
    const downloads: Array<{ name: string; bytes: Uint8Array }> = [];
    const busyLock = canvasBusyLock.acquire({
      reason: 'export-critical',
      messageKey: 'batchMigrate',
      progress: 0,
      detail: initialDetail,
      timeoutMs: Math.max(120_000, queue.length * 45_000),
      onCancel: cancel,
    });

    function updateProgress(percent: number, detail: string, fileName?: string) {
      setProgress({ percent, detail, fileName });
      busyLock.update({ progress: percent, detail: fileName ? fileName + ' · ' + detail : detail });
    }

    try {
      if (toFolder) {
        const pick = await toFolder.pickDirectory(labels.pickFolder);
        pickedDirId = pick.dirId;
        if (pick.canceled && !controller.signal.aborted) return;
        if (!pickedDirId && !controller.signal.aborted) throw new Error(labels.outputError);
      }

      const result = await runBatchProjectMigration({
        items: queue.map(({ id, file }) => ({
          id, name: file.name, size: file.size,
          readBytes: async () => new Uint8Array(await file.arrayBuffer()),
        })),
        signal: controller.signal,
        onProgress: ({ percent, fileName, stage }) => {
          updateProgress(Math.floor(toFolder ? percent : percent * 0.9), labels.stages[stage], fileName);
        },
        writeOutput: async (name, bytes) => {
          if (toFolder && pickedDirId) {
            const write = await toFolder.writeFile(pickedDirId, name, bytes);
            if (!write.ok) throw new Error(write.error || labels.outputError);
            return write.filePath;
          }
          downloads.push({ name, bytes });
        },
      });
      setSummary(result);

      if (downloads.length > 0) {
        setFinalizing(true);
        busyLock.update({ onCancel: null });
        if (downloads.length === 1 && !folderBridge) {
          const [{ name, bytes }] = downloads;
          download(new Blob([bytes as BlobPart], { type: LUMINA_MIMETYPE }), name);
        } else {
          const zip = new JSZip();
          for (const { name, bytes } of downloads) zip.file(name, bytes);
          updateProgress(90, labels.stages.zip);
          const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, ({ percent }) => {
            updateProgress(90 + Math.floor(percent / 10), labels.stages.zip);
          });
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
          download(blob, 'lumina-migrated-' + timestamp + '.zip');
        }
      }
      if (!toFolder && (downloads.length > 0 || !result.aborted)) updateProgress(100, labels.stages.writing);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : labels.outputError);
    } finally {
      try {
        if (toFolder && pickedDirId) await toFolder.closeDirectory(pickedDirId);
      } catch {
        // The desktop window may have closed the session.
      } finally {
        busyLock.release();
        abortRef.current = null;
        setProgress(null);
      }
    }
  }

  const totals = summary ? [
    { label: labels.total, count: summary.total, style: 'bg-neutral-800 text-neutral-200' },
    { label: labels.status.success, count: summary.succeeded, style: statusClasses.success },
    { label: labels.status.fallback, count: summary.withFallback, style: statusClasses.fallback },
    { label: labels.status.skipped, count: summary.skipped, style: statusClasses.skipped },
    { label: labels.status.failed, count: summary.failed, style: statusClasses.failed },
    ...(summary.cancelled ? [{ label: labels.status.cancelled, count: summary.cancelled, style: statusClasses.cancelled }] : []),
  ] : [];

  return (
    <div data-batch-migrate-modal className={running ? 'contents [&_.atelier-modal-backdrop]:z-[96]' : 'contents'}>
      <OverlayPresence open={open}>
        <AtelierModal
          width="lg"
          title={labels.title}
          subtitle={labels.subtitle}
          icon={<ArrowLeftRight />}
          onClose={() => { if (!abortRef.current) onClose(); }}
          footer={running ? (
            <button
              type="button"
              className={modalButton.danger}
              data-testid="batch-migrate-cancel-btn"
              onClick={cancel}
              disabled={cancelling || finalizing}
            >
              {cancelling && !finalizing ? labels.cancelling : labels.cancel}
            </button>
          ) : (
            <>
              <button type="button" className={modalButton.secondary} onClick={onClose}>{t.common.close}</button>
              {summary ? (
                <button type="button" className={modalButton.primary} onClick={() => {
                  setSummary(null);
                  setQueue([]);
                  setError(null);
                  inputRef.current?.click();
                }}>{labels.pickAgain}</button>
              ) : (
                <button
                  type="button"
                  data-testid="batch-migrate-start-btn"
                  className={modalButton.primary}
                  onClick={() => void start()}
                  disabled={queue.length === 0}
                >
                  {labels.start}
                </button>
              )}
            </>
          )}
        >
          <input
            type="file"
            multiple
            accept={pickable('.clip,.kra,.ora,.procreate')}
            hidden
            ref={inputRef}
            data-testid="batch-migrate-file-input"
            onChange={(event) => {
              addFiles(event.currentTarget.files);
              event.currentTarget.value = '';
            }}
          />
          {error && <p className="mb-3 rounded-lg bg-rose-500/15 p-2 text-rose-300" role="alert">{error}</p>}
          {progress ? (
            <div className="space-y-2">
              <p role="status" className="break-words text-neutral-200">
                {progress.detail}{progress.fileName && ' · ' + progress.fileName}
              </p>
              <div className="flex items-center gap-3">
                <progress value={progress.percent} max={100} aria-label={labels.title} className="h-2 min-w-0 flex-1 accent-indigo-500" />
                <span className="tabular-nums text-neutral-300">{progress.percent}%</span>
              </div>
            </div>
          ) : summary ? (
            <div className="space-y-3" data-testid="batch-migrate-summary">
              <div className="flex flex-wrap gap-2">
                {totals.map(({ label, count, style }) => (
                  <span key={label} className={'rounded-full px-2.5 py-1 tabular-nums ' + style}>{label} {count}</span>
                ))}
              </div>
              <ul className="divide-y divide-neutral-800 rounded-lg border border-neutral-800">
                {summary.results.map((item, index) => (
                  <li
                    key={item.id}
                    data-testid={'batch-migrate-row-' + index}
                    data-migration-status={item.status}
                    className="space-y-1.5 px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                      <p className="min-w-0 flex-1 break-words text-neutral-100" title={item.outputPath}>
                        {item.sourceName}{item.outputName && ' → ' + item.outputName}
                      </p>
                      <span className={'rounded-full px-2 py-0.5 ' + statusClasses[item.status]}>{labels.status[item.status]}</span>
                    </div>
                    {typeof item.layerCount === 'number' && (
                      <p className="text-neutral-400">{labels.layers.replace('{count}', String(item.layerCount))}</p>
                    )}
                    {item.notes.length > 0 && (
                      <ul className="list-disc space-y-0.5 break-words pl-4 text-neutral-300">
                        {item.notes.slice(0, 3).map((note, noteIndex) => <li key={noteIndex}>{localizeNote(note)}</li>)}
                        {item.notes.length > 3 && <li>+{item.notes.length - 3}</li>}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className={'flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 ' + (dragging ? 'border-indigo-400 bg-indigo-500/10' : 'border-neutral-700')}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                  setDragging(true);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setDragging(false);
                  addFiles(event.dataTransfer.files);
                }}
              >
                <p className="text-neutral-300">{labels.dropFiles}</p>
                <button
                  type="button"
                  className={modalButton.secondary}
                  data-testid="batch-migrate-pick-btn"
                  onClick={() => inputRef.current?.click()}
                >
                  <Upload aria-hidden="true" className="mr-1.5 inline h-3.5 w-3.5" />{labels.pickFiles}
                </button>
              </div>

              {queue.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-neutral-300">{labels.queued.replace('{count}', String(queue.length))}</span>
                    <button type="button" className={modalButton.secondary} onClick={() => setQueue([])}>{labels.clear}</button>
                  </div>
                  <ul className="max-h-40 divide-y divide-neutral-800 overflow-y-auto rounded-lg border border-neutral-800">
                    {queue.map(({ id, file }) => (
                      <li key={id} className="flex items-center justify-between gap-2 px-3 py-1">
                        <span className="min-w-0 truncate text-neutral-200" title={file.name}>{file.name}</span>
                        <button
                          type="button"
                          className="atelier-icon-btn h-7 w-7 shrink-0"
                          aria-label={labels.remove.replace('{name}', () => file.name)}
                          onClick={() => setQueue((files) => files.filter((entry) => entry.id !== id))}
                        >
                          <X aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {folderBridge ? (
                <fieldset className="flex flex-wrap gap-x-4 gap-y-2 rounded-lg border border-neutral-800 px-3 pb-3 pt-1 text-neutral-200">
                  <legend className="px-1 text-neutral-400">{labels.destination}</legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={destination === 'folder'} onChange={() => setDestination('folder')} className="accent-indigo-500" />
                    {labels.folder}
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={destination === 'zip'} onChange={() => setDestination('zip')} className="accent-indigo-500" />
                    {labels.zip}
                  </label>
                </fieldset>
              ) : (
                <p className="text-neutral-400">{labels.downloadHint}</p>
              )}
            </div>
          )}
        </AtelierModal>
      </OverlayPresence>
    </div>
  );
}
