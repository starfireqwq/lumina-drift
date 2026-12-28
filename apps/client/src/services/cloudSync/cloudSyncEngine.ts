import { isCloudSyncEnvironmentAllowed, isSafeSyncFileName } from './environmentGuard.ts';
import type { TileData } from '@atelier/shared';
import { buildConflictFileName, buildProjectFileName, computeSyncStatus, parseSyncIndexJson,
  serializeSyncIndexJson, sha256Hex } from './syncDiff.ts';
import { exportCurrentSettingsBundle, importSettingsBundleBytes, parseSettingsBundleBytes } from './settingsBundle.ts';
import { MAX_SYNC_FILE_BYTES, SETTINGS_BUNDLE_FILENAME, SYNC_INDEX_FILENAME } from './types.ts';
import type {
  CloudSyncConfig, CloudSyncConnectionResult, CloudSyncFileEntry, CloudSyncIndexEntry, CloudSyncIndexFile,
  CloudSyncProvider, CloudSyncProviderKind, CloudSyncStatus, LocalSyncStateRecord,
} from './types.ts';
import {
  checkSyncFile, CloudSyncError, FolderCloudSyncProvider, getFolderCapability, requireCloudSyncEnvironment,
  syncErrorResult, toFileEntry,
} from './providers/FolderCloudSyncProvider.ts';
import type { CloudSyncEnvironmentCheck, CloudSyncUploadOptions, FolderCapability } from './providers/FolderCloudSyncProvider.ts';
import { WebDavCloudSyncProvider, isStrongEtag } from './providers/WebDavCloudSyncProvider.ts';
import type { WebDavSettings } from './providers/WebDavCloudSyncProvider.ts';
import { GoogleDrivePlaceholderProvider } from './providers/GoogleDrivePlaceholderProvider.ts';

export interface CloudSyncWorkItem {
  key: string;
  kind: 'project' | 'bundle';
  fileName: string;
  title: string;
  canvasId?: string;
  status: CloudSyncStatus;
  localModifiedAt?: number;
  localHash?: string;
  remoteModifiedAt?: number;
  remoteSize?: number;
  remoteHash?: string;
  remoteEtag?: string;
  lastSyncedAt?: number;
}

type ActiveProvider = CloudSyncProviderKind | 'none';
type EngineConfig = Omit<CloudSyncConfig, 'activeProvider' | 'folder'> & {
  activeProvider: ActiveProvider;
  folder: Omit<CloudSyncConfig['folder'], 'path'>;
};

export interface CloudSyncSnapshot {
  config: Readonly<EngineConfig>;
  folderCapability: FolderCapability;
  folderConfigured: boolean;
  webdavConfigured: boolean;
  items: readonly CloudSyncWorkItem[];
  operation: string | null;
  connection: CloudSyncConnectionResult | null;
  error: CloudSyncConnectionResult | null;
  environment: ReturnType<CloudSyncEnvironmentCheck>;
}

export interface CloudSyncCanvas {
  id: string;
  title: string;
  updatedAt: number;
  revision?: number;
}

export interface CloudSyncProjectAccess {
  listCanvases(): Promise<CloudSyncCanvas[]>;
  getCanvas(canvasId: string): Promise<CloudSyncCanvas | undefined>;
  packProject(canvasId: string): Promise<Uint8Array>;
  restoreProject(data: Uint8Array, options: { conflictCopy: boolean }): Promise<CloudSyncCanvas>;
  markConflictCopy?(canvasId: string): Promise<void>;
  removeCanvas(canvasId: string): Promise<void>;
  flushPendingWrites(): Promise<void>;
}

export interface CloudSyncEngineDependencies {
  environment?: CloudSyncEnvironmentCheck;
  providers?: Partial<Record<CloudSyncProviderKind, CloudSyncProvider>>;
  projects?: CloudSyncProjectAccess;
  settings?: {
    exportBundle(deviceId: string): Promise<Uint8Array>;
    importBundle(data: Uint8Array): ReturnType<typeof importSettingsBundleBytes>;
  };
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
}

export type CloudSyncPushOptions = { resolveConflict?: 'keep-both' | 'overwrite-remote' };
export type CloudSyncPullOptions = { resolveConflict?: 'keep-both' | 'overwrite-local'; targetCanvasId?: string };

export function createCloudSyncProviders(environment: CloudSyncEnvironmentCheck = isCloudSyncEnvironmentAllowed) {
  return { folder: new FolderCloudSyncProvider(environment), webdav: new WebDavCloudSyncProvider(environment),
    'google-drive': new GoogleDrivePlaceholderProvider() };
}

type Baseline = Omit<LocalSyncStateRecord, 'relativePath' | 'remoteEtag'> & {
  fileKey: string;
  localUpdatedAt?: number;
  localRevision?: number;
  localContentHash?: string;
};
type RemoteFile = CloudSyncFileEntry & { fileKey: string };
type Catalog = { files: RemoteFile[]; index: CloudSyncIndexFile; indexVersion?: CloudSyncFileEntry; indexWritable: boolean };

const CONFIG_KEY = 'lumina.cloudSync.config';
const BASELINES_KEY = 'lumina.cloudSync.baselines';
const BUNDLE_KEY = 'bundle';
const hexHash = /^[a-f\d]{64}$/i;
const isSyncCanvasId = (id?: string) => !!id && /^local_(?!p2p_|temp_|tmp_|system_)[A-Za-z0-9_-]+$/.test(id);
const isConflictName = (name: string) => /\.conflict-\d{8}-\d{6}-[\w-]+\./i.test(name);
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();
const fileIdentity = (name: string) => sha256Hex(new TextEncoder().encode(nameKey(name)));
const indexDecoder = new TextDecoder('utf-8', { fatal: true });

