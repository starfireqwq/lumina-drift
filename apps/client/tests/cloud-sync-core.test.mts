import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  isCloudSyncEnvironmentAllowed as environment, isTryCloudflareHost, validateWebDavEndpoint,
  isSafeSyncFileName, sanitizeSyncFileName,
} from '../src/services/cloudSync/environmentGuard.ts';
import {
  sha256Hex, computeSyncStatus, buildProjectFileName, buildConflictFileName,
  parseSyncIndexJson, serializeSyncIndexJson,
} from '../src/services/cloudSync/syncDiff.ts';
import {
  buildBasicAuthHeader, joinWebDavUrl, normalizeWebDavBasePath, parsePropfindXml, PROPFIND_REQUEST_BODY,
} from '../src/services/cloudSync/webdavProtocol.ts';
import {
  SYNCABLE_PREF_KEYS, buildSettingsBundlePayload, parseSettingsBundleBytes,
  isSafePreferenceKey, importSettingsBundleBytes, selectNewBrushes,
} from '../src/services/cloudSync/settingsBundle.ts';
import { SETTINGS_BUNDLE_FILENAME, SYNC_INDEX_FILENAME } from '../src/services/cloudSync/types.ts';

const encode = (text: string) => new TextEncoder().encode(text);

test('native, fixed and loopback origins only', () => {
  assert.deepEqual(environment({ isElectron: true }), { allowed: true, platform: 'electron' });
  assert.deepEqual(environment({ isAndroid: true }), { allowed: true, platform: 'android' });
  assert.deepEqual(environment({ isFixedWebApp: true }), { allowed: true, platform: 'web-fixed' });
  for (const origin of ['http://localhost:3000', 'https://127.0.0.1', 'http://[::1]']) {
    assert.deepEqual(environment({ origin }), { allowed: true, platform: 'web-local' });
  }
  for (const origin of ['http://192.168.1.1', 'https://localhost.example', 'https://example.org']) {
    assert.deepEqual(environment({ origin }), { allowed: false, platform: 'blocked', reason: 'untrusted-origin' });
  }
  assert.equal(environment({ origin: 'file:///a' }).reason, 'unsupported-protocol');
});

test('tunnel exclusion takes priority over all trust signals', () => {
  for (const hostname of ['trycloudflare.com', 'A.b.TryCloudFlare.com.', 'x.trycloudflare.com']) {
    assert.ok(isTryCloudflareHost(hostname));
    assert.deepEqual(environment({ origin: 'https://' + hostname, isElectron: true, isAndroid: true, isFixedWebApp: true }),
      { allowed: false, platform: 'blocked', reason: 'cloudflare-tunnel' });
  }
  assert.equal(isTryCloudflareHost('nottrycloudflare.com'), false);
});

test('WebDAV HTTPS and private HTTP boundaries', () => {
  assert.deepEqual(validateWebDavEndpoint(' https://EXAMPLE.org/dav/ '),
    { ok: true, normalizedUrl: 'https://example.org/dav', isLanHttp: false });
  for (const host of ['localhost', '[::1]', '127.4.1.2', '10.0.0.1', '192.168.1.2', 'nas.local',
    '172.16.0.1', '172.31.255.255', '100.64.0.1', '100.127.255.255']) {
    const result = validateWebDavEndpoint('http://' + host + ':8080/');
    assert.ok(result.ok && result.isLanHttp, host);
  }
  const rejected: Record<string, string[]> = {
    empty: ['  '],
    'invalid-url': ['invalid', 'https://', 'https:host'],
    'embedded-credentials': ['https://user:pass@host', 'https://user@host'],
    'disallowed-protocol': ['file:///x', 'ftp://host', 'data:,abc', 'javascript:void(0)'],
    'public-http-disallowed': ['example.com', '10.example.org', '172.15.1.1', '172.32.0.1',
      '100.63.0.1', '100.128.0.1', '192.169.1.1', '10.0.0.1.example.org'].map(host => 'http://' + host),
    'ssrf-blocked': ['169.254.169.254', '169.254.170.2', '169.254.1.1', 'metadata.google.internal.',
      'metadata.goog', '0.0.0.0', '[::]', '[fe80::1]', '[febf::1]', '[::ffff:169.254.169.254]',
      '0xa9fea9fe'].flatMap(host => ['http://' + host, 'https://' + host]),
  };
  for (const [code, urls] of Object.entries(rejected)) {
    for (const url of urls) {
      const result = validateWebDavEndpoint(url);
      assert.equal(result.ok ? 'accepted' : result.errorCode, code, url);
    }
  }
});

