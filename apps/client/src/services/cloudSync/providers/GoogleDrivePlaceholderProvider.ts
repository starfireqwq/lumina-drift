import type { CloudSyncConnectionResult, CloudSyncProvider } from '../types.ts';
import { CloudSyncError, syncErrorResult } from './FolderCloudSyncProvider.ts';

function unavailable() {
  return new CloudSyncError('google-drive-not-enabled', 'Google Drive 同步尚未啟用。');
}

export class GoogleDrivePlaceholderProvider implements CloudSyncProvider {
  readonly kind = 'google-drive';

  async listRemoteFiles(): ReturnType<CloudSyncProvider['listRemoteFiles']> { throw unavailable(); }
  async uploadFile(..._args: Parameters<CloudSyncProvider['uploadFile']>): ReturnType<CloudSyncProvider['uploadFile']> {
    throw unavailable();
  }
  async downloadFile(_name: string): ReturnType<CloudSyncProvider['downloadFile']> { throw unavailable(); }
  async deleteFile(_name: string): Promise<void> { throw unavailable(); }
  async testConnection(): Promise<CloudSyncConnectionResult> { return syncErrorResult(unavailable()); }
}
