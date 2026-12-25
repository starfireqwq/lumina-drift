import { pickable } from '../utils/webApp';
import JSZip from 'jszip';
import { Layers, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CanvasModel } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { AutoActionStepError, getSharedAutoActionStore, type AutoAction } from '../engine/ActionRecorder';
import {
  BATCH_AUTO_ACTION_SUPPORTED_EXTENSIONS, isBatchActionSourceFileName, runBatchAutoActionOnFiles,
  type BatchFileAutoActionSummary, type BatchFileOptions, type BatchFileOutputFormat, type BatchFileProgress,
  type BatchLayerProgress, type BatchLayerSummary, type BatchLayerTarget, type OffscreenBatchLayer,
} from '../engine/batchAutoActionRunner';
import { ExportEngine } from '../engine/ExportEngine';
import { listAllExportPresets } from '../engine/exportPresets';
import { canvasBusyLock } from '../services/canvasBusyLock';
import { AtelierModal, modalButton } from './AtelierModal';
import { describeAutoActionError, describeAutoActionStep, formatAutoActionLabel } from './autoActionLabels';

type BatchMode = 'layers' | 'files';
type BatchSummary = BatchLayerSummary | BatchFileAutoActionSummary;

export interface BatchAutoActionModalProps {
  open: boolean;
  onClose: () => void;
  initialActionId?: string;
  initialMode?: BatchMode;
  hasCanvas?: boolean;
  readOnly?: boolean;
  layerTargets?: readonly BatchLayerTarget[];
  selectedLayerIds?: readonly string[];
  onRunLayerBatch?: (params: {
    action: AutoAction;
    targets: BatchLayerTarget[];
    signal: AbortSignal;
    onProgress: (progress: BatchLayerProgress) => void;
  }) => Promise<BatchLayerSummary>;
}

interface DesktopExportFolder {
  pickDirectory(title?: string): Promise<{ canceled: boolean; dirId?: string }>;
  writeFile(dirId: string, name: string, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }>;
  closeDirectory(dirId: string): Promise<boolean>;
}

const fieldClass = 'w-full rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-2 text-sm text-neutral-100';
const listClass = 'max-h-44 space-y-1 overflow-auto rounded-lg border border-neutral-800 bg-neutral-950/50 p-2';
const statusClass = {
  success: 'text-emerald-300', skipped: 'text-neutral-400', failed: 'text-rose-300', cancelled: 'text-amber-300',
};
const resizeUndoNotice = {
  'zh-TW': 'Ctrl+Z 可回復這批的圖層編輯。畫布尺寸與裁切超出的內容無法回復。',
  'zh-CN': 'Ctrl+Z 可撤销这批的图层编辑。画布尺寸及裁切范围外的内容无法恢复。',
  'en-US': 'Ctrl+Z undoes the layer edits. Canvas dimensions and cropped content cannot be restored.',
  'ja-JP': 'Ctrl+Z でレイヤー編集を取り消せます。キャンバスのサイズと切り取られた内容は復元できません。',
};

