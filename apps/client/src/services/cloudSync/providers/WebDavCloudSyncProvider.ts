import { isCloudSyncEnvironmentAllowed, isSafeSyncFileName, validateWebDavEndpoint } from '../environmentGuard.ts';
import { sha256Hex } from '../syncDiff.ts';
import { MAX_SYNC_FILE_BYTES } from '../types.ts';
import type { CloudSyncConnectionResult, CloudSyncProvider, NativeCloudSyncBridge } from '../types.ts';
import { buildBasicAuthHeader, joinWebDavUrl, normalizeWebDavBasePath, parsePropfindXml,
  PROPFIND_REQUEST_BODY } from '../webdavProtocol.ts';
import {
  checkRemoteVersion, checkSyncFile, CloudSyncError, getNativeCloudSyncContext, requireCloudSyncEnvironment,
  requireEncryptedBridge, syncErrorResult, toFileEntry,
} from './FolderCloudSyncProvider.ts';
import type { CloudSyncEnvironmentCheck, CloudSyncUploadOptions } from './FolderCloudSyncProvider.ts';

export type WebDavSettings = Parameters<NativeCloudSyncBridge['webdav']['saveConfig']>[0];
type BrowserSession = { url: string; basePath: string; username: string; password: string };

export function isStrongEtag(etag?: string): etag is string {
  return !!etag && /^"[^"\r\n]*"$/.test(etag);
}

function checkResponse(response: Response) {
  if (response.ok) return;
  if (response.status === 412) throw new CloudSyncError('remote-changed', '遠端檔案已變更，請重新掃描。');
  if (response.status === 404) throw new CloudSyncError('remote-file-missing', '找不到遠端檔案。');
  throw new CloudSyncError('webdav-http-error', `WebDAV 請求失敗（HTTP ${response.status}）。`);
}

export class WebDavCloudSyncProvider implements CloudSyncProvider {
  readonly kind = 'webdav';
  private session?: BrowserSession;

