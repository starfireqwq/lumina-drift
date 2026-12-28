import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { ExportEngine } from '../../engine/ExportEngine';
import type { Translations } from '../../locales/types';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { cloudSyncEngine, type CloudSyncSnapshot, type CloudSyncWorkItem } from '../../services/cloudSync/cloudSyncEngine';
import { isCloudSyncEnvironmentAllowed } from '../../services/cloudSync/environmentGuard';
import { MAX_SYNC_FILE_BYTES, SETTINGS_BUNDLE_FILENAME, type CloudSyncConfig, type CloudSyncStatus } from '../../services/cloudSync/types';
import { OfflineSessionStore } from '../../services/offlineStore';
import { loadClosedOfflineCanvasIds } from '../../utils/roomJoinGuard';
import { atelierConfirm } from '../atelierDialogStore';

interface CloudSyncPanelProps {
  variant: 'settings' | 'gallery';
  onPulled?: (canvasId: string) => void;
  onOpenCanvas?: (canvasId: string) => void;
}

type Labels = Translations['cloudSync'];
type WebDavFields = Pick<CloudSyncConfig['webdav'], 'url' | 'basePath' | 'username'>;
type Notice = 'testPassed' | 'testFailed' | 'pushed' | 'pulled' | 'conflictSaved' | 'editing' | 'bundlePushed'
  | 'bundlePulled' | 'manualBundleExported' | 'manualExported' | 'invalidFile' | 'failed';

const sectionClass = 'min-w-0 space-y-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3';
const actionsClass = 'flex min-w-0 flex-wrap items-center gap-2';
const fieldClass = 'atelier-field min-h-9 w-full min-w-0 px-2 py-1.5 text-sm';
const mutedClass = 'break-words text-xs leading-relaxed text-neutral-300';

function pickFile(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  return file;
}

async function listManualProjects() {
  const canvases = await OfflineSessionStore.listRecentCanvases();
  return canvases.filter(({ id }) => /^local_(?!p2p_|temp_|tmp_|system_)[A-Za-z0-9_-]+$/.test(id));
}

function downloadExport({ data, mimeType, fileName }: { data: Uint8Array; mimeType: string; fileName: string }) {
  const bytes = data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : Uint8Array.from(data);
  ExportEngine.downloadBlob(new Blob([bytes], { type: mimeType }), fileName);
}

function isOpenForEditing(variant: CloudSyncPanelProps['variant'], canvasId?: string): boolean {
  if (!canvasId || variant === 'gallery' || !OfflineSessionStore.isOfflineMode()) return false;
  try {
    return !loadClosedOfflineCanvasIds().has(canvasId);
  } catch {
    return true;
  }
}

export function CloudSyncPanel(props: CloudSyncPanelProps) {
  const { t } = useI18n();
  const labels = t.cloudSync;
  const environment = isCloudSyncEnvironmentAllowed();
  const blockedMessage = environment.reason === 'cloudflare-tunnel' ? labels.blockedTunnel
    : environment.reason === 'unsupported-protocol' ? labels.blockedProtocol : labels.blockedOrigin;

  return (
    <section
      aria-label={labels.title}
      data-testid="cloud-sync-panel"
      data-variant={props.variant}
      className="min-w-0 space-y-3 break-words text-xs text-neutral-100"
    >
      <header className="space-y-1">
        <h2 className="text-sm font-semibold">{labels.title}</h2>
        <p className={mutedClass}>{labels.isolation}</p>
      </header>
      {environment.allowed ? <CloudSyncControls {...props} labels={labels} /> : (
        <p role="status" data-testid="cloud-sync-blocked" className={`${sectionClass} text-amber-200`}>
          {blockedMessage}
        </p>
      )}
    </section>
  );
}

