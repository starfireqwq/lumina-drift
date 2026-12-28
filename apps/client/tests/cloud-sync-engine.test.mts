import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CloudSyncEngine, CloudSyncError, FolderCloudSyncProvider, GoogleDrivePlaceholderProvider, WebDavCloudSyncProvider,
  buildSettingsBundlePayload, isCloudSyncEnvironmentAllowed, parseSettingsBundleBytes, parseSyncIndexJson,
  serializeSyncIndexJson, sha256Hex, SETTINGS_BUNDLE_FILENAME, SYNC_INDEX_FILENAME,
} from '../src/services/cloudSync/index.ts';
import type {
  CloudSyncCanvas, CloudSyncEngineDependencies, CloudSyncFileEntry, CloudSyncProjectAccess, CloudSyncProvider,
  CloudSyncUploadOptions, NativeCloudSyncBridge,
} from '../src/services/cloudSync/index.ts';

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (data: Uint8Array) => new TextDecoder().decode(data);
const projectId = 'local_project';
const allowed = () => isCloudSyncEnvironmentAllowed({ origin: 'http://localhost' });

class MemoryProvider implements CloudSyncProvider {
  readonly kind = 'folder';
  readonly files = new Map<string, { data: Uint8Array; entry: CloudSyncFileEntry }>();
  calls = 0;
  time = 10;
  exposeValidators = true;
  beforeUpload?: (name: string) => Promise<void>;

  async listRemoteFiles() {
    this.calls++;
    return [...this.files.values()].map(({ entry }) => this.exposeValidators ? { ...entry }
      : { ...entry, modifiedAt: 1, etag: undefined });
  }

  async change(name: string, data: Uint8Array) {
    const modifiedAt = ++this.time;
    const entry: CloudSyncFileEntry = { name, size: data.length, modifiedAt, etag: `"${modifiedAt}"`, id: name,
      relativePath: name, kind: name === SYNC_INDEX_FILENAME ? 'index' : name.endsWith('.json') ? 'bundle' : 'project' };
    this.files.set(name, { data: data.slice(), entry });
    return { entry: { ...entry } };
  }

  async uploadFile(name: string, data: Uint8Array, options?: CloudSyncUploadOptions) {
    this.calls++;
    await this.beforeUpload?.(name);
    const current = this.files.get(name);
    if ((options?.createOnly && current) || (options?.expectedEtag && options.expectedEtag !== current?.entry.etag)
      || (options?.expectedHash && (!current || options.expectedHash !== await sha256Hex(current.data)))) {
      throw new CloudSyncError('remote-changed', 'precondition failed');
    }
    return this.change(name, data);
  }

  async downloadFile(name: string) {
    this.calls++;
    const file = this.files.get(name);
    if (!file) throw new Error('missing remote file');
    return { data: file.data.slice(), entry: this.exposeValidators ? { ...file.entry } : undefined };
  }

  async deleteFile(name: string) {
    this.calls++;
    this.files.delete(name);
  }

  async testConnection() {
    this.calls++;
    return { ok: true };
  }

  async index() {
    return parseSyncIndexJson(decode((await this.downloadFile(SYNC_INDEX_FILENAME)).data));
  }
}