test('safe filenames, reserved names, truncation and exact JSON exceptions', () => {
  for (const bad of ['', '../a.lumina', 'a/b.lumina', 'a\\b.lumina', 'a:b.lumina', 'a\0.lumina',
    'a\n.lumina', 'x'.repeat(174) + '.lumina', 'x.exe', 'x.json', 'NUL.lumina', 'a%2fb.lumina',
    'x.conflict-20261228-143022-dev1.json', 'a..b.lumina']) {
    assert.equal(isSafeSyncFileName(bad), false, bad);
    assert.equal(sanitizeSyncFileName(bad), '');
  }
  const date = new Date(2026, 11, 28, 14, 30, 22).getTime();
  assert.equal(buildConflictFileName('MyArt.lumina', 'dev1', date), 'MyArt.conflict-20261228-143022-dev1.lumina');
  assert.equal(buildProjectFileName('  ', 'abc'), 'abc.lumina');
  for (const name of ['畫.lumina', 'x.luminaproj', SYNC_INDEX_FILENAME, SETTINGS_BUNDLE_FILENAME,
    ...['', 'CON', 'a<>:/\\?*..', '🖌'.repeat(180)].map(title => buildProjectFileName(title))]) {
    assert.ok(isSafeSyncFileName(name), name);
    const copy = buildConflictFileName(name, '../x:\0');
    assert.ok(isSafeSyncFileName(copy), copy);
    assert.ok(copy.endsWith(name.slice(name.lastIndexOf('.'))));
  }
  assert.throws(() => buildConflictFileName('../x.lumina', 'device'));
});

