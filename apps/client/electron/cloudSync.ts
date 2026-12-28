import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as https from 'node:https';
import { createHash, randomBytes } from 'node:crypto';
import { URL } from 'node:url';

const MAX = 512 * 1024 * 1024;
type Bytes = Uint8Array | string;
type Vault = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
  getSelectedStorageBackend?(): string;
};
export type WebDavConfig = { url: string; basePath?: string; username?: string; password?: string; keepExistingPassword?: boolean };
type StoredWebDavConfig = { url: string; basePath: string; username: string; password: string };

function bytes(value: Bytes) {
  if (typeof value === 'string') {
    if (value.length > Math.ceil(MAX / 3) * 4) throw Error('File exceeds 512 MB');
    value = Buffer.from(value, 'base64');
  }
  if (!(value instanceof Uint8Array) || value.length > MAX) throw Error('Invalid data or file exceeds 512 MB');
  return value;
}

export function isSafeSyncFileName(name: string) {
  return typeof name === 'string' && !/[\/\\:\x00-\x1f\x7f-\x9f]|[.][.]/.test(name)
    && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(name)
    && (/^.+\.lumina(proj)?$/i.test(name) || name === 'lumina-settings-bundle.json' || name === '.lumina-sync-index.json'
      || (name.length <= 180 && /^(?:lumina-settings-bundle|\.lumina-sync-index)\.conflict-\d{8}-\d{6}-[a-zA-Z0-9_-]+\.json$/.test(name)));
}
function safeName(name: string) {
  if (!isSafeSyncFileName(name)) throw Error('Unsafe sync filename');
  return name;
}
export function resolveSafeFilePath(rootDir: string, relativeName: string) {
  const root = fs.realpathSync(rootDir);
  const target = path.resolve(root, safeName(relativeName));
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!target.startsWith(prefix)) throw Error('Outside sync folder');
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
      !fs.realpathSync(target).startsWith(prefix))) throw Error('Unsafe sync target');
  return target;
}

function atomic(target: string, data: Uint8Array | string) {
  const tmp = path.join(path.dirname(target), '.lumina-sync-tmp-' + randomBytes(16).toString('hex') + '.tmp');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, target); return; }
      catch (e) {
        if (i >= 3 || !['EBUSY', 'EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code || '')) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
      }
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

function checkHost(raw: string, clear: boolean, resolved = false) {
  const host = raw.toLowerCase().replace(/^\[|\]$|\.$/g, '');
  if (!host || host === 'metadata.google.internal' || /^169\.254\.|^0\.|^::$|^::ffff:|^fe[89ab][0-9a-f]:/.test(host))
    throw Error('Blocked WebDAV host');
  if (clear && !(host === '::1' || (!resolved && (host === 'localhost' || host.endsWith('.local'))) ||
    /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7]))\./.test(host)
    && /^\d+\.\d+\.\d+\.\d+$/.test(host))) throw Error('Public WebDAV requires HTTPS');
}
function segments(raw: string) {
  return raw.split('/').filter(Boolean).map(part => {
    const s = decodeURIComponent(part);
    if (s === '.' || s === '..' || /[\\/%\x00-\x1f\x7f]/.test(s)) throw Error('Unsafe WebDAV path');
    return encodeURIComponent(s);
  });
}
export function validateWebDavUrl(rawUrl: string) {
  if (!/^https?:\/\//i.test(rawUrl) || /[\\?#\x00-\x20]|^[^/]+\/\/[^/]*@/.test(rawUrl)) throw Error('Invalid WebDAV URL');
  const url = new URL(rawUrl);
  if (url.username || url.password || url.port === '0') throw Error('Invalid WebDAV authority');
  checkHost(url.hostname, url.protocol === 'http:');
  segments(rawUrl.replace(/^[^/]+\/\/[^/]*/, ''));
  return url;
}

function parseList(xml: string, request: URL) {
  const files = [];
  const prefix = decodeURIComponent(request.pathname);
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?response\s*>/gi)) {
    const body = match[1];
    if (/<(?:[\w.-]+:)?collection\b/i.test(body)) continue;
    const prop = (tag: string) => (new RegExp('<(?:[\\w.-]+:)?' + tag + '\\b[^>]*>([^<]*)<', 'i').exec(body)?.[1] || '')
      .trim().replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    try {
      const href = new URL(prop('href'), request);
      const p = decodeURIComponent(href.pathname);
      const name = p.slice(prefix.length);
      if (href.origin !== request.origin || !p.startsWith(prefix) || !isSafeSyncFileName(name)) continue;
      const lastModified = prop('getlastmodified');
      files.push({ name, size: Number(prop('getcontentlength')) || 0, lastModified,
        modifiedAt: Date.parse(lastModified) || 0, etag: prop('getetag') });
    } catch { /* Ignore malformed hrefs. */ }
  }
  return files;
}