function setup(environment = allowed, useExistingCanvas = true) {
  const remote = new MemoryProvider();
  const local = new Map<string, CloudSyncCanvas & { content: string }>();
  const stored = new Map<string, string>();
  const counters = { reads: 0, writes: 0, packed: 0 };
  if (useExistingCanvas) local.set(projectId, { id: projectId, title: 'Sketch', updatedAt: 1, content: 'first' });
  let time = 100;
  const projects: CloudSyncProjectAccess = {
    async listCanvases() { return [...local.values()].map(canvas => ({ ...canvas })); },
    async getCanvas(id) { return local.get(id); },
    async flushPendingWrites() {},
    async packProject(id) {
      counters.packed++;
      return encode(local.get(id)!.content);
    },
    async restoreProject(data, options) {
      const id = `local_restored_${++time}`;
      const canvas = { id, title: options.conflictCopy ? 'Sketch（同步衝突副本）' : 'Sketch', updatedAt: time,
        content: decode(data) };
      local.set(id, canvas);
      return canvas;
    },
    async removeCanvas(id) { local.delete(id); },
  };
  let theme = 'dark';
  const dependencies: CloudSyncEngineDependencies = {
    projects, providers: { folder: remote }, environment, now: () => ++time,
    storage: { getItem(key) { counters.reads++; return stored.get(key) ?? null; },
      setItem(key, value) { counters.writes++; stored.set(key, value); } },
    settings: {
      async exportBundle(deviceId) {
        return encode(JSON.stringify(buildSettingsBundlePayload({ brushes: [], storage: { atelier_theme: theme }, deviceId })));
      },
      async importBundle(data) {
        theme = parseSettingsBundleBytes(data).prefs.atelier_theme;
        return { importedBrushes: 0, appliedPrefs: 1 };
      },
    },
  };
  return {
    engine: new CloudSyncEngine(dependencies), dependencies, remote, local, stored, counters,
    edit(content: string) {
      local.set(projectId, { ...local.get(projectId)!, content, updatedAt: ++time });
    },
    getTheme: () => theme,
    setTheme(value: string) { theme = value; },
  };
}

test('scans a local-only canvas, pushes it, persists only an opaque file identity, and reuses the baseline', async () => {
  const { engine, remote, stored, counters, dependencies } = setup();
  await engine.setActiveProvider('folder');
  assert.equal((await engine.scan())[0].status, 'local-only');
  assert.equal(counters.packed, 0);
  const push = await engine.pushCanvas(projectId);
  assert.equal((await remote.index()).items[push.fileName].hash, push.hash);
  assert.equal((await engine.scan())[0].status, 'synced');
  assert.equal(counters.packed, 1);
  assert.doesNotMatch([...stored.values()].join(' '), /Sketch\.lumina|relativePath/);
  assert.equal((await new CloudSyncEngine(dependencies).scan())[0].status, 'synced');
});

test('pull distinguishes a changed remote project from a local edit and links the replacement canvas', async () => {
  const { engine, remote, local } = setup();
  await engine.setActiveProvider('folder');
  const push = await engine.pushCanvas(projectId);
  const bytes = encode('updated remotely');
  const index = await remote.index();
  const { entry } = await remote.change(push.fileName, bytes);
  index.items[push.fileName] = { ...index.items[push.fileName], hash: await sha256Hex(bytes),
    modifiedAt: entry.modifiedAt, etag: entry.etag, size: entry.size };
  await remote.change(SYNC_INDEX_FILENAME, serializeSyncIndexJson(index));
  assert.equal((await engine.scan())[0].status, 'remote-newer');
  const pulled = await engine.pullRemoteFile(push.fileName);
  assert.equal(pulled.createdConflictCopy, false);
  assert.equal(pulled.replacedCanvasId, projectId);
  assert.equal(local.get(pulled.canvasId)?.content, 'updated remotely');
  assert.equal((await engine.scan())[0].status, 'synced');
  assert.equal((await engine.pullRemoteFile(push.fileName)).canvasId, pulled.canvasId);
});

test('both versions survive push and pull when the index and listing timestamps are stale', async () => {
  const { engine, remote, local, edit } = setup();
  await engine.setActiveProvider('folder');
  remote.exposeValidators = false;
  const original = await engine.pushCanvas(projectId);
  const peer = encode('peers');
  await remote.change(original.fileName, peer);
  edit('local');
  assert.equal((await engine.scan())[0].status, 'conflict');
  const pushed = await engine.pushCanvas(projectId);
  assert.match(pushed.conflictCopyFileName ?? '', /\.conflict-.*\.lumina$/);
  assert.deepEqual((await remote.downloadFile(original.fileName)).data, peer);
  assert.equal(decode((await remote.downloadFile(pushed.fileName)).data), 'local');
  assert.ok((await remote.index()).items[pushed.fileName]);
  const pull = await engine.pullRemoteFile(original.fileName);
  assert.equal(pull.createdConflictCopy, true);
  assert.match(local.get(pull.canvasId)!.title, /衝突/);
  assert.equal(local.get(pull.canvasId)?.content, 'peers');
  assert.equal(local.get(projectId)?.content, 'local');
});