function SyncButton({ action, onClick, disabled, children }: {
  action: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={`cloud-sync-${action}`}
      className="min-h-9 max-w-full whitespace-normal break-words rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-semibold text-neutral-100 hover:border-cyan-500/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:opacity-50"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function WebDavForm({ labels, configured, disabled, isNative, fields, setFields, onSave, onClear }: {
  labels: Labels;
  configured: boolean;
  disabled: boolean;
  isNative: boolean;
  fields: WebDavFields;
  setFields: (fields: WebDavFields) => void;
  onSave: (password: string) => void;
  onClear: () => void;
}) {
  const passwordRef = useRef<HTMLInputElement>(null);
  const formFields = [
    { key: 'url', label: labels.webDavUrl, inputMode: 'url' },
    { key: 'basePath', label: labels.webDavPath },
    { key: 'username', label: labels.webDavUsername },
  ] as const;

  return (
    <div className="min-w-0 space-y-3">
      <p className={mutedClass}>{configured ? labels.webDavReady : labels.webDavMissing}</p>
      <p className={mutedClass}>{labels.webDavHelp}</p>
      <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
        {formFields.map((field) => (
          <label key={field.key} className="grid min-w-0 gap-1 break-words">
            {field.label}
            <input
              className={fieldClass}
              data-testid={`cloud-sync-webdav-${field.key}`}
              type="text"
              inputMode={field.key === 'url' ? field.inputMode : undefined}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={disabled}
              value={fields[field.key]}
              onChange={(event) => setFields({ ...fields, [field.key]: event.currentTarget.value })}
            />
          </label>
        ))}
        <label className="grid min-w-0 gap-1 break-words">
          {labels.webDavPassword}
          <input
            ref={passwordRef}
            className={fieldClass}
            data-testid="cloud-sync-webdav-password"
            type="password"
            autoComplete="new-password"
            disabled={disabled}
          />
        </label>
      </div>
      <p className={mutedClass}>{isNative ? labels.webDavNativePasswordHelp : labels.webDavPasswordHelp}</p>
      <div className={actionsClass}>
        <SyncButton action="save-webdav" disabled={disabled || !fields.url.trim()} onClick={() => {
          const password = passwordRef.current?.value ?? '';
          if (passwordRef.current) passwordRef.current.value = '';
          onSave(password);
        }}>{labels.saveWebDav}</SyncButton>
        <SyncButton action="clear-webdav" disabled={disabled || !configured} onClick={() => {
          if (passwordRef.current) passwordRef.current.value = '';
          onClear();
        }}>{labels.clearWebDav}</SyncButton>
      </div>
    </div>
  );
}

function ProjectRow({ labels, title, status, editing, disabled, onPush, onPull }: {
  labels: Labels;
  title: string;
  status: CloudSyncStatus;
  editing: boolean;
  disabled: boolean;
  onPush?: () => void;
  onPull?: () => void;
}) {
  const conflict = status === 'conflict';
  return (
    <li data-testid="cloud-sync-project" data-status={status} className="min-w-0 rounded-lg border border-neutral-800 bg-neutral-950/50 p-2.5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 grow break-words font-semibold [overflow-wrap:anywhere]">{title}</p>
        <span className={`max-w-full break-words rounded-md px-2 py-1 ${
          conflict ? 'bg-amber-950 text-amber-200' : 'bg-neutral-800 text-neutral-200'
        }`}>
          {labels.status[status]}
        </span>
      </div>
      {conflict && <p className={`mt-2 ${mutedClass}`}>{labels.conflictHelp}</p>}
      {editing && onPull && <p className={`mt-2 ${mutedClass}`}>{labels.editing}</p>}
      {(onPush || onPull) && (
        <div className={`mt-2 ${actionsClass}`}>
          {onPush && <SyncButton action="push" disabled={disabled} onClick={onPush}>{labels.push}</SyncButton>}
          {onPull && <SyncButton action="pull" disabled={disabled || editing} onClick={onPull}>{labels.pull}</SyncButton>}
        </div>
      )}
    </li>
  );
}

function ManualProjects({ labels, projects, disabled, onExport, onImport }: {
  labels: Labels;
  projects: { id: string; title: string }[];
  disabled: boolean;
  onExport: (canvasId: string) => void;
  onImport: (file: File) => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const canvasId = projects.find((project) => project.id === selectedId)?.id ?? projects[0]?.id ?? '';

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = pickFile(event);
    if (file) onImport(file);
  }

  return (
    <div className="min-w-0 space-y-3">
      <p className={mutedClass}>{labels.manualHelp}</p>
      {projects.length > 0 && (
        <label className="grid min-w-0 gap-1 break-words">
          {labels.manualChooseCanvas}
          <select
            className={fieldClass}
            data-testid="cloud-sync-manual-canvas"
            value={canvasId}
            disabled={disabled}
            onChange={(event) => setSelectedId(event.currentTarget.value)}
          >
            {projects.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
      )}
      <div className={actionsClass}>
        <SyncButton action="export" disabled={disabled || !canvasId} onClick={() => onExport(canvasId)}>{labels.manualExport}</SyncButton>
        <SyncButton action="import" disabled={disabled} onClick={() => fileInput.current?.click()}>{labels.manualImport}</SyncButton>
        <input ref={fileInput} type="file" accept=".lumina" hidden disabled={disabled} onChange={handleFile} />
      </div>
    </div>
  );
}

function SyncSettings({ labels, config, disabled, folderConfigured, webdavConfigured, isNative, manual, fields, setFields, onProvider, onChooseFolder,
  onClearFolder, onSaveWebDav, onClearWebDav, onTest, onAskOnClose, onIncludeBundle }: {
  labels: Labels;
  config: CloudSyncSnapshot['config'];
  disabled: boolean;
  folderConfigured: boolean;
  webdavConfigured: boolean;
  isNative: boolean;
  manual: boolean;
  fields: WebDavFields;
  setFields: (fields: WebDavFields) => void;
  onProvider: (provider: CloudSyncConfig['activeProvider']) => void;
  onChooseFolder: () => void;
  onClearFolder: () => void;
  onSaveWebDav: (password: string) => void;
  onClearWebDav: () => void;
  onTest: () => void;
  onAskOnClose: (checked: boolean) => void;
  onIncludeBundle: (checked: boolean) => void;
}) {
  const usingFolder = config.activeProvider === 'folder';
  const usingWebDav = config.activeProvider === 'webdav';

  return (
    <div className={sectionClass}>
      <label className="grid min-w-0 gap-1.5 font-semibold">
        {labels.provider}
        <select
          className={fieldClass}
          data-testid="cloud-sync-provider"
          value={config.activeProvider}
          disabled={disabled}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === 'none' || value === 'folder' || value === 'webdav') onProvider(value);
          }}
        >
          <option value="none">{labels.providerNone}</option>
          <option value="folder">{labels.providerFolder}</option>
          <option value="webdav">{labels.providerWebDav}</option>
        </select>
      </label>
      {usingFolder && !manual && (
        <div className="space-y-2">
          <p className={mutedClass}>{folderConfigured ? labels.folderReady : labels.folderMissing}</p>
          <div className={actionsClass}>
            <SyncButton action="choose-folder" disabled={disabled} onClick={onChooseFolder}>{labels.chooseFolder}</SyncButton>
            <SyncButton action="clear-folder" disabled={disabled || !folderConfigured} onClick={onClearFolder}>{labels.clearFolder}</SyncButton>
          </div>
        </div>
      )}
      {usingWebDav && (
        <WebDavForm labels={labels} configured={webdavConfigured} disabled={disabled} isNative={isNative} fields={fields}
          setFields={setFields} onSave={onSaveWebDav} onClear={onClearWebDav} />
      )}
      {(usingWebDav || (usingFolder && !manual)) && (
        <div className={actionsClass}>
          <SyncButton action="test" disabled={disabled || !(usingWebDav ? webdavConfigured : folderConfigured)} onClick={onTest}>
            {labels.test}
          </SyncButton>
        </div>
      )}
      <div className="grid gap-2">
        <label className="flex min-w-0 items-start gap-2">
          <input type="checkbox" data-testid="cloud-sync-ask-on-close" className="mt-0.5 shrink-0 accent-cyan-500"
            disabled={disabled} checked={config.askOnCloseCanvas} onChange={(event) => onAskOnClose(event.currentTarget.checked)} />
          <span className="min-w-0 break-words">{labels.askOnClose}</span>
        </label>
        <label className="flex min-w-0 items-start gap-2">
          <input type="checkbox" data-testid="cloud-sync-include-bundle" className="mt-0.5 shrink-0 accent-cyan-500"
            disabled={disabled} checked={config.includeSettingsBundle} onChange={(event) => onIncludeBundle(event.currentTarget.checked)} />
          <span className="min-w-0 break-words">{labels.includeBundle}</span>
        </label>
      </div>
    </div>
  );
}