const encodePresetOutput: NonNullable<BatchFileOptions['encodeOutput']> = async (doc, output, source, signal) => {
  if (['lumina', 'ora', 'psd', 'merged_png', 'transparent_png', 'jpeg', 'webp', 'bmp', 'tga'].includes(output.format)) return;
  const [{ encodeItemsWithBatchConfig }, { DEFAULT_EXPORT_PROTECTION }, { createDefaultExportImageOptions }] = await Promise.all([
    import('../engine/batchExport'), import('../engine/exportWatermark'), import('./ExportImageSettingsPanel'),
  ]);
  if (signal?.aborted) throw new AutoActionStepError('cancelled');
  const { width, height, dpi, unit, bgColor } = doc;
  const canvas: CanvasModel = {
    width, height, dpi, unit, bgColor, title: doc.title || source.name, accessMode: 'invite',
    id: doc.layers[0]?.layer.canvasId ?? '', ownerId: '', inviteCode: null, roomPassHash: null,
    latestSeq: 0, createdAt: 0, updatedAt: 0,
  };
  const surface = (entry: OffscreenBatchLayer) => {
    const element = document.createElement('canvas');
    if (entry.rgba.length === width * height * 4) {
      element.width = width;
      element.height = height;
      const ctx = element.getContext('2d');
      if (!ctx) throw new AutoActionStepError('export_failed');
      ctx.putImageData(new ImageData(new Uint8ClampedArray(entry.rgba), width, height), 0, 0);
    } else {
      element.width = element.height = 1;
    }
    return element;
  };
  const items = doc.layers.flatMap((entry) => {
    const { layer, vectorStrokes } = entry;
    if (layer.layerType === 'mask') return [];
    const mask = doc.layers.find((candidate) => candidate.layer.layerType === 'mask' && candidate.layer.parentId === layer.id);
    return [{
      layer, vectorStrokes, canvas: surface(entry),
      mask: mask && {
        id: mask.layer.id, canvas: surface(mask), enabled: mask.layer.isVisible, inverted: Boolean(mask.layer.meta?.maskInverted),
      },
    }];
  });
  const { format, preset } = output;
  const { blob } = await encodeItemsWithBatchConfig({
    canvas, items, filename: source.name,
    config: {
      format, imageOpts: preset?.imageOpts ?? createDefaultExportImageOptions(width, height, dpi),
      bakePaper: false, cmykOpts: preset?.cmykOpts, protection: preset?.protection ?? DEFAULT_EXPORT_PROTECTION,
      namingTemplate: '{canvas}',
    },
  });
  return new Uint8Array(await blob.arrayBuffer());
};

function packageBatchOutputs(zip: JSZip, signal: AbortSignal, onProgress: (percent: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const stream = zip.generateInternalStream({ type: 'uint8array', compression: 'STORE', streamFiles: true });
    const chunks: BlobPart[] = [];
    const abort = () => {
      stream.pause();
      chunks.length = 0;
      reject(new AutoActionStepError('cancelled'));
    };
    stream.on('data', (chunk, { percent }) => {
      chunks.push(chunk as BlobPart);
      onProgress(percent);
    }).on('end', () => {
      signal.removeEventListener('abort', abort);
      resolve(new Blob(chunks, { type: 'application/zip' }));
    }).on('error', (error) => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted) abort();
    else {
      signal.addEventListener('abort', abort, { once: true });
      stream.resume();
    }
  });
}

export function BatchAutoActionModal(props: BatchAutoActionModalProps) {
  return props.open ? <BatchAutoActionForm {...props} /> : null;
}

