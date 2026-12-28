import { isCloudSyncEnvironmentAllowed, isSafeSyncFileName } from '../environmentGuard.ts';
import { sha256Hex } from '../syncDiff.ts';
import { MAX_SYNC_FILE_BYTES, SETTINGS_BUNDLE_FILENAME, SYNC_INDEX_FILENAME } from '../types.ts';
import type {
  CloudSyncConnectionResult, CloudSyncFileEntry, CloudSyncProvider, NativeCloudSyncBridge,
  NativeCloudSyncFileMeta,
} from '../types.ts';

export type CloudSyncEnvironmentCheck = typeof isCloudSyncEnvironmentAllowed;
export type CloudSyncUploadOptions = NonNullable<Parameters<CloudSyncProvider['uploadFile']>[2]> & {
  expectedHash?: string;
  createOnly?: boolean;
};

// This flag requires encryption of the entire native configuration, including the folder location.
export type SecureCloudSyncBridge = NativeCloudSyncBridge & { encryptedConfig?: boolean };
type NativeContext = { bridge?: SecureCloudSyncBridge; mode: 'electron' | 'android-saf' };

export class CloudSyncError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function requireCloudSyncEnvironment(check: CloudSyncEnvironmentCheck) {
  const result = check();
  if (!result.allowed) throw new CloudSyncError('environment-blocked', '此環境禁止使用雲端同步。');
  return result;
}

export function getNativeCloudSyncContext(): NativeContext | undefined {
  if (typeof window === 'undefined') return undefined;
  const page = window as unknown as {
    atelierDesktop?: { isElectron?: boolean; cloudSync?: SecureCloudSyncBridge };
    atelierMobile?: { isAndroid?: boolean; cloudSync?: SecureCloudSyncBridge };
  };
  if (page.atelierDesktop?.cloudSync || page.atelierDesktop?.isElectron) {
    return { bridge: page.atelierDesktop?.cloudSync, mode: 'electron' };
  }
  if (page.atelierMobile?.cloudSync || page.atelierMobile?.isAndroid) {
    return { bridge: page.atelierMobile?.cloudSync, mode: 'android-saf' };
  }
}

export function requireEncryptedBridge(context: NativeContext): SecureCloudSyncBridge {
  if (context.bridge?.encryptedConfig !== true) {
    throw new CloudSyncError('secure-native-config-unavailable', '此版本的原生橋接尚未支援完整設定加密。');
  }
  return context.bridge;
}

export function checkSyncFile(name: string, size = 0) {
  if (!isSafeSyncFileName(name)) throw new CloudSyncError('unsafe-file-name', '同步檔名不符合規範。');
  if (size > MAX_SYNC_FILE_BYTES) throw new CloudSyncError('file-too-large', '同步檔案超過大小上限。');
}

export function toFileEntry(meta: NativeCloudSyncFileMeta): CloudSyncFileEntry {
  const { name, size, modifiedAt, etag, hash } = meta;
  return {
    name, size, modifiedAt, etag, hash, id: name, relativePath: name,
    kind: name === SYNC_INDEX_FILENAME || name.startsWith('.lumina-sync-index.conflict-') ? 'index'
      : name === SETTINGS_BUNDLE_FILENAME || name.startsWith('lumina-settings-bundle.conflict-') ? 'bundle' : 'project',
  };
}

export function syncErrorResult(error: unknown): CloudSyncConnectionResult {
  return error instanceof CloudSyncError
    ? { ok: false, errorCode: error.code, error: error.message }
    : { ok: false, errorCode: 'operation-failed', error: '雲端同步作業失敗。' };
}

export function checkRemoteVersion(entry: CloudSyncFileEntry | undefined, options?: CloudSyncUploadOptions) {
  if ((options?.createOnly && entry) || (options?.expectedHash && entry?.hash !== options.expectedHash)
    || (options?.expectedEtag && entry?.etag !== options.expectedEtag)) {
    throw new CloudSyncError('remote-changed', '遠端檔案已變更，請重新掃描。');
  }
}

type DirectoryHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterableIterator<FileSystemHandle>;
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
};
type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<DirectoryHandle>;

export interface FolderCapability {
  mode: 'electron' | 'android-saf' | 'web-fsa' | 'web-manual';
  supportsAutoDirectory: boolean;
}

function directoryPicker(): DirectoryPicker | undefined {
  if (typeof window === 'undefined') return undefined;
  const picker = (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return typeof picker === 'function' ? picker.bind(window) : undefined;
}

export function getFolderCapability(): FolderCapability {
  const native = getNativeCloudSyncContext();
  if (native) return { mode: native.mode, supportsAutoDirectory: native.bridge?.encryptedConfig === true };
  return directoryPicker() ? { mode: 'web-fsa', supportsAutoDirectory: true }
    : { mode: 'web-manual', supportsAutoDirectory: false };
}

async function directoryHandleRequest<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('lumina-cloud-sync-fsa', 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('handles'); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('handles', mode);
      const result = request(transaction.objectStore('handles'));
      transaction.oncomplete = () => resolve(result.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function unsupportedFolder() {
  return new CloudSyncError('UNSUPPORTED_WEB_FOLDER', '此瀏覽器不支援資料夾同步，請使用手動匯入或匯出。');
}

export class FolderCloudSyncProvider implements CloudSyncProvider {
  readonly kind = 'folder';
  private handle?: DirectoryHandle;

  constructor(
    private readonly environment: CloudSyncEnvironmentCheck = isCloudSyncEnvironmentAllowed,
    private readonly nativeContext = getNativeCloudSyncContext,
  ) {}

  private native() {
    requireCloudSyncEnvironment(this.environment);
    const context = this.nativeContext();
    return context ? requireEncryptedBridge(context).folder : undefined;
  }

  private async savedHandle(): Promise<DirectoryHandle | undefined> {
    if (!directoryPicker()) return undefined;
    this.handle ??= await directoryHandleRequest('readonly', store => store.get('sync-folder'));
    return this.handle;
  }

  private async webDirectory(requestPermission = false) {
    if (!directoryPicker()) throw unsupportedFolder();
    const handle = await this.savedHandle();
    if (!handle) throw new CloudSyncError('folder-not-configured', '請先選擇同步資料夾。');
    const options = { mode: 'readwrite' } as const;
    if (await handle.queryPermission(options) === 'granted') return handle;
    if (requestPermission && await handle.requestPermission(options) === 'granted') return handle;
    throw new CloudSyncError('folder-permission-required', '請用測試連線重新授權同步資料夾。');
  }

  async pickWebDirectory() {
    requireCloudSyncEnvironment(this.environment);
    const picker = directoryPicker();
    if (this.nativeContext() || !picker) throw unsupportedFolder();
    try {
      const handle = await picker({ mode: 'readwrite' });
      // Only the browser's structured-cloneable capability is persisted.
      await directoryHandleRequest('readwrite', store => store.put(handle, 'sync-folder'));
      this.handle = handle;
      return { configured: true, label: handle.name };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      throw error;
    }
  }

  async pickFolder() {
    const native = this.native();
    return native ? this.folderSummary(await native.pick()) : this.pickWebDirectory();
  }

  async getStatus(): Promise<{ configured: boolean; label?: string; ready?: boolean }> {
    const native = this.native();
    if (native) return this.folderSummary(await native.getStatus()) ?? { configured: false };
    const handle = await this.savedHandle();
    return { configured: !!handle, label: handle?.name,
      ready: !!handle && await handle.queryPermission({ mode: 'readwrite' }) === 'granted' };
  }

  private folderSummary(status: Awaited<ReturnType<NativeCloudSyncBridge['folder']['pick']>>) {
    if (!status) return null;
    const path = status.label || status.folderPath || status.path || '';
    let label: string | undefined;
    try {
      label = decodeURIComponent(path).split(/[/\\]/).filter(Boolean).at(-1)?.split(':').at(-1);
    } catch {
      label = path.split(/[/\\]/).filter(Boolean).at(-1);
    }
    return { configured: status.configured, label };
  }

  async clearFolder() {
    requireCloudSyncEnvironment(this.environment);
    const context = this.nativeContext();
    if (context) await context.bridge?.folder.clear();
    else if (directoryPicker()) await directoryHandleRequest('readwrite', store => store.delete('sync-folder'));
    this.handle = undefined;
  }

  async testConnection(): Promise<CloudSyncConnectionResult> {
    try {
      const native = this.native();
      if (native) {
        const result = await native.test();
        return typeof result === 'boolean' ? { ok: result } : { ok: result.ok, errorCode: result.errorCode };
      }
      return { ok: true, label: (await this.webDirectory(true)).name };
    } catch (error) {
      return syncErrorResult(error);
    }
  }

  async listRemoteFiles() {
    const native = this.native();
    if (native) return (await native.list()).filter(item => isSafeSyncFileName(item.name)).map(toFileEntry);
    const directory = await this.webDirectory();
    const entries: CloudSyncFileEntry[] = [];
    for await (const handle of directory.values()) {
      if (handle.kind !== 'file' || !isSafeSyncFileName(handle.name)) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      if (file.size > MAX_SYNC_FILE_BYTES) {
        entries.push(toFileEntry({ name: handle.name, size: file.size, modifiedAt: file.lastModified }));
        continue;
      }
      entries.push(await this.webFileEntry(file, handle.name));
    }
    return entries;
  }

  private async webFileEntry(file: File, name: string, data?: Uint8Array) {
    checkSyncFile(name, file.size);
    return toFileEntry({ name, size: file.size, modifiedAt: file.lastModified,
      hash: await sha256Hex(data ?? new Uint8Array(await file.arrayBuffer())) });
  }

  async uploadFile(name: string, data: Uint8Array, options?: CloudSyncUploadOptions) {
    const native = this.native();
    checkSyncFile(name, data.byteLength);
    if (native) {
      if (options?.createOnly || options?.expectedHash || options?.expectedEtag) {
        const found = (await native.list()).find(item => item.name === name);
        const entry = found && toFileEntry({ ...found,
          hash: options.expectedHash ? await sha256Hex(await native.read(name)) : found.hash });
        checkRemoteVersion(entry, options);
      }
      const result = await native.write(name, data);
      if (!result) throw new CloudSyncError('upload-failed', '資料夾未能儲存同步檔案。');
      return { entry: toFileEntry(typeof result === 'object' ? result : {
        name, size: data.byteLength, modifiedAt: 0, hash: await sha256Hex(data),
      }) };
    }
    const directory = await this.webDirectory();
    if (options?.createOnly || options?.expectedHash || options?.expectedEtag) {
      let existing: File | undefined;
      try { existing = await (await directory.getFileHandle(name)).getFile(); }
      catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
      }
      const entry = existing && (options.expectedHash ? await this.webFileEntry(existing, name)
        : toFileEntry({ name, size: existing.size, modifiedAt: existing.lastModified }));
      checkRemoteVersion(entry, options);
    }
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(Uint8Array.from(data));
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
    const file = await handle.getFile();
    return { entry: await this.webFileEntry(file, name) };
  }

  async downloadFile(name: string) {
    const native = this.native();
    checkSyncFile(name);
    if (native) {
      const data = await native.read(name);
      checkSyncFile(name, data.byteLength);
      return { data };
    }
    const file = await (await (await this.webDirectory()).getFileHandle(name)).getFile();
    checkSyncFile(name, file.size);
    const data = new Uint8Array(await file.arrayBuffer());
    return { data, entry: await this.webFileEntry(file, name, data) };
  }

  async deleteFile(name: string) {
    const native = this.native();
    checkSyncFile(name);
    if (!native) await (await this.webDirectory()).removeEntry(name);
    else if (await native.remove(name) === false) throw new CloudSyncError('delete-failed', '無法移除同步檔案。');
  }
}