function sameRevision(a: CloudSyncCanvas, b?: CloudSyncCanvas) {
  return !!b && a.updatedAt === b.updatedAt && a.revision === b.revision;
}

function emptyIndex(): CloudSyncIndexFile {
  return { version: 1, updatedAt: 0, items: {} };
}

async function bundleContentHash(bytes: Uint8Array) {
  const { brushes, prefs } = parseSettingsBundleBytes(bytes);
  return sha256Hex(new TextEncoder().encode(JSON.stringify({ brushes, prefs })));
}

async function defaultCanvas(id: string): Promise<CloudSyncCanvas | undefined> {
  const { OfflineSessionStore, isLocalOfflineCanvasId } = await import('../offlineStore');
  if (!isLocalOfflineCanvasId(id) || !isSyncCanvasId(id)) return undefined;
  const saved = await OfflineSessionStore.getSavedInfo(id);
  if (!saved) return undefined;
  const { canvas } = await OfflineSessionStore.getCanvas(id);
  return { id, title: canvas.title, updatedAt: Math.max(saved.updatedAt, canvas.updatedAt), revision: canvas.latestSeq };
}

async function verifySavedCanvas(id: string) {
  // The offline store can defer a write after exhausting quota. Require the
  // checkpoint before reporting success or deleting the canvas it replaces.
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('LuminaDrift_OfflineStorage');
    open.onupgradeneeded = () => open.transaction?.abort();
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    const saved = await new Promise<unknown>((resolve, reject) => {
      const request = db.transaction('offline_canvases', 'readonly').objectStore('offline_canvases').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!saved) throw new CloudSyncError('local-persistence-failed', '本機儲存空間不足，無法確認作品已儲存。');
  } finally {
    db.close();
  }
}

const defaultProjects: CloudSyncProjectAccess = {
  async listCanvases() {
    const { OfflineSessionStore, isLocalOfflineCanvasId } = await import('../offlineStore');
    const canvases = (await OfflineSessionStore.listCanvases())
      .filter(canvas => isLocalOfflineCanvasId(canvas.id) && isSyncCanvasId(canvas.id));
    const local = await Promise.all(canvases.map(canvas => defaultCanvas(canvas.id)));
    return local.filter((canvas): canvas is CloudSyncCanvas => !!canvas);
  },
  getCanvas: defaultCanvas,
  async packProject(id) {
    const [{ OfflineSessionStore }, { LuminaProjectEngine }] = await Promise.all([
      import('../offlineStore'), import('../../engine/LuminaProjectEngine'),
    ]);
    const { canvas, layers } = await OfflineSessionStore.getCanvas(id);
    const { bundle } = await OfflineSessionStore.getSnapshot(id);
    const snapshots = new Map(bundle.layers.map(layer => [layer.layerId, layer]));
    const packed = await LuminaProjectEngine.packProject(canvas, layers, async () => [], undefined, {
      readLayerTiles: async layerId => snapshots.get(layerId)?.tiles ?? [],
      readVectorStrokes: layerId => snapshots.get(layerId)?.vectorStrokes,
    });
    return packed.uint8;
  },
  async restoreProject(bytes, { conflictCopy }) {
    const [{ OfflineSessionStore }, { LuminaProjectEngine, pngDataUrlToTiles }] = await Promise.all([
      import('../offlineStore'), import('../../engine/LuminaProjectEngine'),
    ]);
    const unpacked = await LuminaProjectEngine.unpackProject(bytes);
    const { layers, meta, layerTileProviders, layerPngDataUrls, vectorStrokes } = unpacked;
    const source = meta.canvas;
    const title = conflictCopy ? `${source.title}（同步衝突副本）` : source.title;
    // The existing complete restore uses the local bulk writer in this branch.
    if (OfflineSessionStore.isOfflineMode() && layers.length > 0) {
      const canvas = await LuminaProjectEngine.restoreToCanvas({ ...unpacked, filePath: undefined,
        meta: { ...meta, canvas: { ...source, title } } });
      await OfflineSessionStore.persistRecordNow(canvas.id);
      await verifySavedCanvas(canvas.id);
      return (await defaultCanvas(canvas.id)) ?? canvas;
    }
    if (unpacked.storyboard || unpacked.scene3d || unpacked.snapshots || unpacked.historyProvider
      || meta.canvasGrid || meta.canvasRuler || meta.layerComps?.length || meta.pinRefs?.length || meta.savedSelections?.length) {
      throw new CloudSyncError('offline-mode-required', '請切換至單機模式以完整還原作品附帶資料。');
    }
    const tilesByOldLayerId = new Map<string, TileData[]>();
    for (const layer of layers) {
      if (layer.layerType === 'adjustment') continue;
      if (layerTileProviders && Object.hasOwn(layerTileProviders, layer.id)) {
        tilesByOldLayerId.set(layer.id, await layerTileProviders[layer.id]());
      } else if (Object.hasOwn(layerPngDataUrls, layer.id)) {
        tilesByOldLayerId.set(layer.id, await pngDataUrlToTiles(layerPngDataUrls[layer.id], source.width, source.height));
      }
    }
    const { canvas } = await OfflineSessionStore.bulkRestoreProject({
      canvas: { ...source, title }, layers, tilesByOldLayerId, vectorsByOldLayerId: vectorStrokes,
    });
    await OfflineSessionStore.persistRecordNow(canvas.id);
    await verifySavedCanvas(canvas.id);
    return (await defaultCanvas(canvas.id)) ?? canvas;
  },
  async markConflictCopy(id) {
    const { OfflineSessionStore } = await import('../offlineStore');
    const canvas = await defaultCanvas(id);
    if (canvas) {
      await OfflineSessionStore.updateCanvas(id, { title: `${canvas.title}（同步衝突副本）` });
      await OfflineSessionStore.persistRecordNow(id);
    }
  },
  async removeCanvas(id) {
    const { OfflineSessionStore } = await import('../offlineStore');
    await OfflineSessionStore.deleteCanvas(id);
  },
  async flushPendingWrites() {
    const { OfflineSessionStore } = await import('../offlineStore');
    await OfflineSessionStore.flushPendingWrites();
  },
};