function send(url: URL, auth: string, method: string, data: Uint8Array = new Uint8Array(), type = 'application/octet-stream', depth = 0) {
  const clear = url.protocol === 'http:';
  return new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
    const req = (clear ? http : https).request(url, {
      method, agent: false, headers: { Authorization: auth, 'Content-Length': data.length,
        'Content-Type': type, ...(method === 'PROPFIND' ? { Depth: depth } : {}) },
    }, res => {
      const limit = method === 'GET' ? MAX : 8 * 1024 * 1024;
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        if ((size += chunk.length) > limit) res.destroy(Error('WebDAV response too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) }));
      if (Number(res.headers['content-length']) > limit) res.destroy(Error('WebDAV response too large'));
    });
    // Check the actual socket lookup, including DNS aliases. Never follow redirects.
    req.on('socket', socket => socket.on('lookup', (error, address) => {
      if (!error) {
        try { checkHost(new URL('http://' + (address.includes(':') ? '[' + address + ']' : address)).hostname, clear, true); }
        catch { socket.destroy(Error('Blocked WebDAV address')); }
      }
    }));
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(Error('WebDAV timeout')));
    req.end(data);
  });
}

export class CloudSyncElectronService {
  private config: string;
  private credentials: string;
  private vault: Vault;
  private hashes = new Map<string, { stamp: string; hash: string }>();