function BatchAutoActionForm({
  onClose, initialActionId, initialMode, hasCanvas, readOnly, layerTargets = [], selectedLayerIds = [], onRunLayerBatch,
}: BatchAutoActionModalProps) {
  const { t, language } = useI18n();
  const labels = t.batchAutoAction;
  const store = getSharedAutoActionStore();
  const actions = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const busy = useSyncExternalStore(canvasBusyLock.subscribe, canvasBusyLock.getSnapshot);
  const folder = (window as Window & { atelierDesktop?: { exportFolder?: DesktopExportFolder } }).atelierDesktop?.exportFolder;
  const layerModeEnabled = Boolean(hasCanvas && !readOnly && onRunLayerBatch);
  const [mode, setMode] = useState<BatchMode>(initialMode ?? (layerModeEnabled ? 'layers' : 'files'));
  const [actionId, setActionId] = useState(initialActionId);
  const [checkedIds, setCheckedIds] = useState(() => {
    const editable = layerTargets.filter(({ editable }) => editable !== false);
    const selected = editable.filter(({ id }) => selectedLayerIds.includes(id));
    return new Set((selected.length ? selected : editable).map(({ id }) => id));
  });
  const [queue, setQueue] = useState<Array<{ id: number; file: File }>>([]);
  const [output, setOutput] = useState('follow_action');
  const [destination, setDestination] = useState<'folder' | 'zip'>(() => folder ? 'folder' : 'zip');
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; detail: string }>();
  const [cancelling, setCancelling] = useState(false);
  const [summary, setSummary] = useState<BatchSummary>();
  const [error, setError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const nextFileId = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const action = actions.find(({ id }) => id === actionId) ?? actions[0];
  const enabledSteps = action?.steps.filter(({ enabled }) => enabled) ?? [];
  const editableTargets = layerTargets.filter(({ editable }) => editable !== false);
  const selectedTargets = editableTargets.filter(({ id }) => checkedIds.has(id));
  const presets = listAllExportPresets();
  const formats = {
    lumina: t.export.lumina, ora: t.export.ora, psd: t.export.psd, merged_png: t.export.mergedPng,
    transparent_png: t.export.transparentPng, jpeg: t.export.jpeg, webp: t.export.webp,
  };
  const running = progress !== undefined;
  const canStart = enabledSteps.length > 0 && (mode === 'files' ? queue.length > 0 : layerModeEnabled && selectedTargets.length > 0);
  const displayName = (item: AutoAction) => {
    const key = item.builtinKey as keyof typeof t.autoActions.presets | undefined;
    return (key && t.autoActions.presets[key]?.name) || item.name;
  };

  function addFiles(files: FileList) {
    if (controllerRef.current) return;
    const incoming = Array.from(files);
    const supported = incoming.filter(({ name }) => isBatchActionSourceFileName(name));
    setError(supported.length < incoming.length ? labels.errors.unsupportedFormat : undefined);
    const entries = supported.map((file) => ({ file, id: ++nextFileId.current }));
    setQueue((current) => [...current, ...entries]);
  }

  async function start() {
    if (!action || !canStart || controllerRef.current || canvasBusyLock.isLocked()) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const cancel = () => { controller.abort(); setCancelling(true); };
    const destinationFolder = mode === 'files' && destination === 'folder' ? folder : undefined;
    const startDetail = mode === 'layers' ? labels.stages.selectLayer : destinationFolder ? labels.chooseFolder : labels.stages.read;
    setSummary(undefined);
    setError(undefined);
    setDragging(false);
    setProgress({ percent: 0, detail: startDetail });
    const lock = canvasBusyLock.acquire({
      reason: 'export-critical', messageKey: 'batchAutoAction', progress: 0, detail: startDetail, onCancel: cancel,
      timeoutMs: Math.max(120_000, (mode === 'files' ? queue.length : selectedTargets.length) * 45_000),
    });
    const update = (percent: number, detail: string) => {
      setProgress({ percent, detail });
      lock.update({ progress: percent, detail });
    };
    const reportItem = (p: BatchLayerProgress | BatchFileProgress) => {
      const file = 'sourceName' in p;
      const stage = file ? labels.stages[p.stage] : labels.stages[p.stepIndex ? 'play' : 'selectLayer'];
      const parts = [formatAutoActionLabel(labels.itemProgress, {
        index: p.currentIndex + 1, total: p.total, name: file ? p.sourceName : p.layerName,
      }), stage];
      if (p.stepTotal > 0 && (!file || p.stage === 'play')) {
        parts.push(formatAutoActionLabel(labels.stepProgress, { index: p.stepIndex, total: p.stepTotal }));
      }
      update(file && !destinationFolder ? p.percent * 0.9 : p.percent, parts.join(' · '));
    };
    let dirId: string | undefined;
    let archiveResult: BatchFileAutoActionSummary | undefined;
    try {
      if (mode === 'layers' && onRunLayerBatch) {
        setSummary(await onRunLayerBatch({ action, targets: selectedTargets, signal: controller.signal, onProgress: reportItem }));
        return;
      }
      if (destinationFolder) {
        const picked = await destinationFolder.pickDirectory(labels.chooseFolder);
        dirId = picked.dirId;
        if (picked.canceled) return;
        if (!dirId) throw new Error(labels.errors.outputFailed);
      }
      const preset = output.startsWith('preset:') ? presets.find(({ id }) => id === output.slice(7)) : undefined;
      if (output.startsWith('preset:') && !preset) throw new Error(labels.errors.presetNotFound);
      const zip = destinationFolder ? null : new JSZip();
      const result = await runBatchAutoActionOnFiles(
        action,
        queue.map(({ file }) => ({ name: file.name, arrayBuffer: () => file.arrayBuffer() })),
        {
        signal: controller.signal,
        exportPreset: preset,
        outputFormat: preset ? 'follow_action' : output as BatchFileOutputFormat | 'follow_action',
        encodeOutput: encodePresetOutput,
        onProgress: reportItem,
        writeOutput: async (name, bytes) => {
          if (destinationFolder && dirId) {
            const written = await destinationFolder.writeFile(dirId, name, bytes);
            if (!written.ok) throw new Error(written.error || labels.errors.outputFailed);
          } else {
            zip?.file(name, bytes);
          }
        },
      });
      setSummary(result);
      if (zip && result.succeeded) {
        archiveResult = result;
        // Completed files still form an archive if the runner stopped before the queue was exhausted.
        const packaging = new AbortController();
        controllerRef.current = packaging;
        setCancelling(false);
        lock.update({ onCancel: () => { packaging.abort(); setCancelling(true); } });
        update(90, labels.stages.package);
        const blob = await packageBatchOutputs(zip, packaging.signal, (percent) => update(90 + percent / 10, labels.stages.package));
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        ExportEngine.downloadBlob(blob, `lumina-batch-actions-${timestamp}.zip`);
      }
    } catch (cause) {
      const message = cause instanceof AutoActionStepError ? describeAutoActionError(cause.code, t)
        : cause instanceof Error && cause.message ? cause.message : labels.errors.outputFailed;
      if (archiveResult) {
        const cancelled = cause instanceof AutoActionStepError && cause.code === 'cancelled';
        setSummary({
          ...archiveResult, succeeded: 0,
          aborted: archiveResult.aborted || cancelled,
          cancelled: archiveResult.cancelled + (cancelled ? archiveResult.succeeded : 0),
          failed: archiveResult.failed + (cancelled ? 0 : archiveResult.succeeded),
          results: archiveResult.results.map((item) => item.status !== 'success' ? item : {
            ...item, status: cancelled ? 'cancelled' : 'failed', outputName: undefined, errorMessage: message,
          }),
        });
      } else {
        setError(message);
      }
    } finally {
      try {
        if (destinationFolder && dirId) await destinationFolder.closeDirectory(dirId);
      } catch (cause) {
        console.warn('[BatchAutoAction] Could not close the output folder session:', cause);
      } finally {
        lock.release();
        controllerRef.current = null;
        setProgress(undefined);
        setCancelling(false);
      }
    }
  }

  return (
    <div data-busy-lock-overlay={running ? 'true' : undefined}
      className={running ? 'contents [&_.atelier-modal-backdrop]:z-[96]' : 'contents'}>
      <AtelierModal width="lg" title={labels.title} subtitle={labels.subtitle} icon={<Layers />}
        closeOnEsc={!running}
        onClose={() => { if (!controllerRef.current) onClose(); }}
        toolbar={
          <div role="group" aria-label={labels.title} className="flex gap-2 border-b border-neutral-800 px-5 py-2">
            {(['layers', 'files'] as const).map((tab) => (
              <button key={tab} type="button" data-testid={`batch-action-tab-${tab}`} aria-pressed={mode === tab}
                className={mode === tab ? modalButton.primary : modalButton.secondary} disabled={running}
                onClick={() => { setMode(tab); setSummary(undefined); setError(undefined); }}>
                {tab === 'layers' ? labels.modeLayers : labels.modeFiles}
              </button>
            ))}
          </div>
        }
        footer={running ? (
          <button type="button" className={modalButton.danger} disabled={cancelling} autoFocus
            data-testid="batch-action-cancel-btn"
            onClick={() => { controllerRef.current?.abort(); setCancelling(true); }}>
            {cancelling ? labels.cancelling : labels.cancel}
          </button>
        ) : (
          <>
            <button type="button" className={modalButton.secondary} onClick={onClose}>{labels.close}</button>
            <button type="button" className={modalButton.primary} data-testid="batch-action-start-btn"
              disabled={!canStart || busy.locked} onClick={() => void start()}>{labels.start}</button>
          </>
        )}>
        <fieldset disabled={running} className="grid min-w-0 gap-4 text-sm text-neutral-200">
          <div className="grid gap-1.5">
            <label className="grid gap-1.5">
              {labels.selectAction}
              <select className={fieldClass} value={action?.id ?? ''} disabled={!actions.length}
                onChange={(event) => { setActionId(event.currentTarget.value); setSummary(undefined); setError(undefined); }}>
                {!actions.length && <option value="">{labels.noActions}</option>}
                {actions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {displayName(item)} · {item.steps.filter(({ enabled }) => enabled).length}/{item.steps.length}
                  </option>
                ))}
              </select>
            </label>
            {action && (enabledSteps.length ? (
              <div className="text-xs text-neutral-400">
                <p>{formatAutoActionLabel(labels.stepProgress, { index: enabledSteps.length, total: action.steps.length })}</p>
                <ol className="list-inside list-decimal">
                  {enabledSteps.slice(0, 3).map((step) => <li key={step.id}>{describeAutoActionStep(step, t, language)}</li>)}
                </ol>
                {enabledSteps.length > 3 && <span>+{enabledSteps.length - 3}</span>}
              </div>
            ) : <p className="text-xs text-neutral-400">{t.autoActions.emptySteps}</p>)}
          </div>
          {mode === 'layers' ? (
            <section className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{labels.selectLayers}</h3>
                <div>
                  <button type="button" className={modalButton.secondary} disabled={!layerModeEnabled || !editableTargets.length}
                    onClick={() => setCheckedIds(new Set(editableTargets.map(({ id }) => id)))}>{labels.selectAll}</button>
                  <button type="button" className={modalButton.secondary} disabled={!layerModeEnabled || !selectedTargets.length}
                    onClick={() => setCheckedIds(new Set())}>{labels.clearSelection}</button>
                </div>
              </div>
              <p className="text-xs text-neutral-400">
                {readOnly ? t.autoActions.readOnlyReason : !layerModeEnabled || !editableTargets.length ? labels.errors.noLayers : labels.layerMultiSelect}
              </p>
              {!!layerTargets.length && <ul className={listClass}>
                {layerTargets.map(({ id, name, editable }) => (
                  <li key={id}>
                    <label className="flex items-center gap-2 rounded px-2 py-1.5 has-[:disabled]:opacity-50">
                      <input type="checkbox" className="accent-indigo-500" checked={checkedIds.has(id)}
                        disabled={!layerModeEnabled || editable === false}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setCheckedIds((current) => {
                            const next = new Set(current);
                            if (checked) next.add(id);
                            else next.delete(id);
                            return next;
                          });
                        }} />
                      <span className="min-w-0 break-words">{name}</span>
                    </label>
                  </li>
                ))}
              </ul>}
              {layerModeEnabled && (
                <p className="text-xs text-neutral-400">
                  {enabledSteps.some(({ kind }) => kind === 'canvas.resize') ? resizeUndoNotice[language] : labels.undoHint}
                </p>
              )}
            </section>
          ) : (
            <section className="grid gap-3">
              <input hidden multiple type="file" ref={fileInput} data-testid="batch-action-file-input"
                accept={pickable(BATCH_AUTO_ACTION_SUPPORTED_EXTENSIONS.join(','))}
                onChange={(event) => {
                  if (event.currentTarget.files) addFiles(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
              <div className={`grid justify-items-center gap-2 rounded-xl border border-dashed p-4 text-center ${dragging ? 'border-indigo-400 bg-indigo-500/10' : 'border-neutral-700'}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = running ? 'none' : 'copy';
                  if (!running) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  addFiles(event.dataTransfer.files);
                }}>
                <Upload className="size-5 text-indigo-400" />
                <p>{labels.dropFiles}</p>
                <p className="text-xs text-neutral-400">{labels.supportedFormats}</p>
                <button type="button" className={modalButton.secondary} onClick={() => fileInput.current?.click()}>{labels.pickFiles}</button>
              </div>
              {!!queue.length && (
                <>
                  <button type="button" className={`justify-self-end ${modalButton.secondary}`} onClick={() => setQueue([])}>
                    {t.batchMigrate.clear}
                  </button>
                  <ul className={listClass}>
                    {queue.map(({ id, file }) => (
                      <li key={id} className="flex items-center justify-between gap-2 px-2">
                        <span className="min-w-0 break-all">{file.name}</span>
                        <button type="button" className="atelier-icon-btn shrink-0" aria-label={`${t.batchMigrate.remove} ${file.name}`}
                          onClick={() => setQueue((current) => current.filter((entry) => entry.id !== id))}><X className="size-4" /></button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid min-w-0 gap-1">
                  {labels.outputFormat}
                  <select className={fieldClass} value={output} onChange={(event) => setOutput(event.currentTarget.value)}>
                    <option value="follow_action">{labels.followAction}</option>
                    <optgroup label={labels.exportPreset}>
                      {presets.map(({ id, name }) => <option key={id} value={`preset:${id}`}>{name}</option>)}
                    </optgroup>
                    <optgroup label={labels.outputFormat}>
                      {Object.entries(formats).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                    </optgroup>
                  </select>
                </label>
                <label className="grid min-w-0 gap-1">
                  {labels.outputDestination}
                  <select className={fieldClass} value={destination} onChange={(event) => setDestination(event.currentTarget.value === 'folder' ? 'folder' : 'zip')}>
                    {folder && <option value="folder">{labels.electronFolder}</option>}
                    <option value="zip">{labels.zip}</option>
                  </select>
                </label>
              </div>
            </section>
          )}
        </fieldset>
        {progress && (
          <div className="mt-4 grid gap-1 text-xs text-neutral-300" role="status">
            <p>{progress.detail} · {Math.floor(progress.percent)}%</p>
            <progress className="w-full accent-indigo-500" value={progress.percent} max={100} aria-label={progress.detail} />
          </div>
        )}
        {error && <p role="alert" className="mt-3 break-words text-sm text-rose-300">{error}</p>}
        {summary && (
          <section className="mt-4 grid gap-2 text-xs text-neutral-300">
            <h3 className="text-sm font-medium">{labels.resultTitle}</h3>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {(Object.keys(labels.stats) as Array<keyof typeof labels.stats>).map((key) => (
                <span key={key}>{labels.stats[key]} {summary[key]}</span>
              ))}
            </div>
            <ul className={listClass}>
              {summary.results.map((item, index) => {
                const file = 'sourceName' in item;
                const name = file ? item.sourceName : item.layerName;
                const reason = item.errorCode && describeAutoActionError(item.errorCode, t);
                const message = item.errorMessage && item.errorMessage !== item.errorCode ? item.errorMessage : undefined;
                return (
                  <li key={index} className="grid gap-1 border-b border-neutral-800 px-2 py-1.5 last:border-none">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="min-w-0 break-all">{name}</span>
                      <span className={statusClass[item.status]}>{labels.status[item.status]}</span>
                      <span className="text-neutral-400">{item.durationMs} ms</span>
                    </div>
                    {file && item.outputName && <span className="break-all text-neutral-400">{item.outputName}</span>}
                    {(reason || message) && <p className="break-words text-neutral-400">{[reason, message].filter(Boolean).join(' · ')}</p>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </AtelierModal>
    </div>
  );
}