export class CloudSyncEngine {
  private readonly environment: CloudSyncEnvironmentCheck;
  private readonly providers: Record<CloudSyncProviderKind, CloudSyncProvider>;
  private readonly folder: FolderCloudSyncProvider;
  private readonly webdav: WebDavCloudSyncProvider;
  private readonly projects: CloudSyncProjectAccess;
  private readonly settings: NonNullable<CloudSyncEngineDependencies['settings']>;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private readonly baselines = new Map<string, Baseline>();
  private initialized = false;
  private nativeStateLoaded = { folder: false, webdav: false };
  private snapshot: CloudSyncSnapshot;

  constructor(private readonly dependencies: CloudSyncEngineDependencies = {}) {
    this.environment = dependencies.environment ?? isCloudSyncEnvironmentAllowed;
    const defaults = createCloudSyncProviders(this.environment);
    this.folder = defaults.folder;
    this.webdav = defaults.webdav;
    this.providers = { ...defaults, ...dependencies.providers };
    this.projects = dependencies.projects ?? defaultProjects;
    this.settings = dependencies.settings ?? { exportBundle: exportCurrentSettingsBundle, importBundle: importSettingsBundleBytes };
    this.now = dependencies.now ?? Date.now;
    this.snapshot = {
      config: { activeProvider: 'none', askOnCloseCanvas: false, includeSettingsBundle: false, deviceId: '',
        folder: {}, webdav: { url: '', basePath: '', username: '', hasSavedPassword: false } },
      folderCapability: { mode: 'web-manual', supportsAutoDirectory: false },
      folderConfigured: false, webdavConfigured: false, items: [], operation: null, connection: null, error: null,
      environment: this.environment(),
    };
  }

