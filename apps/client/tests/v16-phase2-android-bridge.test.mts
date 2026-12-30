import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * v1.6.0 Phase 2.1 — Android native bridge.
 * 1. Runs the JDK-only Java self test (NetworkPolicy, NativeEvents, PalmRejectionFilter, LocalBridgeServer).
 * 2. Loads apps/client/android/android-bridge.js in an isolated scope and streams a real Blob with
 *    fetch() into the Java LocalBridgeServer: zero window.prompt() calls, byte-identical output.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const androidDir = path.resolve(here, '../android');
const sourceDir = path.join(androidDir, 'src/com/luminadrift/paint');
const testSource = path.join(androidDir, 'test/com/luminadrift/paint/NativeBridgeSelfTest.java');
const ORIGIN = 'https://appassets.androidplatform.net';
const pureJavaSources = [
  'LanSignalingServer.java',
  'NetworkPolicy.java',
  'CloudSyncWebDavClient.java',
  'NativeEvents.java',
  'PalmRejectionFilter.java',
  'StylusInputNormalizer.java',
  'StylusParallaxKalman.java',
  'StylusVendorProtocol.java',
  'NativeGamepadBridge.java',
  'UsbHidDialParser.java',
  'LocalBridgeServer.java',
];

function findJavaTool(name: 'javac' | 'java'): string | null {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (process.env.JAVA_HOME) {
    const candidate = path.join(process.env.JAVA_HOME, 'bin', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    execFileSync(exe, ['-version'], { stdio: 'ignore' });
    return exe;
  } catch {
    return null;
  }
}

const javac = findJavaTool('javac');
const java = findJavaTool('java');
const jdkMissing = !javac || !java ? 'JDK (javac/java) not found on PATH or JAVA_HOME' : false;
let classDir: string | null = null;

function compileJava(): string {
  if (classDir) return classDir;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-android-jdk-'));
  execFileSync(javac!, ['-encoding', 'UTF-8', '-d', out,
    ...pureJavaSources.map((name) => path.join(sourceDir, name)), testSource], { stdio: 'pipe' });
  classDir = out;
  return out;
}

test('Android native layer: JDK self test (network policy, trim memory, palm filter, loopback server)', { skip: jdkMissing }, () => {
  const out = compileJava();
  const stdout = execFileSync(java!, ['-Dfile.encoding=UTF-8', '-cp', out, 'com.luminadrift.paint.NativeBridgeSelfTest'], {
    encoding: 'utf8',
  });
  const match = /PASS (\d+)/.exec(stdout);
  assert.ok(match, `self test output: ${stdout}`);
  assert.ok(Number(match![1]) >= 100, `expected >= 100 native checks, got ${match![1]}`);
});

test('Android sources: no synchronous prompt bridge, loopback receiver, palm WebView, NSC and large heap', () => {
  const bridgeSource = fs.readFileSync(path.join(androidDir, 'android-bridge.js'), 'utf8');
  const bridge = bridgeSource.replace(/\/\/.*$/gm, ''); // ignore comments
  assert.equal(/\bprompt\s*\(/.test(bridge), false, 'android-bridge.js must not call prompt()');
  assert.equal(/btoa\s*\(/.test(bridge), false, 'android-bridge.js must not Base64-encode file chunks');
  assert.match(bridge, /X-Lumina-Bridge-Token/);
  const activity = fs.readFileSync(path.join(sourceDir, 'MainActivity.java'), 'utf8');
  assert.match(activity, /case "lan-signaling":/);
  const destroy = activity.slice(activity.indexOf('void onDestroy()'));
  assert.match(destroy, /lanSignaling\.stop\(\)/);
  assert.match(destroy, /lanDiscovery\.stop\(\)/);
  const discovery = fs.readFileSync(path.join(sourceDir, 'LanDiscoveryManager.java'), 'utf8');
  for (const part of ['_luminadrift._tcp.', 'registerService(', 'discoverServices(', 'stopServiceDiscovery(',
    'createMulticastLock(', 'lock.release()', 'LanSignalingServer.discoverUdp(']) assert.ok(discovery.includes(part), part);
  assert.doesNotMatch(fs.readFileSync(path.join(sourceDir, 'LanSignalingServer.java'), 'utf8'), /import\s+android\./);
  assert.equal(/onJsPrompt/.test(activity), false, 'MainActivity must not handle JS prompt transfers');
  assert.match(activity, /MIXED_CONTENT_COMPATIBILITY_MODE/);
  assert.match(activity, /new LuminaWebView\(this\)/);
  assert.match(activity, /onTrimMemory/);
  assert.match(activity, /NativeEvents\.pauseScript\(\)/);
  const server = fs.readFileSync(path.join(sourceDir, 'LocalBridgeServer.java'), 'utf8');
  assert.match(server, /new byte\[\] \{127, 0, 0, 1\}/, 'server binds to 127.0.0.1 only');
  assert.match(server, /new byte\[32\]/, 'token has 256 bits');
  const webView = fs.readFileSync(path.join(sourceDir, 'LuminaWebView.java'), 'utf8');
  assert.match(webView, /PalmRejectionFilter/);
  assert.match(webView, /addBatch/, 'rewritten events keep coalesced history samples');
  const manifest = fs.readFileSync(path.join(androidDir, 'AndroidManifest.xml'), 'utf8');
  for (const permission of ['ACCESS_WIFI_STATE', 'ACCESS_NETWORK_STATE', 'CHANGE_WIFI_MULTICAST_STATE']) {
    assert.ok(manifest.includes('android.permission.' + permission + '"'), permission);
  }
  assert.match(manifest, /android:largeHeap="true"/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.equal(/usesCleartextTraffic/.test(manifest), false);
  const nsc = fs.readFileSync(path.join(androidDir, 'res/xml/network_security_config.xml'), 'utf8');
  assert.match(nsc, /<certificates src="system" \/>/);
  const packager = fs.readFileSync(path.resolve(here, '../../../scripts/package-android.mjs'), 'utf8');
  assert.match(packager, /path\.join\(native, 'res'\)/, 'packager copies native res/ (network security config)');
});

// ---------------------------------------------------------------------------------------------
// JS bridge harness

class FakeProgressEvent extends Event {}

interface Harness {
  window: any;
  promptCalls: number;
  bridgeCalls: string[];
  sockets: string[];
  fetches: string[];
  storage: Map<string, string>;
}

function loadBridge(options: {
  port?: number;
  token?: string;
  onPut?: (session: string, win: any) => void;
  storedServer?: string;
  hasBridgePrepare?: boolean;
  request?: (url: URL, init: RequestInit, win: any) => Response | Promise<Response> | undefined;
  timer?: (callback: () => void, ms: number) => unknown;
} = {}): Harness {
  const code = fs.readFileSync(path.join(androidDir, 'android-bridge.js'), 'utf8');
  const win: any = new EventTarget();
  const harness: Harness = { window: win, promptCalls: 0, bridgeCalls: [], sockets: [], fetches: [], storage: new Map() };
  if (options.storedServer) harness.storage.set('atelier_server_url', options.storedServer);
  win.location = new URL(`${ORIGIN}/assets/index.html`);
  win.localStorage = {
    getItem: (k: string) => harness.storage.get(k) ?? null,
    setItem: (k: string, v: string) => harness.storage.set(k, v),
    removeItem: (k: string) => harness.storage.delete(k),
  };
  win.prompt = () => {
    harness.promptCalls++;
    throw new Error('prompt() must not be used by the Android bridge');
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  win.fetch = async (input: any, init: any = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, win.location.href);
    harness.fetches.push(`${init.method || 'GET'} ${url.href}`);
    const intercepted = options.request?.(url, init, win);
    if (intercepted) return intercepted;
    if (url.protocol === 'blob:') return fetch(url);
    if (url.origin === ORIGIN && url.pathname.startsWith('/__lumina/bridge/')) {
      const name = url.pathname.slice('/__lumina/bridge/'.length);
      harness.bridgeCalls.push(`${name}${url.search}`);
      if (name === 'config') return json(200, { version: 1, port: options.port ?? 1, token: options.token ?? 'x', hasBridgePrepare: options.hasBridgePrepare });
      if (name === 'storage') return json(200, { path: '/data/user/0/com.luminadrift.paint/app_webview/Default/IndexedDB' });
      if (name === 'network') {
        const target = new URL(url.searchParams.get('url') || '');
        const lan = win.__luminaAndroidBridgePolicy.isLocalHost(target.hostname);
        return lan ? json(200, { mode: 'lan' }) : json(403, { error: 'public' });
      }
      if (name === 'close') return json(200, {});
      return json(404, { error: 'unknown' });
    }
    if (url.hostname === '127.0.0.1') {
      // Emulate the browser: cross-origin requests carry the page Origin header.
      const headers = new Headers(init.headers || {});
      headers.set('Origin', ORIGIN);
      const session = /\/v1\/save\/([^/?]+)$/.exec(url.pathname)?.[1];
      if (init.method === 'PUT' && session) options.onPut?.(decodeURIComponent(session), win);
      return fetch(url, { ...init, headers, duplex: 'half' } as RequestInit);
    }
    return new Response('ok', { status: 200 });
  };
  class FakeXHR extends EventTarget {
    open() {}
    send() {}
  }
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(public url: string) {
      harness.sockets.push(url);
    }
  }
  win.WebSocket = FakeWebSocket;
  const documentStub = new EventTarget();
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  class FakeAnchor {
    href = '';
    download = '';
    isConnected = false;
    hasAttribute(name: string) { return name === 'download'; }
    click() { throw new Error('Download was not intercepted'); }
  }
  win.HTMLAnchorElement = FakeAnchor;
  win.btoaCalls = 0;
  win.btoa = () => { win.btoaCalls++; throw new Error('Unexpected Base64 conversion'); };
  const run = new Function('window', 'document', 'XMLHttpRequest', 'ProgressEvent', 'alert',
    'HTMLAnchorElement', 'btoa', 'setTimeout', code);
  run(win, documentStub, FakeXHR, FakeProgressEvent, () => {}, FakeAnchor, win.btoa, options.timer ?? setTimeout);
  return harness;
}

test('Android cloud sync uses a JDK-only client and existing permissions', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(sourceDir, 'CloudSyncWebDavClient.java'), 'utf8'), /import\s+android\./);
  const manifest = fs.readFileSync(path.join(androidDir, 'AndroidManifest.xml'), 'utf8');
  assert.deepEqual([...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map(m => m[1]).sort(),
    ['ACCESS_NETWORK_STATE', 'ACCESS_WIFI_STATE', 'CHANGE_WIFI_MULTICAST_STATE', 'INTERNET', 'RECORD_AUDIO']
      .map(name => 'android.permission.' + name));
  const { folder, webdav } = loadBridge().window.atelierMobile.cloudSync;
  for (const method of ['pick', 'getStatus', 'clear', 'test', 'list', 'read', 'write', 'remove'])
    assert.equal(typeof folder[method], 'function');
  for (const method of ['getConfig', 'saveConfig', 'clearConfig', 'test', 'list', 'download', 'upload', 'remove'])
    assert.equal(typeof webdav[method], 'function');
});

test('Android cloud sync transfers binary chunks only through the authenticated bridge', async () => {
  let staged = '', stored = '';
  const token = 'local-only';
  const h = loadBridge({ token, request(url, init) {
    if (!url.pathname.endsWith('/cloud-sync')) return;
    assert.equal(new Headers(init.headers).get('X-Lumina-Cloud'), token);
    assert.ok(url.href.length < 512);
    assert.ok(!url.href.includes(token));
    const action = url.searchParams.get('action');
    if (action === 'upload' || action === 'write') {
      assert.equal(Number(url.searchParams.get('size')), staged.length);
      stored = staged;
      return Response.json({ value: true });
    }
    staged = stored;
    return Response.json({ value: stored.length });
  } });
  h.window.__luminaNativeSave = {
    cloudStart(key: string) { assert.equal(key, token); return '"id"'; },
    cloudAppend(key: string, id: string, part: string) {
      assert.equal(key, token);
      assert.equal(id, 'id');
      assert.ok(part.length <= 131072);
      staged += part;
      return 'true';
    },
    cloudChunk(key: string, id: string, offset: number) {
      assert.equal(key, token);
      return JSON.stringify(staged.slice(offset, offset + 131072));
    },
    cloudDiscard(key: string) { assert.equal(key, token); staged = ''; return 'true'; },
  };
  const bytes = Uint8Array.from({ length: 270001 }, (_, i) => i % 256);
  const { folder, webdav } = h.window.atelierMobile.cloudSync;
  await folder.write('圖.lumina', bytes);
  assert.deepEqual(await folder.read('圖.lumina'), bytes);
  await webdav.upload('圖.lumina', bytes);
  assert.deepEqual(await webdav.download('圖.lumina'), bytes);
  assert.equal(staged, '');
});

test('Android JS bridge: network policy mirrors NetworkPolicy.java and guards fetch/WebSocket', async () => {
  const h = loadBridge();
  const policy = h.window.__luminaAndroidBridgePolicy;
  for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.20', '169.254.3.4', '100.64.0.1',
    'fd7a:115c:a1e0::1', '[::1]', 'my-pc', 'studio.local', 'nas.home.arpa', 'pc.tailnet-abc.ts.net']) {
    assert.equal(policy.isLocalHost(host), true, `local ${host}`);
  }
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '100.128.0.1', '192.168.1.1.evil.com', 'ts.net.evil.com', '2001:4860::8888']) {
    assert.equal(policy.isLocalHost(host), false, `public ${host}`);
  }
  assert.equal(policy.classify('https://rooms.example.com'), 'secure');
  assert.equal(policy.classify('http://example.com:3000'), 'public-insecure');
  assert.equal(policy.classify('http://192.168.0.9:3000'), 'lan');
  assert.equal(policy.classify('http://127.0.0.1:9'), 'loopback');

  await assert.rejects(() => h.window.fetch('http://example.com/api'), TypeError);
  assert.throws(() => new h.window.WebSocket('ws://example.com/socket.io'), /HTTPS/);
  const before = h.bridgeCalls.filter((c) => c.startsWith('network')).length;
  await h.window.fetch('http://192.168.1.20:3000/api/health');
  await h.window.fetch('http://192.168.1.20:3000/api/canvases');
  const unlocks = h.bridgeCalls.filter((c) => c.startsWith('network')).length - before;
  assert.equal(unlocks, 1, 'LAN mixed-content unlock is requested exactly once');
  const socket = new h.window.WebSocket('ws://192.168.1.20:3000/socket.io/?EIO=4');
  assert.ok(h.sockets.includes('ws://192.168.1.20:3000/socket.io/?EIO=4'));
  assert.equal(socket instanceof h.window.WebSocket, true);
  await h.window.atelierMobile.prepareServerOrigin('https://rooms.example.com');
  await assert.rejects(() => h.window.atelierMobile.prepareServerOrigin('http://example.com'), /HTTPS/);
  assert.equal(h.promptCalls, 0);
});