test('SHA-256 standard vectors, padding boundaries and subarrays with and without Web Crypto', async () => {
  async function vectors() {
    assert.equal(await sha256Hex(encode('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(await sha256Hex(encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    for (const length of [55, 56, 63, 64, 65, 127, 1024]) {
      const bytes = Uint8Array.from({ length: length + 6 }, (_, i) => i).subarray(3, length + 3);
      assert.equal(await sha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'));
    }
  }
  await vectors();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    await vectors();
  } finally {
    if (original) Object.defineProperty(globalThis, 'crypto', original);
    else Reflect.deleteProperty(globalThis, 'crypto');
  }
});

test('three-way comparison never chooses a winner from clock order alone', () => {
  const a = { hash: 'a', modifiedAt: 10 }, b = { hash: 'b', modifiedAt: 30 }, c = { hash: 'c', modifiedAt: 20 };
  const baseline = { hash: 'a', remoteModifiedAt: 10 };
  assert.equal(computeSyncStatus({ local: a }), 'local-only');
  assert.equal(computeSyncStatus({ remote: a }), 'remote-only');
  assert.equal(computeSyncStatus({ local: b, remote: b, baseline }), 'synced');
  assert.equal(computeSyncStatus({ local: a, remote: a }), 'synced');
  assert.equal(computeSyncStatus({ local: b, remote: a, baseline }), 'local-newer');
  assert.equal(computeSyncStatus({ local: a, remote: b, baseline }), 'remote-newer');
  assert.equal(computeSyncStatus({ local: b, remote: c, baseline }), 'conflict');
  assert.equal(computeSyncStatus({ local: a, remote: b }), 'conflict');
  const same = { modifiedAt: 10 }, changed = { modifiedAt: 20 };
  assert.equal(computeSyncStatus({ local: same, remote: same }), 'conflict');
  assert.equal(computeSyncStatus({ local: b, remote: changed, baseline }), 'conflict');
  assert.equal(computeSyncStatus({ local: b, remote: same, baseline }), 'local-newer');
  assert.equal(computeSyncStatus({ local: a, remote: changed, baseline }), 'remote-newer');
  assert.equal(computeSyncStatus({ local: same, remote: b, baseline }), 'conflict');
  assert.equal(computeSyncStatus({ local: b, remote: same, baseline: { hash: 'a' } }), 'conflict');
});

test('index round trip and damaged data isolation', () => {
  const item = { hash: 'abc', modifiedAt: 42, title: '星空', size: 30 };
  const index = { version: 1 as const, updatedAt: 42, items: { '星.lumina': item } };
  assert.deepEqual(parseSyncIndexJson(new TextDecoder().decode(serializeSyncIndexJson(index))), index);
  for (const raw of ['{', 'null', '[]', '{"version":2}', '{"version":1,"updatedAt":42,"items":[]}']) {
    assert.deepEqual(parseSyncIndexJson(raw), { version: 1, updatedAt: 0, items: {} });
  }
  const items = { ...index.items, '../x.lumina': item, 'bad.lumina': null };
  assert.deepEqual(parseSyncIndexJson(JSON.stringify({ ...index, items })), index);
});

test('DAV segment encoding and UTF-8 Basic authorization', () => {
  assert.equal(normalizeWebDavBasePath(), '/LuminaDrift');
  assert.equal(normalizeWebDavBasePath('//A///B/'), '/A/B');
  assert.equal(joinWebDavUrl('https://host/dav/', '/A B/畫/', 'a#?.lumina'),
    'https://host/dav/A%20B/%E7%95%AB/a%23%3F.lumina');
  for (const bad of ['../a', 'a\\b', '%2e%2e', 'a%2Fb']) {
    assert.throws(() => normalizeWebDavBasePath(bad));
    assert.throws(() => joinWebDavUrl('https://host', '/', bad));
  }
  for (const password of ['密碼', 'a', 'ab', 'abc']) {
    assert.equal(buildBasicAuthHeader('使用者', password), 'Basic ' + Buffer.from('使用者:' + password).toString('base64'));
  }
  for (const tag of ['getcontentlength', 'getlastmodified', 'getetag', 'resourcetype']) {
    assert.ok(PROPFIND_REQUEST_BODY.includes(tag));
  }
});

test('mixed DAV prefixes, self, collections, entities and failed propstats', () => {
  const xml = '<D:multistatus xmlns:D="DAV:" xmlns:d="DAV:" xmlns:lp1="DAV:" xmlns="DAV:">'
    + '<D:response><D:href>https://host/dav/A%20B/</D:href><D:resourcetype><D:collection/></D:resourcetype></D:response>'
    + '<d:response><d:href>/dav/A%20B/%E6%98%9F&amp;%E6%9C%88.lumina</d:href>'
    + '<d:propstat><d:prop><d:getetag>bad</d:getetag></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>'
    + '<d:propstat><d:prop><lp1:getcontentlength>123</lp1:getcontentlength><d:resourcetype/>'
    + '<d:getlastmodified>Wed, 21 Oct 2015 07:28:00 GMT</d:getlastmodified><lp1:getetag>&quot;A&amp;B&quot;</lp1:getetag>'
    + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
    + '<response><href>/dav/A%20B/sub/</href><resourcetype><collection></collection></resourcetype></response>'
    + '<D:response><D:href>/dav/A%20B/sub2/</D:href><D:collection /></D:response>'
    + '<response><href>/dav/A%20B/a.lumina</href><getetag>&lt;&apos;&gt;</getetag></response></D:multistatus>';
  const rows = parsePropfindXml(xml, '/dav/A B');
  assert.deepEqual(rows.map(row => row.name), ['星&月.lumina', 'sub', 'sub2', 'a.lumina']);
  assert.deepEqual(rows.map(row => row.isCollection), [false, true, true, false]);
  assert.equal(rows[0].size, 123);
  assert.equal(rows[0].modifiedAt, Date.UTC(2015, 9, 21, 7, 28));
  assert.equal(rows[0].etag, '"A&B"');
  assert.equal(rows[3].etag, "<'>");
  assert.equal(parsePropfindXml(xml, 'https://host/dav/A%20B/').length, 4);
  assert.deepEqual(parsePropfindXml('<response><href>/dav</href></response>', '/dav/'), []);
});

test('brush merge protects defaults, local edits and repeated imports', () => {
  const brush = { id: 'custom', name: '畫筆', properties: { size: 10, color: '#333' } };
  const incoming = [brush, { ...brush, name: 'duplicate' }, { ...brush, id: 'builtin' },
    { ...brush, id: 'local' }, { ...brush, id: 'bad', properties: {} }, null];
  const bytes = encode(JSON.stringify({ version: 1, deviceId: 'dev', exportedAt: 1, prefs: {}, brushes: incoming }));
  const { brushes } = parseSettingsBundleBytes(bytes);
  assert.deepEqual(brushes.map(item => item.id), ['custom', 'builtin', 'local']);
  const local = [{ ...brushes[2], name: 'local edit' }];
  const defaults = new Set(['builtin']);
  const added = selectNewBrushes(brushes, local, defaults);
  assert.deepEqual(added, [brush]);
  assert.deepEqual(selectNewBrushes(brushes, [...local, ...added], defaults), []);
  assert.equal(local[0].name, 'local edit');
});

test('settings allowlist is enforced on both export and untrusted import', async () => {
  const fake = Object.fromEntries(['auth_token', 'webdav_password', 'session_secret', 'atelier_theme_TOKEN',
    'atelier_cookie', 'atelier_credential', 'atelier_cloudSync', 'unrelated'].map(key => [key, 'leak']));
  for (const key of Object.keys(fake)) assert.equal(isSafePreferenceKey(key), false);
  assert.ok(SYNCABLE_PREF_KEYS.every(isSafePreferenceKey));
  const prefs = { atelier_theme: 'dark', atelier_ui_scale: '1.1', atelier_color_history_v1: '["#000"]' };
  const storage = { ...prefs, ...fake, atelier_custom_theme: '{"nested":{"password":"leak"}}' };
  const payload = buildSettingsBundlePayload({ deviceId: 'dev1', brushes: [], storage });
  assert.deepEqual(payload.prefs, prefs);
  assert.ok(!JSON.stringify(payload).includes('leak'));
  const bytes = encode(JSON.stringify({ ...payload, prefs: storage, secret: 'leak' }));
  assert.deepEqual(parseSettingsBundleBytes(bytes), payload);
  assert.throws(() => parseSettingsBundleBytes(encode('{}')));
  const writes: Record<string, string> = {};
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      setItem(key: string, value: string) { writes[key] = value; },
    } });
    assert.deepEqual(await importSettingsBundleBytes(bytes), { importedBrushes: 0, appliedPrefs: 3 });
    assert.deepEqual(writes, prefs);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