function CloudSyncControls({ labels, variant, onPulled, onOpenCanvas }: CloudSyncPanelProps & { labels: Labels }) {
  const snapshot = useSyncExternalStore(cloudSyncEngine.subscribe, cloudSyncEngine.getSnapshot, cloudSyncEngine.getSnapshot);
  const { config, items, folderCapability, folderConfigured, webdavConfigured } = snapshot;
  const [webDavDraft, setWebDavDraft] = useState<WebDavFields | null>(null);
  const [lastScan, setLastScan] = useState<readonly CloudSyncWorkItem[] | null>(null);
  const [manualProjects, setManualProjects] = useState<Awaited<ReturnType<typeof listManualProjects>>>([]);
  const [notice, setNotice] = useState<Notice>();
  const [scanFailed, setScanFailed] = useState(false);
  const [pulledId, setPulledId] = useState<string>();
  const [running, setRunning] = useState(false);
  const operationLock = useRef(false);
  const bundleInput = useRef<HTMLInputElement>(null);
  const busy = running || snapshot.operation !== null;
  const manual = config.activeProvider === 'folder' && folderCapability.mode === 'web-manual';
  const isNative = snapshot.environment.platform === 'electron' || snapshot.environment.platform === 'android';
  const connected = config.activeProvider === 'folder' ? folderConfigured : config.activeProvider === 'webdav' && webdavConfigured;
  const fields = webDavDraft ?? config.webdav;
  const projectItems = items.filter((item) => item.kind === 'project');
  const bundles = items.filter((item) => item.kind === 'bundle' && item.remoteModifiedAt !== undefined);

  useEffect(() => {
    if (!cloudSyncEngine.getSnapshot().operation) {
      void cloudSyncEngine.refreshNativeState().catch(() => setNotice('failed'));
    }
  }, []);

  useEffect(() => {
    if (!manual) return;
    let current = true;
    void listManualProjects().then((projects) => {
      if (current) setManualProjects(projects);
    }, () => {
      if (current) setNotice('failed');
    });
    return () => { current = false; };
  }, [manual]);

  function run(work: () => Promise<void>, failure: Notice = 'failed') {
    if (operationLock.current || cloudSyncEngine.getSnapshot().operation || !isCloudSyncEnvironmentAllowed().allowed) return;
    operationLock.current = true;
    setRunning(true);
    setNotice(undefined);
    setScanFailed(false);
    setPulledId(undefined);
    void work().catch(() => setNotice(failure)).finally(() => {
      operationLock.current = false;
      setRunning(false);
    });
  }

  async function scan() {
    if (manual) setManualProjects(await listManualProjects());
    else setLastScan(await cloudSyncEngine.scan());
  }

  async function scanAfterSync() {
    try {
      await scan();
    } catch {
      setScanFailed(true);
    }
  }

  function finishPull(canvasId: string, conflict: boolean) {
    setNotice(conflict ? 'conflictSaved' : 'pulled');
    setPulledId(canvasId);
    onPulled?.(canvasId);
  }

  function pullProject(item: CloudSyncWorkItem) {
    run(async () => {
      if (isOpenForEditing(variant, item.canvasId)) {
        setNotice('editing');
        return;
      }
      if (canvasBusyLock.isLocked()) {
        setNotice('failed');
        return;
      }
      const lock = canvasBusyLock.acquire({ reason: 'project-open', messageKey: 'projectRestore' });
      try {
        const result = await cloudSyncEngine.pullRemoteFile(item.fileName, {
          resolveConflict: 'keep-both', targetCanvasId: item.canvasId,
        });
        finishPull(result.canvasId, result.createdConflictCopy);
      } finally {
        lock.release();
      }
      await scanAfterSync();
    });
  }

  function pullBundle(fileName?: string) {
    run(async () => {
      try {
        await cloudSyncEngine.pullSettingsBundle({ fileName, resolveConflict: 'keep-both' });
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'settings-conflict') throw error;
        if (!await atelierConfirm(labels.bundleBackupConfirm, { title: labels.title, confirmLabel: labels.pullBundle })) return;
        downloadExport(await cloudSyncEngine.exportSettingsBundle());
        await cloudSyncEngine.pullSettingsBundle({ fileName, resolveConflict: 'overwrite-local' });
      }
      setNotice('bundlePulled');
      await scanAfterSync();
    });
  }

  return (
    <div className="min-w-0 space-y-3" aria-busy={busy}>
      <SyncSettings labels={labels} config={config} disabled={busy} folderConfigured={folderConfigured}
        webdavConfigured={webdavConfigured} isNative={isNative} manual={manual} fields={fields} setFields={setWebDavDraft}
        onProvider={(provider) => run(async () => {
          await cloudSyncEngine.setActiveProvider(provider);
          setWebDavDraft(null);
        })}
        onChooseFolder={() => run(async () => { await cloudSyncEngine.pickSyncFolder(); })}
        onClearFolder={() => run(() => cloudSyncEngine.clearSyncFolder())}
        onSaveWebDav={(password) => run(async () => {
          const { url, basePath, username } = fields;
          await cloudSyncEngine.saveWebDavSettings({ url, basePath, username,
            ...(password ? { password } : { keepExistingPassword: true }) });
          setWebDavDraft(null);
        })}
        onClearWebDav={() => run(async () => {
          await cloudSyncEngine.clearWebDavSettings();
          setWebDavDraft(null);
        })}
        onTest={() => run(async () => {
          const result = await cloudSyncEngine.testConnection();
          setNotice(result.ok ? 'testPassed' : 'testFailed');
        }, 'testFailed')}
        onAskOnClose={(checked) => run(() => cloudSyncEngine.setAskOnCloseCanvas(checked))}
        onIncludeBundle={(checked) => run(() => cloudSyncEngine.setIncludeSettingsBundle(checked))}
      />

      <div role="status" aria-live="polite" className={actionsClass}>
        {(busy || notice || snapshot.error) && (
          <p className={mutedClass}>{busy ? labels.busy : labels[notice ?? 'failed']}</p>
        )}
        {!busy && scanFailed && <p className={mutedClass}>{labels.scanFailed}</p>}
        {pulledId && onOpenCanvas && (
          <SyncButton action="open" disabled={busy} onClick={() => onOpenCanvas(pulledId)}>{labels.open}</SyncButton>
        )}
      </div>

      {(connected || manual) && (
        <section aria-label={labels.projects} className={sectionClass}>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{labels.projects}</h3>
            <SyncButton action="scan" disabled={busy} onClick={() => run(scan)}>{labels.scan}</SyncButton>
          </div>
          {manual ? (
            <ManualProjects labels={labels} projects={manualProjects} disabled={busy}
              onExport={(canvasId) => run(async () => {
                downloadExport(await cloudSyncEngine.exportCanvas(canvasId));
                setNotice('manualExported');
              })}
              onImport={(file) => run(async () => {
                if (!/\.lumina$/i.test(file.name) || !file.size || file.size > MAX_SYNC_FILE_BYTES) {
                  setNotice('invalidFile');
                  return;
                }
                const result = await cloudSyncEngine.importCanvas(file, file.name);
                finishPull(result.canvasId, false);
                setManualProjects(await listManualProjects());
              }, 'invalidFile')}
            />
          ) : projectItems.length ? (
            <ul className="max-h-[22rem] space-y-2 overflow-y-auto" data-testid="cloud-sync-projects" tabIndex={0}>
              {projectItems.map((item) => {
                const canvasId = item.canvasId;
                const canPush = ['local-only', 'local-newer', 'conflict'].includes(item.status);
                const canPull = ['remote-only', 'remote-newer', 'conflict'].includes(item.status);
                return (
                  <ProjectRow key={item.key} labels={labels} title={item.title} status={item.status} disabled={busy}
                    editing={isOpenForEditing(variant, canvasId)}
                    onPush={canvasId && canPush ? () => run(async () => {
                      const result = await cloudSyncEngine.pushCanvas(canvasId, { resolveConflict: 'keep-both' });
                      setNotice(result.conflictCopyFileName ? 'conflictSaved' : 'pushed');
                      await scanAfterSync();
                    }) : undefined}
                    onPull={canPull ? () => pullProject(item) : undefined}
                  />
                );
              })}
            </ul>
          ) : <p className={mutedClass}>{lastScan === items ? labels.empty : labels.scanFirst}</p>}
        </section>
      )}

      {(connected || manual) && config.includeSettingsBundle && (
        <section aria-label={labels.includeBundle} className={sectionClass}>
          <h3 className="font-semibold">{labels.includeBundle}</h3>
          {manual ? (
            <div className={actionsClass}>
              <SyncButton action="export-bundle" disabled={busy} onClick={() => run(async () => {
                downloadExport(await cloudSyncEngine.exportSettingsBundle());
                setNotice('manualBundleExported');
              })}>{labels.manualExportBundle}</SyncButton>
              <SyncButton action="import-bundle" disabled={busy} onClick={() => bundleInput.current?.click()}>{labels.manualImportBundle}</SyncButton>
              <input ref={bundleInput} type="file" accept=".json" hidden disabled={busy} onChange={(event) => {
                const file = pickFile(event);
                if (file) run(async () => {
                  if (!file.size || file.size > MAX_SYNC_FILE_BYTES) throw new Error();
                  await cloudSyncEngine.importSettingsBundle(new Uint8Array(await file.arrayBuffer()));
                  setNotice('bundlePulled');
                });
              }} />
            </div>
          ) : (
            <div className={actionsClass}>
              <SyncButton action="push-bundle" disabled={busy} onClick={() => run(async () => {
                const result = await cloudSyncEngine.pushSettingsBundle({ resolveConflict: 'keep-both' });
                setNotice(result.conflictCopyFileName ? 'conflictSaved' : 'bundlePushed');
                await scanAfterSync();
              })}>{labels.pushBundle}</SyncButton>
              <SyncButton action="pull-bundle" disabled={busy} onClick={() => pullBundle()}>{labels.pullBundle}</SyncButton>
            </div>
          )}
          {!manual && bundles.filter((bundle) => bundle.fileName !== SETTINGS_BUNDLE_FILENAME).map((bundle) => (
            <div key={bundle.key} className={actionsClass}>
              <span className="min-w-0 [overflow-wrap:anywhere]">{bundle.fileName}</span>
              <SyncButton action="pull-bundle-copy" disabled={busy} onClick={() => pullBundle(bundle.fileName)}>{labels.pullBundle}</SyncButton>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