test('Android LAN signaling uses same-origin actions and unlocks before connecting', async () => {
  const calls: URL[] = [];
  const primaryUrl = 'http://192.168.1.23:43210';
  const request = (url: URL) => {
    if (url.pathname !== '/__lumina/bridge/lan-signaling') return;
    assert.equal(url.origin, ORIGIN);
    calls.push(url);
    const action = url.searchParams.get('action');
    return Response.json(action === 'discover' ? [{ signalingUrl: primaryUrl }] :
      action === 'stop' ? { running: false } : { running: true, primaryUrl });
  };
  const h = loadBridge({ request });
  const lan = h.window.atelierMobile.lanSignaling;
  const meta = { roomCode: 'AB12CD', title: 'A & B', hostName: '畫家+', onlineCount: 1, maxMembers: 6, hasPassword: false };
  assert.equal((await lan.start(meta)).primaryUrl, primaryUrl);
  assert.ok(h.bridgeCalls.includes('network?url=' + encodeURIComponent(primaryUrl)));
  for (const [key, value] of Object.entries(meta)) assert.equal(calls[0].searchParams.get(key), String(value));
  await lan.update({ onlineCount: 2 });
  assert.equal(calls[1].searchParams.get('onlineCount'), '2');
  assert.equal(calls[1].searchParams.has('roomCode'), false);
  assert.equal((await lan.getStatus()).running, true);
  assert.equal(await lan.stop(), undefined);
  const guest = loadBridge({ request });
  const rooms = await guest.window.atelierMobile.lanSignaling.discover(420);
  assert.equal(rooms[0].signalingUrl, primaryUrl);
  assert.equal(calls[4].searchParams.get('timeoutMs'), '420');
  assert.ok(guest.bridgeCalls.includes('network?url=' + encodeURIComponent(primaryUrl)));
  const ws = 'ws://192.168.1.23:43210/room/AB12CD';
  new guest.window.WebSocket(ws);
  assert.deepEqual(guest.sockets, [ws]);
  assert.deepEqual(calls.map(url => url.searchParams.get('action')), ['start', 'update', 'status', 'stop', 'discover']);
});

