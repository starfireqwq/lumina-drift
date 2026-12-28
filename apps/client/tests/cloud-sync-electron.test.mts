import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { CloudSyncElectronService, isSafeSyncFileName, validateWebDavUrl } from '../electron/cloudSync.ts';

const vault = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (data: Buffer) => data.reverse().toString(),
};
function assertNoPlaintext(file: string, values: string[]) {
  const saved = fs.readFileSync(file, 'utf8');
  for (const value of values) {
    assert.ok(!saved.includes(value));
    assert.ok(!saved.includes(JSON.stringify(value).slice(1, -1)));
  }
}
function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'lumina-cl1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'sync');
  fs.mkdirSync(dir);
  const service = new CloudSyncElectronService(root, vault);
  service.setFolderPath(dir);
  return { root, dir, service };
}
const data = Uint8Array.of(0, 255, 10, 13, 128);
const name = '圖+稿.lumina';

test('filename whitelist accepts only supported JSON conflict copies', () => {
  const bundlePrefix = 'lumina-settings-bundle.conflict-20261228-143022-';
  const maxDevice = 'a'.repeat(180 - bundlePrefix.length - '.json'.length);
  for (const valid of ['lumina-settings-bundle.json', '.lumina-sync-index.json',
    `${bundlePrefix}Dev_1-West.json`, '.lumina-sync-index.conflict-20261228-143022-Dev_1-West.json',
    `${bundlePrefix}${maxDevice}.json`]) {
    assert.equal(isSafeSyncFileName(valid), true, valid);
  }
  for (const invalid of ['other.conflict-20261228-143022-dev.json',
    'lumina-settings-bundle.conflict-2026128-143022-dev.json',
    '.lumina-sync-index.conflict-20261228-14302-dev.json', '.lumina-sync-index.conflict-20261228-143022-.json',
    `${bundlePrefix}dev.JSON`, `${bundlePrefix}dev.json.bak`, `${bundlePrefix}dev.json\u2028`,
    `${bundlePrefix}../dev.json`, `${bundlePrefix}dev\\escape.json`, `${bundlePrefix}dev%2fescape.json`,
    `${bundlePrefix}裝置.json`, `${bundlePrefix}${maxDevice}a.json`]) {
    assert.equal(isSafeSyncFileName(invalid), false, invalid);
  }
});

test('folder round trip, atomic overwrite, filtering and bounds', t => {
  const { root, dir, service } = fixture(t);
  const folderPath = fs.realpathSync(dir);
  assertNoPlaintext(path.join(root, 'cloud-sync-config.json'), [folderPath]);
  assert.deepEqual(new CloudSyncElectronService(root, vault).getFolderStatus(), { configured: true, folderPath });
  assert.equal(service.testFolder(), true);
  service.writeFolderFile(name, Buffer.from('first'));
  service.writeFolderFile(name, data);
  assert.deepEqual(fs.readdirSync(dir), [name]);
  fs.mkdirSync(path.join(dir, 'sub.lumina'));
  fs.writeFileSync(path.join(dir, 'x.tmp'), '');
  assert.deepEqual(service.readFolderFile(name), data);
  assert.deepEqual(service.listFolderFiles(), [{ name, size: data.length,
    modifiedAt: fs.statSync(path.join(dir, name)).mtimeMs, hash: createHash('sha256').update(data).digest('hex') }]);
  for (const bad of ['../escape.lumina', 'sub/a.lumina', 'sub\\a.lumina', 'x.exe', 'a:b.lumina',
    'a\0.lumina', 'x\n.lumina', 'sub.lumina', 'con.lumina']) {
    assert.throws(() => service.writeFolderFile(bad, data));
    assert.throws(() => service.readFolderFile(bad));
    assert.throws(() => service.deleteFolderFile(bad));
  }
  assert.equal(fs.existsSync(path.join(root, 'escape.lumina')), false);
  service.deleteFolderFile(name);
  assert.deepEqual(service.listFolderFiles(), []);
  assert.equal(service.clearFolder().configured, false);
  assert.throws(() => service.testFolder());
});

test('folder rejects escaping symlinks on all operations', t => {
  const { root, dir, service } = fixture(t);
  const outside = path.join(root, 'outside.lumina');
  fs.writeFileSync(outside, 'unchanged');
  try { fs.symlinkSync(outside, path.join(dir, name), 'file'); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    // A directory junction exercises the Windows reparse point guard without developer privileges.
    fs.symlinkSync(root, path.join(dir, name), 'junction');
    t.diagnostic('Windows denied file symlinks. Tested directory junction instead.');
  }
  assert.throws(() => service.readFolderFile(name));
  assert.throws(() => service.writeFolderFile(name, data));
  assert.throws(() => service.deleteFolderFile(name));
  assert.deepEqual(service.listFolderFiles(), []);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'unchanged');
});

test('reject unsafe endpoints and refuse plaintext fallback', t => {
  const { root, dir } = fixture(t);
  for (const url of ['http://169.254.169.254/latest/meta-data', 'https://169.254.2.3', 'https://metadata.google.internal.',
    'http://example.com/dav', 'file:///etc/passwd', 'https://user:pass@example.com', 'https://0.0.0.0',
    'https://[::]', 'https://[::ffff:169.254.169.254]', 'https://0xa9fea9fe', 'http://172.32.0.1'])
    assert.throws(() => validateWebDavUrl(url), url);
  for (const h of ['localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.16.0.1', '192.168.1.1', '100.127.1.2', 'box.local'])
    validateWebDavUrl('http://' + h);
  const unavailableRoot = path.join(root, 'unavailable');
  const service = new CloudSyncElectronService(unavailableRoot, { ...vault, isEncryptionAvailable: () => false });
  assert.throws(() => service.setFolderPath(dir), /encryption/);
  assert.throws(() => service.saveWebDavConfig({ url: 'https://example.com' }), /encryption/);
  assert.throws(() => service.saveWebDavConfig({ url: 'https://example.com', password: 'secret' }), /encryption/);
  assert.deepEqual(fs.readdirSync(unavailableRoot), []);
});

