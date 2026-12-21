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
const JDK_SOURCES = [
  'NetworkPolicy.java',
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
    ...JDK_SOURCES.map((name) => path.join(sourceDir, name)), testSource], { stdio: 'pipe' });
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
    if (url.origin === ORIGIN && url.pathname.startsWith('/__lumina/bridge/')) {
      const name = url.pathname.slice('/__lumina/bridge/'.length);
      harness.bridgeCalls.push(`${name}${url.search}`);
      if (name === 'config') return json(200, { version: 1, port: options.port ?? 1, token: options.token ?? 'x' });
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
  const run = new Function('window', 'document', 'XMLHttpRequest', 'ProgressEvent', 'alert', code);
  run(win, documentStub, FakeXHR, FakeProgressEvent, () => {});
  return harness;
}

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