test('Android JS bridge: stored LAN server is unlocked at startup', async () => {
  const h = loadBridge({ storedServer: 'http://192.168.50.2:3000' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(h.bridgeCalls.some((c) => c.startsWith('network?url=http%3A%2F%2F192.168.50.2%3A3000')));
});

test('Android JS bridge: close and storage go through same-origin endpoints', async () => {
  const h = loadBridge();
  assert.equal(await h.window.atelierMobile.getStorageDirectory(), '/data/user/0/com.luminadrift.paint/app_webview/Default/IndexedDB');
  h.window.atelierMobile.onBeforeClose(async () => { throw new Error('尚未儲存'); });
  h.window.dispatchEvent(new Event('lumina-prepare-close'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(h.bridgeCalls.includes(`close?error=${encodeURIComponent('尚未儲存')}`));
  assert.equal(h.promptCalls, 0);
});

function clickDownload(win: any, data: Blob) {
  const anchor = new win.HTMLAnchorElement();
  anchor.download = 'test.png';
  anchor.href = URL.createObjectURL(data);
  anchor.click();
  URL.revokeObjectURL(anchor.href);
}

function blockLoopback(url: URL) {
  if (url.hostname === '127.0.0.1') throw new TypeError('Failed to fetch');
  return undefined;
}

test('Blocked loopback falls back to lossless native chunks for project and anchor saves', { timeout: 5000 }, async () => {
  const h = loadBridge({ request: blockLoopback });
  const win = h.window;
  const data = Uint8Array.from({ length: 640 * 1024 + 17 }, (_, i) => i & 255);
  const errors: unknown[] = [];
  const chunks: Buffer[] = [];
  const files: Buffer[] = [];
  const progress: number[] = [];
  let done!: () => void;
  const downloaded = new Promise<void>((resolve) => { done = resolve; });
  win.addEventListener('lumina-native-download-error', (event: CustomEvent) => errors.push(event.detail));
  const report = (phase: string, count: number) => win.dispatchEvent(new CustomEvent('lumina-native-save-progress', {
    detail: { session: 'test-session', phase, done: count, total: data.length },
  }));
  win.__luminaNativeSave = {
    prepare(token: string) {
      assert.equal(token, 'x');
      return JSON.stringify({ ready: true, session: 'test-session' });
    },
    writeChunk(token: string, id: string, chunk: string, total: number) {
      assert.deepEqual([token, id, total], ['x', 'test-session', data.length]);
      assert.ok(chunk.length <= 256 * 1024);
      chunks.push(Buffer.from(chunk, 'latin1'));
      report('receive', chunks.reduce((n, part) => n + part.length, 0));
      return '{}';
    },
    commit(token: string, id: string, size: number) {
      assert.deepEqual([token, id, size, chunks.length], ['x', 'test-session', data.length, 3]);
      files.push(Buffer.concat(chunks.splice(0)));
      report('write', size);
      if (files.length === 2) setImmediate(done);
      return JSON.stringify({ saved: true, filePath: 'content://saved' });
    },
  };
  const result = await win.atelierMobile.saveLuminaFile({ data, onProgress: (p: { percent: number }) => progress.push(p.percent) });
  assert.deepEqual(result, { saved: true, filePath: 'content://saved' });
  clickDownload(win, new Blob([data]));
  await downloaded;
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(Buffer.compare(file, data), 0);
  assert.deepEqual(progress, [20, 40, 50, 100]);
  assert.deepEqual(errors, []);
  assert.equal(h.promptCalls + win.btoaCalls, 0);
  assert.equal(h.bridgeCalls.filter((call) => call.startsWith('network?')).length, 1);
  assert.equal(h.fetches.filter((call) => call.startsWith('POST ')).length, 3);
});

test('Prepared session survives blocked PUT retry and native failure discards staging', async () => {
  const h = loadBridge({
    hasBridgePrepare: true,
    request(url) {
      if (url.pathname.endsWith('/save-prepare')) return Response.json({ ready: true, session: 'selected' });
      return blockLoopback(url);
    },
  });
  const calls: string[] = [];
  let fail = false;
  h.window.__luminaNativeSave = {
    writeChunk(token: string, session: string, chunk: string) {
      assert.deepEqual([token, session, chunk], ['x', 'selected', 'abc']);
      calls.push('chunk');
      return JSON.stringify(fail ? { error: '儲存空間不足' } : {});
    },
    commit(token: string, session: string, size: number) {
      assert.deepEqual([token, session, size], ['x', 'selected', 3]);
      calls.push('commit');
      return JSON.stringify({ saved: true, filePath: 'content://selected' });
    },
    discard(token: string, session: string) {
      calls.push('discard ' + token + ' ' + session);
      return '{}';
    },
  };
  const save = () => h.window.atelierMobile.saveLuminaFile({ data: new Blob(['abc']) });
  assert.equal((await save()).filePath, 'content://selected');
  assert.equal(h.fetches.filter((call) => call.startsWith('PUT ') && call.endsWith('/selected')).length, 2);
  assert.equal(h.bridgeCalls.filter((call) => call.startsWith('network?')).length, 1);
  fail = true;
  await assert.rejects(save, /儲存空間不足/);
  assert.deepEqual(calls, ['chunk', 'commit', 'chunk', 'discard x selected']);
});

test('Android video: save and re-save the same 64 MiB Blob in bounded slices even with loopback available', async () => {
  const size = 64 * 1024 * 1024 + 17;
  const step = 256 * 1024;
  let prepared = 0, committed = 0, received = 0, slices = 0;
  const h = loadBridge({
    request(url, init) {
      if (url.pathname.endsWith('/config')) return Response.json({
        token: 'video', port: 1234, hasBridgePrepare: true, hasBridgeCommit: true,
      });
      if (url.pathname.endsWith('/save-prepare')) {
        assert.equal(Number(url.searchParams.get('size')), size);
        received = 0;
        return Response.json({ session: String(++prepared) });
      }
      if (url.pathname.endsWith('/save-commit')) {
        assert.equal(init.method, 'POST');
        assert.equal(new Headers(init.headers).get('X-Lumina-Bridge-Token'), 'video');
        assert.equal(url.searchParams.get('session'), String(prepared));
        assert.equal(Number(url.searchParams.get('size')), size);
        assert.equal(received, size);
        committed++;
        return Response.json({ saved: true });
      }
      assert.fail('Unexpected request ' + url);
    },
  });
  class VirtualMovie extends Blob {
    get size() { return size; }
    async arrayBuffer(): Promise<ArrayBuffer> { throw new Error('Whole movie read'); }
    slice(start = 0, end = size) {
      assert.equal(start, received, 'previous slice must be written before reading the next');
      assert.equal(end, Math.min(size, start + step));
      slices++;
      return new Blob([new Uint8Array(end - start).fill((start / step) & 255)]);
    }
  }
  h.window.__luminaNativeSave = {
    writeChunk(token: string, id: string, chunk: string, total: number) {
      assert.equal(token, 'video');
      assert.equal(id, String(prepared));
      assert.equal(total, size);
      assert.equal(chunk.length, Math.min(step, size - received));
      assert.equal(chunk.charCodeAt(0), (received / step) & 255);
      received += chunk.length;
      return '{"ok":true}';
    },
  };
  const data = new VirtualMovie([], { type: 'video/webm;codecs=vp9' });
  const save = () => h.window.atelierMobile.saveLuminaFile({ data, defaultName: 'replay.webm' });
  const first = save();
  await assert.rejects(save, /等待/);
  assert.equal((await first).saved, true);
  assert.equal((await save()).saved, true);
  assert.equal(slices, 2 * Math.ceil(size / step));
  assert.equal(committed, 2);
  assert.equal(h.window.btoaCalls + h.promptCalls, 0);
});

test('Android video: extension-only MP4 cancels, discards failed staging and retries without a PUT', async () => {
  let attempt = 0;
  const calls: string[] = [];
  const h = loadBridge({
    hasBridgePrepare: true,
    request(url) {
      if (url.pathname.endsWith('/save-prepare')) {
        return Response.json(++attempt === 1 ? { canceled: true } : { session: String(attempt) });
      }
    },
  });
  h.window.__luminaNativeSave = {
    writeChunk(_: string, id: string) {
      calls.push('write' + id);
      return id === '2' ? { error: 'disk full' } : { ok: true };
    },
    discard(_: string, id: string) { calls.push('discard' + id); return {}; },
    commit(_: string, id: string) { calls.push('commit' + id); return { saved: true }; },
  };
  const data = new Blob(['abc']);
  const save = () => h.window.atelierMobile.saveLuminaFile({ data, defaultName: 'replay.MP4' });
  assert.equal((await save()).saved, false);
  await assert.rejects(save, /disk full/);
  assert.equal((await save()).saved, true);
  assert.deepEqual(calls, ['write2', 'discard2', 'write3', 'commit3']);
  assert.ok(!h.fetches.some(entry => entry.startsWith('PUT ')));
});

test('Android SAF stages on disk and streams to the provider with a fixed buffer', () => {
  const files = fs.readFileSync(path.join(sourceDir, 'ProjectFiles.java'), 'utf8');
  assert.doesNotMatch(files, /ByteArrayOutputStream|readAllBytes|Base64|new byte\[\(int\)/);
  assert.match(files, /new FileOutputStream\(session\.transfer, true\)/);
  assert.match(files, /new FileInputStream\(session\.transfer\)/);
  assert.match(files, /openOutputStream\(session\.uri, "wt"\)/);
  assert.match(files, /new byte\[64 \* 1024\]/);
  assert.match(files, /finally\s*\{\s*sessions\.remove\(id\);\s*session\.transfer\.delete\(\)/);
});

for (const notify of [true, false]) {
  test('Same-origin SAF waits beyond 35 seconds via ' + (notify ? 'event' : 'poll'), async () => {
    let elapsed = 0;
    let polls = 0;
    let written: Blob | undefined;
    const data = Uint8Array.from([0, 127, 128, 255]);
    const h = loadBridge({
      hasBridgePrepare: true,
      timer(callback, ms) {
        assert.equal(ms, 800);
        elapsed += ms;
        if (elapsed > 40000) throw new Error('Picker never resolved');
        return setImmediate(() => {
          if (notify && elapsed === 36000) {
            h.window.dispatchEvent(new CustomEvent('lumina-native-save-prepared', {
              detail: { ticket: 'ticket', session: 'selected' },
            }));
          }
          callback();
        });
      },
      request(url, init) {
        if (url.pathname === '/__lumina/bridge/save-prepare') {
          assert.equal(elapsed, 0);
          assert.equal(url.searchParams.get('size'), '4');
          return Response.json({ pending: true, ticket: 'ticket' });
        }
        if (url.pathname === '/__lumina/bridge/save-poll') {
          assert.equal(url.searchParams.get('ticket'), 'ticket');
          polls++;
          return Response.json(!notify && elapsed >= 36000 ? { ready: true, session: 'selected' } : { pending: true });
        }
        if (url.hostname === '127.0.0.1') {
          assert.equal(init.method, 'PUT');
          assert.equal(url.pathname, '/v1/save/selected');
          written = init.body as Blob;
          return Response.json({ saved: true, filePath: 'content://selected' });
        }
        return undefined;
      },
    });
    assert.equal((await h.window.atelierMobile.saveLuminaFile({ data })).saved, true);
    assert.equal(elapsed, 36000);
    assert.ok(polls >= 44);
    assert.ok(written);
    assert.deepEqual(new Uint8Array(await written.arrayBuffer()), data);
  });
}

test('Blocked loopback with no native fallback emits a local-only download error', { timeout: 5000 }, async () => {
  const h = loadBridge({ request: blockLoopback });
  const error = new Promise<{ code: string; message: string }>((resolve) => {
    h.window.addEventListener('lumina-native-download-error', (event: CustomEvent) => resolve(event.detail), { once: true });
  });
  clickDownload(h.window, new Blob(['test']));
  const detail = await error;
  assert.equal(detail.code, 'LOOPBACK_BLOCKED');
  assert.match(detail.message, /純本機存檔/);
  assert.doesNotMatch(detail.message, /Failed to fetch/i);
});

async function startJavaServer(folder: string): Promise<{ child: ChildProcessWithoutNullStreams; port: number; token: string; lines: string[] }> {
  const out = compileJava();
  const child = spawn(java!, ['-Dfile.encoding=UTF-8', '-cp', out, 'com.luminadrift.paint.NativeBridgeSelfTest', 'serve', folder]);
  const lines: string[] = [];
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('java bridge server did not start')), 15000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        lines.push(line);
        const ready = /^READY (\d+) ([0-9a-f]{64})$/.exec(line);
        if (ready) {
          clearTimeout(timer);
          resolve({ child, port: Number(ready[1]), token: ready[2], lines });
        }
      }
    });
    child.on('error', reject);
  });
}