test('migrates legacy folder and WebDAV settings and clears the stored configuration', t => {
  const { root, dir } = fixture(t);
  const folderFile = path.join(root, 'cloud-sync-config.json');
  const davFile = path.join(root, 'cloud-sync-credentials.json');
  const folderPath = fs.realpathSync(dir);
  const url = 'https://example.com/legacy-dav';
  const basePath = '/legacy-folder', username = 'legacy-user', password = 'legacy-password';
  const encrypted = vault.encryptString(JSON.stringify({ url, username, password })).toString('base64');
  fs.writeFileSync(folderFile, JSON.stringify({ folderPath }));
  fs.writeFileSync(davFile, JSON.stringify({ url, basePath, username, encrypted }));

  const service = new CloudSyncElectronService(root, vault);
  assert.deepEqual(service.getFolderStatus(), { configured: true, folderPath });
  assert.deepEqual(service.getWebDavConfig(), { configured: true, url, basePath, username,
    hasPassword: true, encryptionAvailable: true });
  assertNoPlaintext(folderFile, [folderPath]);
  assertNoPlaintext(davFile, [url, basePath, username, password, encrypted]);

  const restarted = new CloudSyncElectronService(root, vault);
  assert.equal(restarted.getWebDavConfig().hasPassword, true);
  assert.equal(restarted.clearWebDavConfig().configured, false);
  assert.equal(restarted.clearFolder().configured, false);
  assert.equal(fs.existsSync(folderFile), false);
  assert.equal(fs.existsSync(davFile), false);
});

test('WebDAV basic auth, encrypted restart, MKCOL, CRUD and redirect refusal', async t => {
  const { root, service } = fixture(t);
  const password = 'unique-password';
  const username = 'unique-dav-user';
  const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  const dirs = new Set(['/dav/']);
  const file = '/dav/a/b/' + encodeURIComponent(name);
  let content: Buffer | undefined;
  let redirected = false;
  const server = createServer(async (req, res) => {
    const url = req.url!;
    if (url === '/trap') redirected = true;
    if (req.headers.authorization !== auth) return res.writeHead(401).end();
    if (url.endsWith('redirect.lumina')) return res.writeHead(302, { Location: 'http://169.254.169.254/' }).end();
    if (url.endsWith('trap.lumina')) return res.writeHead(307, { Location: '/trap' }).end();
    switch (req.method) {
      case 'OPTIONS': return res.writeHead(200).end();
      case 'MKCOL':
        if (dirs.has(url)) return res.writeHead(405).end();
        if (!dirs.has(url.replace(/[^/]+\/$/, ''))) return res.writeHead(409).end();
        dirs.add(url);
        return res.writeHead(201).end();
      case 'PROPFIND':
        if (!dirs.has(url)) return res.writeHead(404).end();
        res.writeHead(207);
        if (content && req.headers.depth === '1') res.write('<D:multistatus xmlns:D="DAV:"><D:response><D:href>' + file +
          '</D:href><D:getcontentlength>5</D:getcontentlength><D:getetag>&quot;tag&quot;</D:getetag></D:response></D:multistatus>');
        return res.end();
      case 'PUT': {
        if (url !== file || !dirs.has('/dav/a/b/')) return res.writeHead(409).end();
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        content = Buffer.concat(chunks);
        return res.writeHead(201).end();
      }
      case 'GET': if (content && url === file) return res.end(content); break;
      case 'DELETE': if (url === file) { content = undefined; return res.writeHead(204).end(); }
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/dav';
  const config = { url, basePath: '/a/b', username };
  service.saveWebDavConfig({ ...config, password });
  assert.deepEqual(service.getWebDavConfig(), { configured: true, ...config,
    hasPassword: true, encryptionAvailable: true });
  assertNoPlaintext(path.join(root, 'cloud-sync-credentials.json'), [url, config.basePath, username, password]);
  assert.equal(service.saveWebDavConfig({ ...config, password: '', keepExistingPassword: true }).hasPassword, true);
  await service.testWebDav();
  await service.uploadWebDav(name, Buffer.from(data).toString('base64'));
  const restarted = new CloudSyncElectronService(root, vault);
  await restarted.testWebDav();
  const [entry] = await restarted.listWebDav();
  assert.equal(entry.name, name);
  assert.equal(entry.size, data.length);
  assert.equal(entry.etag, '"tag"');
  assert.deepEqual(await restarted.downloadWebDav(name), data);
  await assert.rejects(restarted.downloadWebDav('redirect.lumina'), /302/);
  await assert.rejects(restarted.downloadWebDav('trap.lumina'), /307/);
  assert.equal(redirected, false);
  await restarted.deleteWebDav(name);
  assert.deepEqual(await restarted.listWebDav(), []);
  for (const destination of [{ url: url + '/other' }, { basePath: '/other' }, { username: 'other-user' }]) {
    restarted.saveWebDavConfig({ ...config, password });
    assert.equal(restarted.saveWebDavConfig({
      ...config, ...destination, password: '', keepExistingPassword: true,
    }).hasPassword, false);
  }
  assert.equal(restarted.clearWebDavConfig().configured, false);
});