  constructor(userDataDir: string, safeStorage: Vault) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.config = path.join(userDataDir, 'cloud-sync-config.json');
    this.credentials = path.join(userDataDir, 'cloud-sync-credentials.json');
    this.vault = safeStorage;
  }

  getFolderStatus() {
    let folderPath = '';
    if (fs.existsSync(this.config)) {
      const saved = JSON.parse(fs.readFileSync(this.config, 'utf8'));
      if (saved.sealed !== undefined) {
        ({ folderPath } = this.unseal<{ folderPath: string }>(saved.sealed));
      } else if (saved.folderPath) {
        folderPath = String(saved.folderPath);
        this.saveSealed(this.config, { folderPath });
      }
    }
    return { configured: !!folderPath, folderPath };
  }
  private root() {
    const root = this.getFolderStatus().folderPath;
    if (!root || fs.realpathSync(root) !== root || !fs.statSync(root).isDirectory()) throw Error('Sync folder unavailable');
    return root;
  }
  setFolderPath(dirPath: string) {
    const folderPath = fs.realpathSync(dirPath);
    if (!fs.statSync(folderPath).isDirectory()) throw Error('Expected directory');
    this.saveSealed(this.config, { folderPath });
    return this.getFolderStatus();
  }
  clearFolder() { fs.rmSync(this.config, { force: true }); return this.getFolderStatus(); }
  testFolder() { fs.accessSync(this.root(), fs.constants.R_OK | fs.constants.W_OK); return true; }
  writeFolderFile(name: string, data: Bytes) {
    atomic(resolveSafeFilePath(this.root(), name), bytes(data));
    return true;
  }
  readFolderFile(name: string) {
    const file = resolveSafeFilePath(this.root(), name);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX) throw Error('Invalid file or exceeds 512 MB');
      const result = new Uint8Array(stat.size);
      for (let offset = 0; offset < result.length;) {
        const count = fs.readSync(fd, result, offset, result.length - offset, null);
        if (!count) throw Error('Sync file changed');
        offset += count;
      }
      return result;
    } finally { fs.closeSync(fd); }
  }
  deleteFolderFile(name: string) { fs.unlinkSync(resolveSafeFilePath(this.root(), name)); return true; }
  listFolderFiles() {
    const root = this.root();
    const files = [];
    const next = new Map<string, { stamp: string; hash: string }>();
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const name = entry.name;
      if (!entry.isFile() || !isSafeSyncFileName(name)) continue;
      const stat = fs.lstatSync(path.join(root, name));
      if (stat.nlink !== 1 || stat.size > MAX) continue;
      const file = resolveSafeFilePath(root, name);
      const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
      const cached = this.hashes.get(file);
      let hash: string;
      if (cached?.stamp === stamp) hash = cached.hash;
      else {
        const digest = createHash('sha256');
        const buf = Buffer.allocUnsafe(256 * 1024);
        const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try {
          for (let left = stat.size; left > 0;) {
            const n = fs.readSync(fd, buf, 0, Math.min(left, buf.length), null);
            if (!n) throw Error('Sync file changed');
            digest.update(buf.subarray(0, n));
            left -= n;
          }
        } finally { fs.closeSync(fd); }
        hash = digest.digest('hex');
      }
      next.set(file, { stamp, hash });
      files.push({ name, size: stat.size, modifiedAt: stat.mtimeMs, hash });
    }
    this.hashes = next;
    return files;
  }

  private available() {
    try {
      return this.vault.isEncryptionAvailable() &&
        (process.platform !== 'linux' || this.vault.getSelectedStorageBackend?.() !== 'basic_text');
    } catch { return false; }
  }
  private saveSealed(target: string, value: object) {
    if (!this.available()) throw Error('Secure configuration encryption unavailable');
    const sealed = this.vault.encryptString(JSON.stringify(value)).toString('base64');
    atomic(target, JSON.stringify({ sealed }));
  }
  private unseal<T>(sealed: string): T {
    if (!this.available()) throw Error('Secure configuration encryption unavailable');
    return JSON.parse(this.vault.decryptString(Buffer.from(sealed, 'base64')));
  }
  private stored(migrate = true): StoredWebDavConfig {
    if (!fs.existsSync(this.credentials)) return { url: '', basePath: '', username: '', password: '' };
    const saved = JSON.parse(fs.readFileSync(this.credentials, 'utf8'));
    if (saved.sealed !== undefined) return this.unseal<StoredWebDavConfig>(saved.sealed);

    const { url, basePath = '', username = '', encrypted } = saved;
    let password = '';
    if (encrypted) {
      const value = this.unseal<{ url: string; username: string; password: string }>(encrypted);
      if (value.url !== url || value.username !== username || typeof value.password !== 'string')
        throw Error('WebDAV credentials do not match endpoint');
      password = value.password;
    }
    const config = { url, basePath, username, password };
    if (migrate) this.saveSealed(this.credentials, config);
    return config;
  }
  getWebDavConfig() {
    const encryptionAvailable = this.available();
    if (!encryptionAvailable)
      return { configured: false, url: '', basePath: '', username: '', hasPassword: false, encryptionAvailable };
    const { url, basePath, username, password } = this.stored();
    return { configured: !!url, url, basePath, username, hasPassword: !!password, encryptionAvailable };
  }
  saveWebDavConfig({ url, basePath = '', username = '', password, keepExistingPassword }: WebDavConfig) {
    validateWebDavUrl(url);
    segments(basePath);
    if (typeof username !== 'string' || /[:\r\n]/.test(username)) throw Error('Invalid username');
    if (!this.available()) throw Error('Secure configuration encryption unavailable');
    if (!password && (keepExistingPassword ?? password === undefined)) {
      const old = this.stored(false);
      if (old.url === url && old.basePath === basePath && old.username === username) password = old.password;
    }
    this.saveSealed(this.credentials, { url, basePath, username, password: password || '' });
    return this.getWebDavConfig();
  }
  clearWebDavConfig() { fs.rmSync(this.credentials, { force: true }); return this.getWebDavConfig(); }

  private session() {
    const { url, username, password, basePath } = this.stored();
    const root = validateWebDavUrl(url);
    const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    const dirs: URL[] = [];
    root.pathname = root.pathname.replace(/\/+$/, '') + '/';
    for (const part of segments(basePath)) {
      root.pathname += part + '/';
      dirs.push(new URL(root));
    }
    const request = async (method: string, target: URL, data?: Uint8Array, type?: string, depth?: number) => {
      const { status, body } = await send(target, auth, method, data, type, depth);
      if (status < 200 || status >= 300) {
        if (method === 'MKCOL' && status === 405) return body;
        throw Object.assign(Error('WebDAV HTTP ' + status), { status });
      }
      return body;
    };
    const ensure = async () => {
      for (const dir of dirs) await request('MKCOL', dir);
    };
    const file = (name: string) => new URL(encodeURIComponent(safeName(name)), root);
    return { request, ensure, root, file };
  }
  async testWebDav() {
    const { request, ensure, root } = this.session();
    try { await request('PROPFIND', root); }
    catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
      await ensure();
      await request('PROPFIND', root);
    }
    return true;
  }
  async listWebDav() {
    const { request, root } = this.session();
    return parseList((await request('PROPFIND', root, undefined, undefined, 1)).toString('utf8'), root);
  }
  async uploadWebDav(name: string, data: Bytes, type = 'application/octet-stream') {
    const { request, ensure, file } = this.session();
    const target = file(name);
    const payload = bytes(data);
    await ensure();
    await request('PUT', target, payload, type);
    return true;
  }
  async downloadWebDav(name: string) {
    const { request, file } = this.session();
    const body = await request('GET', file(name));
    return new Uint8Array(body.buffer, body.byteOffset, body.length);
  }
  async deleteWebDav(name: string) {
    const { request, file } = this.session();
    await request('DELETE', file(name));
    return true;
  }
}