test('checks upload preconditions against edits made after the remote inspection', async () => {
  const { engine, remote, edit } = setup();
  await engine.setActiveProvider('folder');
  const push = await engine.pushCanvas(projectId);
  edit('local changes');
  remote.beforeUpload = async name => {
    if (name === push.fileName) await remote.change(name, encode('write during push'));
  };
  await assert.rejects(engine.pushCanvas(projectId), { code: 'remote-changed' });
  assert.equal(decode((await remote.downloadFile(push.fileName)).data), 'write during push');
});

test('retries a changing index by merging against its latest version', async () => {
  const { engine, remote, edit } = setup();
  await engine.setActiveProvider('folder');
  const push = await engine.pushCanvas(projectId);
  edit('new content');
  remote.beforeUpload = async name => {
    if (name !== SYNC_INDEX_FILENAME) return;
    remote.beforeUpload = undefined;
    const index = await remote.index();
    index.items['Other.lumina'] = { hash: await sha256Hex(encode('peer')), modifiedAt: 70 };
    await remote.change(SYNC_INDEX_FILENAME, serializeSyncIndexJson(index));
  };
  const updated = await engine.pushCanvas(projectId);
  const index = await remote.index();
  assert.equal(index.items[push.fileName].hash, updated.hash);
  assert.ok(index.items['Other.lumina']);
});

test('Cloudflare tunnel isolation rejects actions before touching providers or storage', async () => {
  const { engine, remote, counters } = setup(() => isCloudSyncEnvironmentAllowed({ origin: 'https://guest.trycloudflare.com' }));
  assert.equal(engine.getSnapshot().environment.allowed, false);
  assert.equal((await engine.testConnection()).errorCode, 'environment-blocked');
  for (const action of [
    () => engine.setActiveProvider('folder'), () => engine.pickSyncFolder(),
    () => engine.refreshNativeState(), () => engine.scan(), () => engine.pushCanvas(projectId),
    () => engine.pullRemoteFile('Sketch.lumina'), () => engine.exportCanvas(projectId),
    () => engine.saveWebDavSettings({ url: 'https://dav.example/dav', password: 'password' }),
  ]) await assert.rejects(action, { code: 'environment-blocked' });
  assert.equal(remote.calls, 0);
  assert.deepEqual(counters, { reads: 0, writes: 0, packed: 0 });
});

test('round-trips settings with explicit conflict resolution, keeping all browser DAV fields in memory', async () => {
  const { engine, stored, remote, setTheme, getTheme, dependencies } = setup();
  await engine.saveWebDavSettings({ url: 'https://dav.example/private', basePath: '/private-dav-folder',
    username: 'private-user', password: 'private-password' });
  await engine.setActiveProvider('folder');
  await engine.setIncludeSettingsBundle(true);
  const bundle = await engine.pushSettingsBundle();
  assert.equal(bundle.fileName, SETTINGS_BUNDLE_FILENAME);
  assert.equal(parseSettingsBundleBytes((await remote.downloadFile(bundle.fileName)).data).prefs.atelier_theme, 'dark');
  assert.equal((await engine.scan()).find(item => item.kind === 'bundle')?.status, 'synced');
  setTheme('light');
  await assert.rejects(engine.pullSettingsBundle(), { code: 'settings-conflict' });
  assert.equal(getTheme(), 'light');
  await engine.pullSettingsBundle({ resolveConflict: 'overwrite-local' });
  assert.equal(getTheme(), 'dark');
  assert.doesNotMatch([...stored.values()].join(' '), /dav\.example|private|password|basePath|username/i);
  const reopened = new CloudSyncEngine(dependencies);
  assert.equal((await reopened.refreshNativeState()).webdavConfigured, false);
});