  getSnapshot = (): CloudSyncSnapshot => {
    const environment = this.environment();
    if (environment.allowed) this.initialize();
    if (this.snapshot.environment.allowed !== environment.allowed || this.snapshot.environment.platform !== environment.platform
      || this.snapshot.environment.reason !== environment.reason) {
      this.snapshot = { ...this.snapshot, environment };
    }
    return this.snapshot;
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(update: Partial<CloudSyncSnapshot>) {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }

  private storage() {
    try {
      return this.dependencies.storage === undefined ? globalThis.localStorage : this.dependencies.storage;
    } catch { return undefined; }
  }

  private load(key: string): unknown {
    try {
      const value = this.storage()?.getItem(key);
      return value ? JSON.parse(value) : undefined;
    } catch { return undefined; }
  }

  private initialize() {
    if (this.initialized) return;
    this.initialized = true;
    const prior = this.load(CONFIG_KEY) as Partial<EngineConfig> | undefined;
    const active = prior?.activeProvider;
    const deviceId = prior?.deviceId;
    this.snapshot = { ...this.snapshot, folderCapability: getFolderCapability(), config: {
      ...this.snapshot.config,
      activeProvider: active && Object.hasOwn(this.providers, active) ? active : 'none',
      askOnCloseCanvas: prior?.askOnCloseCanvas === true,
      includeSettingsBundle: prior?.includeSettingsBundle === true,
      deviceId: typeof deviceId === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(deviceId) ? deviceId
        : globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2),
    } };
    const saved = this.load(BASELINES_KEY);
    if (Array.isArray(saved)) {
      for (const pair of saved) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        const [key, value] = pair as [string, Baseline | null];
        if (!value || !Object.hasOwn(this.providers, value.provider) || !key.startsWith(value.provider + ':')) continue;
        const localKey = key.slice(value.provider.length + 1);
        if (localKey !== BUNDLE_KEY && !isSyncCanvasId(localKey)) continue;
        if (typeof value.hash !== 'string' || !hexHash.test(value.hash) || typeof value.fileKey !== 'string'
          || !hexHash.test(value.fileKey) || !Number.isFinite(value.syncedAt)) continue;
        this.baselines.set(key, {
          provider: value.provider, hash: value.hash, fileKey: value.fileKey, syncedAt: value.syncedAt,
          remoteModifiedAt: Number.isFinite(value.remoteModifiedAt) ? value.remoteModifiedAt : undefined,
          localUpdatedAt: Number.isFinite(value.localUpdatedAt) ? value.localUpdatedAt : undefined,
          localRevision: Number.isFinite(value.localRevision) ? value.localRevision : undefined,
          localContentHash: typeof value.localContentHash === 'string' && hexHash.test(value.localContentHash)
            ? value.localContentHash : undefined,
        });
      }
    }
  }

  private persistConfig(config: EngineConfig) {
    const { activeProvider, askOnCloseCanvas, includeSettingsBundle, deviceId } = config;
    this.storage()?.setItem(CONFIG_KEY, JSON.stringify({ activeProvider, askOnCloseCanvas, includeSettingsBundle, deviceId }));
  }

  private persistBaselines() {
    this.storage()?.setItem(BASELINES_KEY, JSON.stringify([...this.baselines]));
  }

  private async run<T>(operation: string, work: () => T | Promise<T>): Promise<T> {
    requireCloudSyncEnvironment(this.environment);
    this.initialize();
    if (this.snapshot.operation) throw new CloudSyncError('busy', '已有雲端同步作業正在進行。');
    try {
      this.publish({ operation, error: null });
      return await work();
    } catch (error) {
      const result = syncErrorResult(error);
      this.publish({ error: result });
      throw error instanceof CloudSyncError ? error : new CloudSyncError(result.errorCode!, result.error!);
    } finally {
      this.publish({ operation: null });
    }
  }

  private activeProvider() {
    const kind = this.snapshot.config.activeProvider;
    if (kind === 'none') throw new CloudSyncError('no-provider', '請先選擇雲端同步方式。');
    return this.providers[kind];
  }

  private updateConfig(update: Partial<EngineConfig>, resetList = false) {
    const config = { ...this.snapshot.config, ...update };
    this.persistConfig(config);
    this.publish({ config, ...(resetList ? { items: [], connection: null } : {}) });
  }

  private resetDestination(provider: CloudSyncProviderKind) {
    for (const [key, baseline] of this.baselines) {
      if (baseline.provider === provider) this.baselines.delete(key);
    }
    this.persistBaselines();
  }

  refreshNativeState() {
    return this.run('refresh', async () => {
      const [folder, webdav] = await Promise.allSettled([this.folder.getStatus(), this.webdav.getConfig()]);
      const folderCapability = getFolderCapability();
      const config = { ...this.snapshot.config,
        folder: { mode: folderCapability.mode,
          label: folder.status === 'fulfilled' && 'label' in folder.value ? folder.value.label : undefined },
        webdav: webdav.status === 'fulfilled' ? {
          url: webdav.value.url, basePath: webdav.value.basePath, username: webdav.value.username,
          hasSavedPassword: webdav.value.hasSavedPassword,
        } : { url: '', basePath: '', username: '', hasSavedPassword: false },
      };
      const error = folder.status === 'rejected' ? syncErrorResult(folder.reason)
        : webdav.status === 'rejected' ? syncErrorResult(webdav.reason) : null;
      this.nativeStateLoaded = { folder: folder.status === 'fulfilled', webdav: webdav.status === 'fulfilled' };
      this.publish({ config, folderCapability, error, folderConfigured: folder.status === 'fulfilled' && folder.value.configured,
        webdavConfigured: webdav.status === 'fulfilled' && webdav.value.configured });
    }).then(() => this.getSnapshot());
  }

  pickSyncFolder() {
    return this.run('pick-folder', async () => {
      const result = await this.folder.pickFolder();
      if (result?.configured) {
        this.resetDestination('folder');
        this.updateConfig({ folder: { mode: getFolderCapability().mode, label: result.label } }, true);
        this.publish({ folderConfigured: true });
      }
      return result;
    });
  }

  clearSyncFolder() {
    return this.run('clear-folder', async () => {
      await this.folder.clearFolder();
      this.resetDestination('folder');
      this.updateConfig({ folder: { mode: getFolderCapability().mode } }, true);
      this.publish({ folderConfigured: false });
    });
  }

  saveWebDavSettings(settings: WebDavSettings) {
    return this.run('save-webdav', async () => {
      const old = this.snapshot.config.webdav;
      const { configured, ...webdav } = await this.webdav.saveConfig(settings);
      if (old.url !== webdav.url || old.basePath !== webdav.basePath || old.username !== webdav.username) {
        this.resetDestination('webdav');
      }
      this.updateConfig({ webdav }, true);
      this.publish({ webdavConfigured: configured });
      return webdav;
    });
  }

  clearWebDavSettings() {
    return this.run('clear-webdav', async () => {
      await this.webdav.clearConfig();
      this.resetDestination('webdav');
      this.updateConfig({ webdav: { url: '', basePath: '', username: '', hasSavedPassword: false } }, true);
      this.publish({ webdavConfigured: false });
    });
  }

  setActiveProvider(activeProvider: ActiveProvider) {
    return this.run('set-provider', () => {
      if (activeProvider !== 'none' && !Object.hasOwn(this.providers, activeProvider)) {
        throw new CloudSyncError('unknown-provider', '未知的雲端同步方式。');
      }
      this.updateConfig({ activeProvider }, true);
    });
  }

  setAskOnCloseCanvas(askOnCloseCanvas: boolean) {
    return this.run('set-close-prompt', () => this.updateConfig({ askOnCloseCanvas }));
  }

  setIncludeSettingsBundle(includeSettingsBundle: boolean) {
    return this.run('set-settings-bundle', () => this.updateConfig({ includeSettingsBundle }, true));
  }

  async testConnection(): Promise<CloudSyncConnectionResult> {
    try {
      return await this.run('test-connection', async () => {
        const connection = await this.activeProvider().testConnection();
        this.publish({ connection });
        return connection;
      });
    } catch (error) {
      return syncErrorResult(error);
    }
  }

  private baseline(provider: CloudSyncProvider, key: string) {
    return this.baselines.get(`${provider.kind}:${key}`);
  }

  private async saveBaseline(provider: CloudSyncProvider, key: string, entry: CloudSyncFileEntry, hash: string,
    local: Pick<Baseline, 'localUpdatedAt' | 'localRevision' | 'localContentHash'>) {
    const fileKey = await fileIdentity(entry.name);
    this.baselines.set(`${provider.kind}:${key}`, { provider: provider.kind, hash, fileKey,
      remoteModifiedAt: entry.modifiedAt, syncedAt: this.now(), ...local });
    this.persistConfig(this.snapshot.config);
    this.persistBaselines();
  }

  private async catalog(provider: CloudSyncProvider): Promise<Catalog> {
    const listed = await provider.listRemoteFiles();
    const files = await Promise.all(listed.filter(file => isSafeSyncFileName(file.name)).map(async file => ({
      ...file, ...toFileEntry(file), fileKey: await fileIdentity(file.name),
    })));
    const indexFile = files.find(file => file.name === SYNC_INDEX_FILENAME);
    if (!indexFile) return { files, index: emptyIndex(), indexWritable: true };
    const { data, entry } = await this.download(provider, indexFile);
    let raw: { version?: unknown; items?: unknown; updatedAt?: unknown } | null = null;
    let text = '';
    try {
      text = indexDecoder.decode(data);
      raw = JSON.parse(text);
    } catch { /* Read the files independently of an invalid index. */ }
    const indexWritable = raw?.version === 1 && !!raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items)
      && typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0;
    return { files, index: indexWritable ? parseSyncIndexJson(text) : emptyIndex(), indexVersion: entry, indexWritable };
  }

  private async download(provider: CloudSyncProvider, file: CloudSyncFileEntry) {
    checkSyncFile(file.name);
    const { data, entry } = await provider.downloadFile(file.name);
    checkSyncFile(file.name, data.byteLength);
    const hash = await sha256Hex(data);
    return { data, hash, entry: { ...file, size: data.byteLength, hash,
      modifiedAt: entry?.modifiedAt || file.modifiedAt, etag: entry?.etag } };
  }

  private indexEntry(catalog: Catalog, file: CloudSyncFileEntry) {
    return Object.hasOwn(catalog.index.items, file.name) ? catalog.index.items[file.name] : undefined;
  }

  private verifiedMetadata(catalog: Catalog, entry: CloudSyncFileEntry) {
    const metadata = this.indexEntry(catalog, entry);
    return metadata?.hash === entry.hash ? metadata : undefined;
  }

  private async forScan(provider: CloudSyncProvider, catalog: Catalog, file: RemoteFile): Promise<RemoteFile> {
    const record = this.indexEntry(catalog, file);
    let entry: RemoteFile;
    if (file.hash && hexHash.test(file.hash)) entry = file;
    else if (record && hexHash.test(record.hash) && isStrongEtag(file.etag) && file.etag === record.etag
      && record.size === file.size) entry = { ...file, hash: record.hash };
    else if (file.size <= MAX_SYNC_FILE_BYTES) entry = { ...file, ...(await this.download(provider, file)).entry };
    else entry = { ...file, hash: undefined };
    const metadata = this.verifiedMetadata(catalog, entry);
    return { ...entry, canvasId: metadata?.canvasId, title: metadata?.title };
  }

  private workItem(kind: CloudSyncWorkItem['kind'], title: string, name: string, local?: {
    key: string; modifiedAt: number; hash: string; canvasId?: string;
  }, remote?: CloudSyncFileEntry, baseline?: Baseline): CloudSyncWorkItem {
    return {
      key: local?.key ?? `remote:${name}`, kind, title, fileName: name, canvasId: local?.canvasId,
      status: computeSyncStatus({ local, remote: remote && { hash: remote.hash, modifiedAt: 0 }, baseline }),
      localModifiedAt: local?.modifiedAt, localHash: local?.hash,
      remoteModifiedAt: remote?.modifiedAt, remoteSize: remote?.size, remoteHash: remote?.hash,
      remoteEtag: remote?.etag, lastSyncedAt: baseline?.syncedAt,
    };
  }

  private localHash(canvas: CloudSyncCanvas, baseline?: Baseline) {
    return baseline && baseline.localUpdatedAt === canvas.updatedAt && baseline.localRevision === canvas.revision ? baseline.hash
      : `dirty:${canvas.updatedAt}:${canvas.revision ?? ''}`;
  }

  private async localCanvases() {
    return (await this.projects.listCanvases()).filter(canvas => isSyncCanvasId(canvas.id));
  }

  scan() {
    return this.run('scan', async () => {
      const provider = this.activeProvider();
      const [locals, catalog] = await Promise.all([this.localCanvases(), this.catalog(provider)]);
      const files: RemoteFile[] = [];
      for (const file of catalog.files) {
        if (file.kind === 'project' || (file.kind === 'bundle' && this.snapshot.config.includeSettingsBundle)) {
          files.push(await this.forScan(provider, catalog, file));
        }
      }
      const remaining = new Set(files.filter(file => file.kind === 'project'));
      const items: CloudSyncWorkItem[] = [];
      const matched = new Map<string, RemoteFile>();
      // Reserve established associations and verified IDs before any title-only match.
      for (const canvas of locals) {
        const baseline = this.baseline(provider, canvas.id);
        const remote = [...remaining].find(file => file.fileKey === baseline?.fileKey);
        if (remote) { matched.set(canvas.id, remote); remaining.delete(remote); }
      }
      for (const canvas of locals) {
        if (matched.has(canvas.id)) continue;
        const remote = [...remaining].find(file => !isConflictName(file.name) && file.canvasId === canvas.id);
        if (remote) { matched.set(canvas.id, remote); remaining.delete(remote); }
      }
      for (const canvas of locals) {
        const fileName = buildProjectFileName(canvas.title, canvas.id);
        const candidates = [...remaining].filter(file => nameKey(file.name) === nameKey(fileName));
        const remote = matched.get(canvas.id) ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (remote) remaining.delete(remote);
        const baseline = this.baseline(provider, canvas.id);
        items.push(this.workItem('project', canvas.title, remote?.name ?? fileName, {
          key: canvas.id, canvasId: canvas.id, modifiedAt: canvas.updatedAt, hash: this.localHash(canvas, baseline),
        }, remote, baseline));
      }
      for (const file of remaining) items.push(this.workItem('project', file.title ?? file.name, file.name, undefined, file));
      if (this.snapshot.config.includeSettingsBundle) {
        const baseline = this.baseline(provider, BUNDLE_KEY);
        const bytes = await this.settings.exportBundle(this.snapshot.config.deviceId);
        const hash = await bundleContentHash(bytes);
        const remote = files.find(file => file.name === SETTINGS_BUNDLE_FILENAME);
        items.push(this.workItem('bundle', '筆刷與設定', SETTINGS_BUNDLE_FILENAME, {
          key: BUNDLE_KEY, modifiedAt: baseline?.syncedAt ?? 0,
          hash: baseline?.localContentHash === hash ? baseline.hash : await sha256Hex(bytes),
        }, remote, baseline));
        for (const file of files) {
          if (file.kind === 'bundle' && file !== remote) {
            items.push(this.workItem('bundle', file.title ?? file.name, file.name, undefined, file));
          }
        }
      }
      this.publish({ items });
      return items;
    });
  }

  private async canvasForPacking(canvasId: string) {
    if (!isSyncCanvasId(canvasId)) throw new CloudSyncError('invalid-local-canvas', '只支援單機作品。');
    await this.projects.flushPendingWrites();
    const canvas = await this.projects.getCanvas(canvasId);
    if (!canvas) throw new CloudSyncError('canvas-not-found', '找不到本機作品。');
    const data = await this.projects.packProject(canvasId);
    if (!sameRevision(canvas, await this.projects.getCanvas(canvasId))) {
      throw new CloudSyncError('local-changed', '打包期間作品已變更，請重試。');
    }
    checkSyncFile(buildProjectFileName(canvas.title, canvasId), data.byteLength);
    return { canvas, data };
  }

  private versionOptions(current?: CloudSyncFileEntry): CloudSyncUploadOptions {
    return current ? { expectedHash: current.hash, expectedEtag: isStrongEtag(current.etag) ? current.etag : undefined }
      : { createOnly: true };
  }

  private async writeIndex(provider: CloudSyncProvider, entry: CloudSyncFileEntry, metadata: CloudSyncIndexEntry) {
    // Merge into the latest remote index after the data upload.
    for (let attempt = 0; attempt < 3; attempt++) {
      const catalog = await this.catalog(provider);
      if (!catalog.indexWritable) throw new CloudSyncError('invalid-remote-index', '遠端索引格式無法安全更新。');
      const current = catalog.files.find(file => file.name === entry.name);
      if (!current) throw new CloudSyncError('remote-changed', '已上傳的遠端檔案已變更，請重新掃描。');
      const { hash, entry: verified } = await this.download(provider, current);
      if (hash !== metadata.hash) throw new CloudSyncError('remote-changed', '已上傳的遠端檔案已變更，請重新掃描。');
      catalog.index.items[entry.name] = { ...metadata, size: verified.size, modifiedAt: verified.modifiedAt, etag: verified.etag };
      catalog.index.updatedAt = this.now();
      try {
        await provider.uploadFile(SYNC_INDEX_FILENAME, serializeSyncIndexJson(catalog.index),
          { contentType: 'application/json', ...this.versionOptions(catalog.indexVersion) });
        return;
      } catch (error) {
        if (!(error instanceof CloudSyncError && error.code === 'remote-changed') || attempt === 2) throw error;
      }
    }
  }

  private conflictName(catalog: Catalog, original: string) {
    const existing = new Set(catalog.files.map(file => nameKey(file.name)));
    const now = this.now();
    for (let attempt = 0; attempt < 60; attempt++) {
      const candidate = buildConflictFileName(original, this.snapshot.config.deviceId, now + attempt * 1000);
      if (!existing.has(nameKey(candidate))) return candidate;
    }
    throw new CloudSyncError('conflict-copy-name-unavailable', '無法建立唯一的衝突副本檔名。');
  }

  private async upload(provider: CloudSyncProvider, catalog: Catalog, fileName: string, data: Uint8Array, hash: string,
    remote: CloudSyncFileEntry | undefined, baseline: Baseline | undefined, overwrite: boolean) {
    const isConflict = !!remote && remote.hash !== hash && remote.hash !== baseline?.hash && !overwrite;
    const name = isConflict ? this.conflictName(catalog, fileName) : fileName;
    const contentType = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    if (!isConflict && remote?.hash === hash) return { entry: remote, conflictCopyFileName: undefined };
    const { entry } = await provider.uploadFile(name, data, {
      contentType, ...this.versionOptions(isConflict ? undefined : remote),
    });
    return { entry: { ...entry, name }, conflictCopyFileName: isConflict ? name : undefined };
  }

  private async pushTarget(provider: CloudSyncProvider, catalog: Catalog, canvas: CloudSyncCanvas, baseline?: Baseline) {
    const projects = catalog.files.filter(file => file.kind === 'project');
    const known = projects.filter(file => file.fileKey === baseline?.fileKey);
    if (known.length === 1) return known[0];
    if (known.length > 1) throw new CloudSyncError('ambiguous-file', '遠端有重複的同步檔名。');
    for (const file of projects) {
      if (!isConflictName(file.name) && this.indexEntry(catalog, file)?.canvasId === canvas.id
        && (await this.forScan(provider, catalog, file)).canvasId === canvas.id) return file;
    }
    const name = buildProjectFileName(canvas.title, canvas.id);
    const matches = projects.filter(file => nameKey(file.name) === nameKey(name));
    if (matches.length > 1) throw new CloudSyncError('ambiguous-file', '遠端有重複的同步檔名。');
    return matches[0];
  }

  pushCanvas(canvasId: string, options: CloudSyncPushOptions = {}) {
    return this.run('push-canvas', async () => {
      const provider = this.activeProvider();
      const { canvas, data } = await this.canvasForPacking(canvasId);
      const hash = await sha256Hex(data);
      const baseline = this.baseline(provider, canvasId);
      const catalog = await this.catalog(provider);
      if (!catalog.indexWritable) throw new CloudSyncError('invalid-remote-index', '遠端索引格式無法安全更新。');
      const target = await this.pushTarget(provider, catalog, canvas, baseline);
      const remote = target && (await this.download(provider, target)).entry;
      const applicable = target?.fileKey === baseline?.fileKey ? baseline : undefined;
      const name = target?.name ?? buildProjectFileName(canvas.title, canvasId);
      const unchanged = remote && applicable && applicable.hash === remote.hash
        && this.localHash(canvas, applicable) === remote.hash ? remote : undefined;
      const pushedHash = unchanged?.hash ?? hash;
      const result = unchanged ? { entry: unchanged, conflictCopyFileName: undefined }
        : await this.upload(provider, catalog, name, data, hash, remote, applicable, options.resolveConflict === 'overwrite-remote');
      this.publish({ items: [] });
      if (!result.conflictCopyFileName) await this.saveBaseline(provider, canvasId, result.entry, pushedHash, {
        localUpdatedAt: canvas.updatedAt, localRevision: canvas.revision,
      });
      await this.writeIndex(provider, result.entry, { kind: 'project', hash: pushedHash, modifiedAt: 0,
        canvasId: result.conflictCopyFileName ? undefined : canvasId,
        title: result.conflictCopyFileName ? `${canvas.title}（同步衝突副本）` : canvas.title,
        deviceId: this.snapshot.config.deviceId });
      return { ok: true as const, canvasId, fileName: result.entry.name, hash: pushedHash,
        conflictCopyFileName: result.conflictCopyFileName };
    });
  }

  pullRemoteFile(fileName: string, options: CloudSyncPullOptions = {}) {
    return this.run('pull-canvas', async () => {
      const provider = this.activeProvider();
      checkSyncFile(fileName);
      const catalog = await this.catalog(provider);
      const file = catalog.files.find(item => item.name === fileName && item.kind === 'project');
      if (!file) throw new CloudSyncError('remote-file-missing', '找不到遠端作品。');
      const { data, hash, entry } = await this.download(provider, file);
      const metadata = this.verifiedMetadata(catalog, entry);
      const locals = await this.localCanvases();
      const matchingNames = isConflictName(fileName) ? [] : locals.filter(canvas =>
        nameKey(buildProjectFileName(canvas.title, canvas.id)) === nameKey(fileName));
      const target = options.targetCanvasId ? locals.find(canvas => canvas.id === options.targetCanvasId)
        : locals.find(canvas => this.baseline(provider, canvas.id)?.fileKey === file.fileKey)
          ?? locals.find(canvas => !isConflictName(fileName) && canvas.id === metadata?.canvasId)
          ?? (matchingNames.length === 1 ? matchingNames[0] : undefined);
      if (options.targetCanvasId && !target) throw new CloudSyncError('canvas-not-found', '找不到指定的本機作品。');
      const latest = target && await this.projects.getCanvas(target.id);
      const baseline = target && this.baseline(provider, target.id);
      const sameFile = baseline?.fileKey === file.fileKey;
      if (latest && sameFile && baseline?.hash === hash && this.localHash(latest, baseline) === hash) {
        return { ok: true as const, canvasId: latest.id, createdConflictCopy: false, fileName, hash };
      }
      const canReplace = options.resolveConflict === 'overwrite-local'
        || (!!latest && sameFile && this.localHash(latest, baseline) === baseline?.hash);
      let createdConflictCopy = !!latest && !canReplace;
      const restored = await this.projects.restoreProject(data, { conflictCopy: createdConflictCopy });
      await this.projects.flushPendingWrites();
      let replacedCanvasId: string | undefined;
      if (latest && canReplace) {
        const current = await this.projects.getCanvas(latest.id);
        if (sameRevision(latest, current)) {
          await this.projects.removeCanvas(latest.id);
          this.baselines.delete(`${provider.kind}:${latest.id}`);
          replacedCanvasId = latest.id;
        } else {
          createdConflictCopy = true;
          await this.projects.markConflictCopy?.(restored.id);
        }
      }
      if (!createdConflictCopy) await this.saveBaseline(provider, restored.id, entry, hash, {
        localUpdatedAt: restored.updatedAt, localRevision: restored.revision,
      });
      this.publish({ items: [] });
      return { ok: true as const, canvasId: restored.id, replacedCanvasId, createdConflictCopy, fileName, hash };
    });
  }

  pushSettingsBundle(options: CloudSyncPushOptions = {}) {
    return this.run('push-settings', async () => {
      const provider = this.activeProvider();
      const data = await this.settings.exportBundle(this.snapshot.config.deviceId);
      const [hash, localContentHash, catalog] = await Promise.all([
        sha256Hex(data), bundleContentHash(data), this.catalog(provider),
      ]);
      if (!catalog.indexWritable) throw new CloudSyncError('invalid-remote-index', '遠端索引格式無法安全更新。');
      const target = catalog.files.find(item => item.name === SETTINGS_BUNDLE_FILENAME);
      const remote = target && (await this.download(provider, target)).entry;
      const baseline = this.baseline(provider, BUNDLE_KEY);
      const applicable = target?.fileKey === baseline?.fileKey ? baseline : undefined;
      const unchanged = remote && applicable && applicable.hash === remote.hash
        && applicable.localContentHash === localContentHash ? remote : undefined;
      const pushedHash = unchanged?.hash ?? hash;
      const result = unchanged ? { entry: unchanged, conflictCopyFileName: undefined }
        : await this.upload(provider, catalog, SETTINGS_BUNDLE_FILENAME, data, hash, remote, applicable,
          options.resolveConflict === 'overwrite-remote');
      this.publish({ items: [] });
      if (!result.conflictCopyFileName) await this.saveBaseline(provider, BUNDLE_KEY, result.entry, pushedHash, { localContentHash });
      await this.writeIndex(provider, result.entry, { kind: 'bundle', hash: pushedHash, modifiedAt: 0,
        title: '筆刷與設定', deviceId: this.snapshot.config.deviceId });
      return { ok: true as const, fileName: result.entry.name, hash: pushedHash, conflictCopyFileName: result.conflictCopyFileName };
    });
  }

  pullSettingsBundle(options: { resolveConflict?: 'keep-both' | 'overwrite-local'; fileName?: string } = {}) {
    return this.run('pull-settings', async () => {
      const provider = this.activeProvider();
      const fileName = options.fileName ?? SETTINGS_BUNDLE_FILENAME;
      checkSyncFile(fileName);
      const catalog = await this.catalog(provider);
      const file = catalog.files.find(item => item.name === fileName && item.kind === 'bundle');
      if (!file) throw new CloudSyncError('remote-file-missing', '找不到遠端設定包。');
      const { data, hash, entry } = await this.download(provider, file);
      const local = await this.settings.exportBundle(this.snapshot.config.deviceId);
      const [localContentHash, remoteContentHash] = await Promise.all([bundleContentHash(local), bundleContentHash(data)]);
      const baseline = this.baseline(provider, BUNDLE_KEY);
      const changed = baseline?.localContentHash !== localContentHash;
      if (localContentHash !== remoteContentHash && changed && options.resolveConflict !== 'overwrite-local') {
        throw new CloudSyncError('settings-conflict', '本機設定與遠端設定包不同，請先匯出備份或確認套用遠端設定。');
      }
      const result = localContentHash === remoteContentHash ? { importedBrushes: 0, appliedPrefs: 0 }
        : await this.settings.importBundle(data);
      const applied = await this.settings.exportBundle(this.snapshot.config.deviceId);
      if (fileName === SETTINGS_BUNDLE_FILENAME) {
        await this.saveBaseline(provider, BUNDLE_KEY, entry, hash, { localContentHash: await bundleContentHash(applied) });
      }
      this.publish({ items: [] });
      return { ok: true as const, ...result, fileName, hash };
    });
  }

  async shouldPromptSyncOnClose(canvasId: string) {
    if (!this.environment().allowed || !isSyncCanvasId(canvasId)) return false;
    let snapshot = this.getSnapshot();
    const kind = snapshot.config.activeProvider;
    if (!snapshot.config.askOnCloseCanvas || kind === 'none' || kind === 'google-drive') return false;
    if (!this.dependencies.providers?.[kind]) {
      if (snapshot.operation) return false;
      const configured = kind === 'folder' ? snapshot.folderConfigured : snapshot.webdavConfigured;
      if (!configured && !this.nativeStateLoaded[kind]) {
        try {
          snapshot = await this.refreshNativeState();
        } catch {
          return false;
        }
      }
      if (!snapshot.environment.allowed || snapshot.operation || !snapshot.config.askOnCloseCanvas
        || snapshot.config.activeProvider !== kind) return false;
      if (kind === 'folder' ? !snapshot.folderConfigured
        : !snapshot.webdavConfigured || !snapshot.config.webdav.hasSavedPassword) return false;
      if (kind === 'folder' && snapshot.folderCapability.mode === 'web-fsa') {
        try { if (!(await this.folder.getStatus()).ready) return false; }
        catch { return false; }
      }
    }
    const canvas = await this.projects.getCanvas(canvasId);
    if (!canvas) return false;
    const scanned = this.snapshot.items.find(item => item.canvasId === canvasId);
    if (scanned?.status === 'local-only' || scanned?.status === 'conflict' || scanned?.status === 'local-newer') return true;
    const baseline = this.baseline(this.providers[kind], canvasId);
    return this.localHash(canvas, baseline) !== baseline?.hash;
  }

  exportCanvas(canvasId: string) {
    return this.run('export-canvas', async () => {
      const { canvas, data } = await this.canvasForPacking(canvasId);
      return { fileName: buildProjectFileName(canvas.title, canvasId), data, mimeType: 'application/octet-stream' };
    });
  }

  importCanvas(input: Blob | ArrayBuffer | Uint8Array, fileName = 'Imported.lumina') {
    return this.run('import-canvas', async () => {
      if (!/\.lumina(?:proj)?$/i.test(fileName)) throw new CloudSyncError('invalid-project-file', '請選擇 .lumina 作品檔。');
      checkSyncFile(fileName, input instanceof Blob ? input.size : input.byteLength);
      const data = input instanceof Uint8Array ? input : new Uint8Array(input instanceof Blob ? await input.arrayBuffer() : input);
      const restored = await this.projects.restoreProject(data, { conflictCopy: false });
      await this.projects.flushPendingWrites();
      this.publish({ items: [] });
      return { ok: true as const, canvasId: restored.id };
    });
  }

  exportSettingsBundle() {
    return this.run('export-settings', async () => ({ fileName: SETTINGS_BUNDLE_FILENAME,
      data: await this.settings.exportBundle(this.snapshot.config.deviceId), mimeType: 'application/json' }));
  }

  importSettingsBundle(data: Uint8Array) {
    return this.run('import-settings', async () => {
      const result = await this.settings.importBundle(data);
      this.publish({ items: [] });
      return result;
    });
  }
}

export const cloudSyncEngine = new CloudSyncEngine();