  constructor(
    private readonly environment: CloudSyncEnvironmentCheck = isCloudSyncEnvironmentAllowed,
    private readonly nativeContext = getNativeCloudSyncContext,
    private readonly fetchRequest: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private native() {
    requireCloudSyncEnvironment(this.environment);
    const context = this.nativeContext();
    return context ? requireEncryptedBridge(context).webdav : undefined;
  }

  async getConfig() {
    const native = this.native();
    if (native) {
      const value = await native.getConfig();
      return {
        configured: value.configured ?? !!value.url, url: value.url, basePath: value.basePath,
        username: value.username, hasSavedPassword: value.hasSavedPassword ?? value.hasPassword ?? false,
      };
    }
    const { url = '', basePath = '', username = '', password = '' } = this.session ?? {};
    return { configured: !!this.session, url, basePath, username, hasSavedPassword: !!password };
  }

  async saveConfig(settings: WebDavSettings) {
    const native = this.native();
    const endpoint = validateWebDavEndpoint(settings.url);
    if (!endpoint.ok) throw new CloudSyncError(endpoint.errorCode, endpoint.error);
    let basePath: string;
    try { basePath = normalizeWebDavBasePath(settings.basePath); }
    catch { throw new CloudSyncError('invalid-base-path', 'WebDAV 資料夾路徑無效。'); }
    const url = endpoint.normalizedUrl;
    const username = settings.username ?? '';
    if (/[:\r\n]/.test(username)) throw new CloudSyncError('invalid-username', 'WebDAV 帳號格式無效。');
    if (native) {
      await native.saveConfig({ ...settings, url, basePath, username });
    } else {
      const prior = this.session;
      const keptPassword = prior && (settings.keepExistingPassword ?? settings.password === undefined)
        && prior.url === url && prior.username === username ? prior.password : '';
      this.session = { url, basePath, username, password: settings.password || keptPassword };
    }
    return this.getConfig();
  }

  async clearConfig() {
    requireCloudSyncEnvironment(this.environment);
    await this.nativeContext()?.bridge?.webdav.clearConfig();
    this.session = undefined;
  }

  private browserSession() {
    if (!this.session) throw new CloudSyncError('webdav-not-configured', '請先設定 WebDAV 連線。');
    return this.session;
  }

  private async request(session: BrowserSession, url: string, init: RequestInit) {
    requireCloudSyncEnvironment(this.environment);
    const headers = new Headers(init.headers);
    if (session.username || session.password) headers.set('Authorization', buildBasicAuthHeader(session.username, session.password));
    try {
      return await this.fetchRequest(url, { ...init, headers, mode: 'cors', credentials: 'omit',
        cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new CloudSyncError('cors-blocked', '瀏覽器無法連線，請檢查 WebDAV 的 CORS 與網路設定。');
      }
      throw error;
    }
  }

  private collectionUrl(session: BrowserSession, path = session.basePath) {
    const url = new URL(joinWebDavUrl(session.url, path));
    url.pathname = url.pathname.replace(/\/$/, '') + '/';
    return url;
  }

  private propfind(session: BrowserSession, url: URL, depth: '0' | '1') {
    return this.request(session, url.href, { method: 'PROPFIND',
      headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPFIND_REQUEST_BODY });
  }

  private async ensureCollection(session: BrowserSession) {
    const collection = this.collectionUrl(session);
    let response = await this.propfind(session, collection, '0');
    if (response.status === 404) {
      let path = '';
      for (const segment of session.basePath.split('/').filter(Boolean)) {
        path += '/' + segment;
        const created = await this.request(session, this.collectionUrl(session, path).href, { method: 'MKCOL' });
        if (created.status !== 405) checkResponse(created);
      }
      response = await this.propfind(session, collection, '0');
    }
    checkResponse(response);
  }

  async testConnection(): Promise<CloudSyncConnectionResult> {
    try {
      const native = this.native();
      if (native) {
        const result = await native.test();
        return typeof result === 'boolean' ? { ok: result } : { ok: result.ok, errorCode: result.errorCode };
      }
      const session = this.browserSession();
      const options = await this.request(session, this.collectionUrl(session).href, { method: 'OPTIONS' });
      if (![404, 405, 501].includes(options.status)) checkResponse(options);
      await this.ensureCollection(session);
      return { ok: true };
    } catch (error) {
      return syncErrorResult(error);
    }
  }

  async listRemoteFiles() {
    const native = this.native();
    if (native) return (await native.list()).filter(item => isSafeSyncFileName(item.name)).map(toFileEntry);
    const session = this.browserSession();
    const collection = this.collectionUrl(session);
    const response = await this.propfind(session, collection, '1');
    if (response.status === 404) return [];
    checkResponse(response);
    return parsePropfindXml(await response.text(), collection.href).filter(item => {
      if (item.isCollection || !isSafeSyncFileName(item.name)) return false;
      try {
        const href = new URL(item.href, collection);
        const target = new URL(joinWebDavUrl(session.url, session.basePath, item.name));
        return href.origin === target.origin && decodeURIComponent(href.pathname) === decodeURIComponent(target.pathname);
      } catch { return false; }
    }).map(toFileEntry);
  }

  async uploadFile(name: string, data: Uint8Array, options?: CloudSyncUploadOptions) {
    const native = this.native();
    checkSyncFile(name, data.byteLength);
    const hash = await sha256Hex(data);
    const contentType = options?.contentType ?? 'application/octet-stream';
    if (native) {
      if (options?.createOnly || options?.expectedHash || options?.expectedEtag) {
        const found = (await native.list()).find(item => item.name === name);
        const entry = found && toFileEntry({ ...found,
          hash: options.expectedHash ? await sha256Hex(await native.download(name)) : found.hash });
        checkRemoteVersion(entry, options);
      }
      const result = await native.upload(name, data, contentType);
      if (!result) throw new CloudSyncError('upload-failed', 'WebDAV 伺服器未能儲存檔案。');
      return { entry: toFileEntry(typeof result === 'object' ? result : {
        name, size: data.byteLength, modifiedAt: 0, hash,
      }) };
    }
    const session = this.browserSession();
    await this.ensureCollection(session);
    const headers = new Headers({ 'Content-Type': contentType });
    if (options?.createOnly) headers.set('If-None-Match', '*');
    let etag = options?.expectedEtag;
    if (options?.expectedHash) {
      const current = await this.downloadFile(name);
      checkRemoteVersion(current.entry, options);
      etag = current.entry?.etag;
      if (!isStrongEtag(etag)) {
        throw new CloudSyncError('webdav-etag-required', '更新遠端檔案需要 WebDAV GET 提供可讀取的強 ETag。');
      }
    }
    if (isStrongEtag(etag)) headers.set('If-Match', etag);
    const response = await this.request(session, joinWebDavUrl(session.url, session.basePath, name),
      { method: 'PUT', headers, body: Uint8Array.from(data) });
    checkResponse(response);
    return { entry: this.responseEntry(response, name, data.byteLength, hash) };
  }

  private responseEntry(response: Response, name: string, size: number, hash: string) {
    return toFileEntry({ name, size, hash, modifiedAt: Date.parse(response.headers.get('Last-Modified') ?? '') || 0,
      etag: response.headers.get('ETag') ?? undefined });
  }

  async downloadFile(name: string) {
    const native = this.native();
    checkSyncFile(name);
    if (native) {
      const data = await native.download(name);
      checkSyncFile(name, data.byteLength);
      return { data };
    }
    const session = this.browserSession();
    const response = await this.request(session, joinWebDavUrl(session.url, session.basePath, name), { method: 'GET' });
    checkResponse(response);
    const reader = response.body?.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_SYNC_FILE_BYTES) {
            await reader.cancel();
            checkSyncFile(name, size);
          }
          parts.push(value);
        }
      } finally { reader.releaseLock(); }
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      data.set(part, offset);
      offset += part.byteLength;
    }
    return { data, entry: this.responseEntry(response, name, size, await sha256Hex(data)) };
  }

  async deleteFile(name: string) {
    const native = this.native();
    checkSyncFile(name);
    if (native) {
      if (await native.remove(name) === false) throw new CloudSyncError('delete-failed', '無法移除同步檔案。');
    } else {
      const session = this.browserSession();
      checkResponse(await this.request(session, joinWebDavUrl(session.url, session.basePath, name), { method: 'DELETE' }));
    }
  }
}
