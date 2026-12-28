export const SYNC_INDEX_FILENAME = '.lumina-sync-index.json';
export const SETTINGS_BUNDLE_FILENAME = 'lumina-settings-bundle.json';
export const MAX_SYNC_FILE_BYTES = 512 * 1024 * 1024;

export type CloudSyncProviderKind = 'folder' | 'webdav' | 'google-drive';
export type CloudSyncFileKind = 'project' | 'bundle' | 'index';
export type CloudSyncStatus = 'local-only' | 'remote-only' | 'synced' | 'local-newer' | 'remote-newer' | 'conflict';

export interface NativeCloudSyncFileMeta {
  name: string;
  size: number;
  modifiedAt: number;
  etag?: string;
  hash?: string;
}

export interface CloudSyncFileEntry extends NativeCloudSyncFileMeta {
  id: string;
  relativePath: string;
  kind: CloudSyncFileKind;
  canvasId?: string;
  title?: string;
  deviceId?: string;
}

export interface CloudSyncConnectionResult {
  ok: boolean;
  label?: string;
  error?: string;
  errorCode?: string;
  details?: string;
}

export interface CloudSyncProvider {
  readonly kind: CloudSyncProviderKind;
  listRemoteFiles(): Promise<CloudSyncFileEntry[]>;
  uploadFile(relativePath: string, data: Uint8Array, options?: {
    contentType?: string;
    expectedEtag?: string;
  }): Promise<{ entry: CloudSyncFileEntry }>;
  downloadFile(relativePath: string): Promise<{ data: Uint8Array; entry?: CloudSyncFileEntry }>;
  deleteFile(relativePath: string): Promise<void>;
  testConnection(): Promise<CloudSyncConnectionResult>;
}

// Items are keyed by the safe relative filename.
export interface CloudSyncIndexEntry {
  hash: string;
  modifiedAt: number;
  size?: number;
  etag?: string;
  canvasId?: string;
  title?: string;
  deviceId?: string;
  kind?: CloudSyncFileKind;
}

export interface CloudSyncIndexFile {
  version: 1;
  updatedAt: number;
  items: Record<string, CloudSyncIndexEntry>;
}

export interface LocalSyncStateRecord {
  hash: string;
  remoteModifiedAt?: number;
  remoteEtag?: string;
  syncedAt: number;
  relativePath: string;
  provider: CloudSyncProviderKind;
}

export interface NativeCloudSyncWebDavConfigSummary {
  url: string;
  basePath: string;
  username: string;
  configured?: boolean;
  hasSavedPassword?: boolean;
  hasPassword?: boolean;
  encryptionAvailable?: boolean;
}

export interface CloudSyncConfig {
  activeProvider: 'none' | 'folder' | 'webdav';
  askOnCloseCanvas: boolean;
  includeSettingsBundle: boolean;
  deviceId: string;
  folder: {
    path?: string;
    label?: string;
    mode?: 'electron' | 'android-saf' | 'web-fsa' | 'web-manual';
  };
  webdav: {
    url: string;
    basePath: string;
    username: string;
    hasSavedPassword: boolean;
  };
}

export interface NativeCloudSyncFolderStatus {
  configured: boolean;
  folderPath?: string;
  path?: string;
  label?: string;
}

interface NativeFileStore {
  test(): Promise<boolean | CloudSyncConnectionResult>;
  list(): Promise<NativeCloudSyncFileMeta[]>;
  remove(relativeName: string): Promise<boolean | void>;
}

export interface NativeCloudSyncBridge {
  folder: NativeFileStore & {
    pick(): Promise<NativeCloudSyncFolderStatus | null>;
    getStatus(): Promise<NativeCloudSyncFolderStatus>;
    clear(): Promise<NativeCloudSyncFolderStatus | void>;
    read(relativeName: string): Promise<Uint8Array>;
    write(relativeName: string, data: Uint8Array): Promise<boolean | NativeCloudSyncFileMeta>;
  };
  webdav: NativeFileStore & {
    getConfig(): Promise<NativeCloudSyncWebDavConfigSummary>;
    saveConfig(config: {
      url: string;
      basePath?: string;
      username?: string;
      password?: string;
      keepExistingPassword?: boolean;
    }): Promise<NativeCloudSyncWebDavConfigSummary>;
    clearConfig(): Promise<NativeCloudSyncWebDavConfigSummary | void>;
    download(relativeName: string): Promise<Uint8Array>;
    upload(relativeName: string, data: Uint8Array, contentType?: string): Promise<boolean | NativeCloudSyncFileMeta>;
  };
}