test('Android JS bridge → Java LocalBridgeServer: streamed Blob save is byte-identical with progress', { skip: jdkMissing }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-android-save-'));
  const server = await startJavaServer(folder);
  try {
    const progress: Array<{ phase: string; percent: number }> = [];
    const h = loadBridge({
      port: server.port,
      token: server.token,
      onPut: (session, win) => {
        // MainActivity forwards LocalBridgeServer progress with evaluateJavascript → CustomEvent.
        win.dispatchEvent(new CustomEvent('lumina-native-save-progress', { detail: { session, phase: 'receive', done: 50, total: 100 } }));
        win.dispatchEvent(new CustomEvent('lumina-native-save-progress', { detail: { session, phase: 'write', done: 100, total: 100 } }));
      },
    });
    const data = new Uint8Array(3 * 1024 * 1024 + 17);
    for (let i = 0; i < data.length; i++) data[i] = (i * 131 + 7) & 0xff;
    const result = await h.window.atelierMobile.saveLuminaFile({
      data,
      defaultName: '流光測試.lumina',
      format: 'lumina',
      onProgress: (p: { phase: string; percent: number }) => progress.push({ phase: p.phase, percent: p.percent }),
    });
    assert.equal(result.saved, true);
    assert.equal(path.basename(result.filePath), '流光測試.lumina');
    const written = fs.readFileSync(result.filePath);
    assert.equal(written.length, data.length);
    assert.equal(Buffer.compare(written, Buffer.from(data)), 0, 'stored bytes identical');
    assert.deepEqual(progress, [{ phase: 'receive', percent: 25 }, { phase: 'write', percent: 100 }]);
    assert.ok(server.lines.some((line) => line.startsWith('PROGRESS ') && line.includes(' receive ')), 'native receive progress');
    assert.equal(h.promptCalls, 0, 'zero prompt() calls during save');
    const put = h.fetches.find((entry) => entry.startsWith('PUT http://127.0.0.1:'));
    assert.ok(put, 'blob streamed with fetch PUT to the loopback receiver');

    // onlyExisting without a reachable target surfaces the native error message.
    await assert.rejects(
      () => h.window.atelierMobile.saveLuminaFile({ data: new Uint8Array(3), defaultName: 'a.lumina', onlyExisting: true }),
      /另存新檔/,
    );
    // A wrong token is rejected by the receiver.
    const bad = loadBridge({ port: server.port, token: '0'.repeat(64) });
    await assert.rejects(() => bad.window.atelierMobile.saveLuminaFile({ data: new Uint8Array(3), defaultName: 'b.lumina' }), /token/i);
  } finally {
    server.child.stdin.end();
    server.child.kill();
  }
});