test('tracks local edits for the close prompt and supports manual export and import', async () => {
  const { engine, edit, local } = setup();
  let notifications = 0;
  const unsubscribe = engine.subscribe(() => { notifications++; });
  await engine.setActiveProvider('folder');
  assert.equal(await engine.shouldPromptSyncOnClose(projectId), false);
  await engine.setAskOnCloseCanvas(true);
  assert.equal(await engine.shouldPromptSyncOnClose(projectId), true);
  await engine.pushCanvas(projectId);
  assert.equal(await engine.shouldPromptSyncOnClose(projectId), false);
  edit('new edits');
  assert.equal(await engine.shouldPromptSyncOnClose(projectId), true);
  const exported = await engine.exportCanvas(projectId);
  const imported = await engine.importCanvas(exported.data, exported.fileName);
  assert.notEqual(imported.canvasId, projectId);
  assert.equal(local.get(imported.canvasId)?.content, 'new edits');
  assert.equal(engine.getSnapshot().operation, null);
  assert.ok(notifications > 0);
  unsubscribe();
});

test('remote-only pulls create and retain a local mapping', async () => {
  const { engine, remote } = setup(allowed, false);
  await remote.change('Sketch.lumina', encode('remote-only content'));
  await engine.setActiveProvider('folder');
  assert.equal((await engine.scan())[0].status, 'remote-only');
  const result = await engine.pullRemoteFile('Sketch.lumina');
  assert.equal(result.createdConflictCopy, false);
  assert.equal((await engine.scan())[0].status, 'synced');
});

test('native configuration writes require a bridge with full configuration encryption', async () => {
  let unsafeWrites = 0;
  const bridge = {
    folder: { pick: async () => { unsafeWrites++; } },
    webdav: { saveConfig: async () => { unsafeWrites++; } },
  } as unknown as NativeCloudSyncBridge;
  const context = () => ({ mode: 'electron' as const, bridge });
  const folder = new FolderCloudSyncProvider(allowed, context);
  const webdav = new WebDavCloudSyncProvider(allowed, context);
  await assert.rejects(folder.pickFolder(), { code: 'secure-native-config-unavailable' });
  await assert.rejects(webdav.saveConfig({ url: 'https://dav.example' }), { code: 'secure-native-config-unavailable' });
  assert.equal(unsafeWrites, 0);
});

test('folder uses the manual fallback when no directory picker is available', async () => {
  const provider = new FolderCloudSyncProvider(allowed, () => undefined);
  assert.equal((await provider.testConnection()).errorCode, 'UNSUPPORTED_WEB_FOLDER');
  await assert.rejects(provider.listRemoteFiles(), { code: 'UNSUPPORTED_WEB_FOLDER' });
});

test('browser DAV requests use conditional writes and map fetch failures to a CORS result', async () => {
  const applied: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    if (init?.method === 'PROPFIND') return new Response('<multistatus/>', { status: 207 });
    if (init?.method === 'GET') return new Response('original', { headers: { ETag: '"old"' } });
    if (init?.method === 'PUT') {
      const headers = new Headers(init.headers);
      applied.push(headers.get('If-Match') ?? headers.get('If-None-Match') ?? '');
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      return new Response(null, { status: 204, headers: { ETag: '"new"' } });
    }
    throw new TypeError('network failure');
  };
  const provider = new WebDavCloudSyncProvider(allowed, () => undefined, fetcher);
  await provider.saveConfig({ url: 'https://dav.example' });
  await provider.uploadFile('New.lumina', encode('new'), { createOnly: true });
  await provider.uploadFile('Old.lumina', encode('changed'), { expectedHash: await sha256Hex(encode('original')) });
  assert.deepEqual(applied, ['*', '"old"']);
  assert.equal((await provider.testConnection()).errorCode, 'cors-blocked');
});

test('Google Drive provider exposes explicit unavailable results for all operations', async () => {
  const provider: CloudSyncProvider = new GoogleDrivePlaceholderProvider();
  assert.equal(provider.kind, 'google-drive');
  assert.equal((await provider.testConnection()).errorCode, 'google-drive-not-enabled');
  for (const action of [
    () => provider.listRemoteFiles(), () => provider.uploadFile('Sketch.lumina', encode('x')),
    () => provider.downloadFile('Sketch.lumina'), () => provider.deleteFile('Sketch.lumina'),
  ]) await assert.rejects(action, { code: 'google-drive-not-enabled' });
});
