import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { cloneStructured, installEnginePolyfills } from '../src/utils/enginePolyfills';
import { buildP2PShareUrl, isRoomMissing, parseP2PShareParams, type P2PSignalingTransport } from '../src/engine/p2p/p2pSignalingClient';
import { P2PStarSession } from '../src/engine/p2p/P2PStarSession';
import { prefersInviteCode } from '../src/engine/p2p/p2pSettings';

const src = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('an engine without the newer calls gets them, and one that has them keeps its own', () => {
  const old = vm.createContext({});
  vm.runInContext('delete Array.prototype.at; delete String.prototype.at; delete Object.getPrototypeOf(Uint8Array.prototype).at; delete Object.hasOwn; delete String.prototype.replaceAll; delete globalThis.WeakRef;', old);
  const g = vm.runInContext('globalThis', old);
  installEnginePolyfills(g);
  const run = (code: string) => vm.runInContext(code, old);
  assert.equal(run('[1,2,3].at(-1)'), 3);
  assert.equal(run('[1,2,3].at(9)'), undefined);
  assert.equal(run('"abc".at(-3)'), 'a');
  assert.equal(run('new Uint8Array([7,8]).at(-1)'), 8);
  assert.equal(run('Object.hasOwn({ a: 1 }, "a") && !Object.hasOwn({}, "toString")'), true);
  assert.equal(run('"a.b.c".replaceAll(".", "$&-")'), 'a.-b.-c');
  assert.equal(run('"a.b".replaceAll(/[ab]/g, "x")'), 'x.x');
  assert.equal(run('(() => { const o = {}; return new WeakRef(o).deref() === o; })()'), true);
  assert.equal(run('JSON.stringify(Object.keys([1]))'), '["0"]', 'nothing added shows up in loops');
  const own = Object.hasOwn;
  installEnginePolyfills();
  assert.equal(Object.hasOwn, own);
});

test('the copy made without structuredClone matches the real one', () => {
  const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
  const sample: any = { n: 1, u: undefined, d: new Date(5), m: new Map([['k', { x: [1, , 3] }]]), s: new Set([1, 'b']), a: new Uint8Array(buffer, 1, 2), b: new Float32Array([0.5]), r: /x/gi };
  sample.self = sample;
  sample.sameBuffer = new Uint8Array(buffer);
  const copy: any = cloneStructured(sample);
  assert.deepEqual(copy, structuredClone(sample));
  assert.notEqual(copy.a.buffer, buffer);
  assert.equal(copy.a.buffer, copy.sameBuffer.buffer);
  assert.equal(copy.self, copy);
  assert.throws(() => cloneStructured({ f: () => 1 }), { name: 'DataCloneError' });
  assert.throws(() => cloneStructured({ p: Promise.resolve() }), { name: 'DataCloneError' });
});

test('the app and every worker load the missing pieces before anything else', () => {
  const firstImport = (code: string) => /^\s*import\s[^;]*;/m.exec(code)?.[0].trim();
  assert.equal(firstImport(src('main.tsx')), "import './utils/enginePolyfills';");
  const workers = [...fs.readdirSync(new URL('../src/workers/', import.meta.url)).map((f) => `workers/${f}`), 'plugins/plugin.worker.ts'];
  for (const file of workers) assert.equal(firstImport(src(file)), "import '../utils/enginePolyfills';", file);
});

test('the start-up message runs before the app and speaks all four languages', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('boot-guard.js') > 0 && html.indexOf('boot-guard.js') < html.indexOf('main.tsx'));
  const guard = fs.readFileSync(new URL('../public/boot-guard.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/ .*/g, '');
  for (const lang of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP']) assert.ok(guard.includes(`'${lang}': [`), lang);
  assert.doesNotMatch(guard, /=>|`|\b(let|const|class|async) /, 'plain old JavaScript only');
});

const withPage = <T,>(href: string, run: () => T): T => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: new URL(href) } });
  try { return run(); } finally {
    if (before) Object.defineProperty(globalThis, 'window', before);
    else delete (globalThis as any).window;
  }
};

test('a room link opens for the friend, wherever it was copied', () => {
  const portal = 'https://starfireqwq.github.io/lumina-drift/';
  assert.equal(withPage('https://appassets.androidplatform.net/assets/index.html', () => buildP2PShareUrl('MYM7KE')), `${portal}?p2p=MYM7KE`);
  assert.equal(withPage('file:///C:/app/dist/index.html', () => buildP2PShareUrl('MYM7KE')), `${portal}?p2p=MYM7KE`);
  assert.equal(withPage('http://127.0.0.1:3000/', () => buildP2PShareUrl('MYM7KE')), `${portal}?p2p=MYM7KE`);
  assert.equal(withPage(`${portal}?p2p=OLDONE#x`, () => buildP2PShareUrl('MYM7KE')), `${portal}?p2p=MYM7KE`);
  // The button in the top bar handed its values over in the wrong order, so its link held no room
  const call = /buildP2PShareUrl\(\s*([^,]+),/.exec(src('components/WorkspaceP2PToggle.tsx'));
  assert.equal(call?.[1].trim(), 'p2pRoom.roomCode');
  assert.equal(parseP2PShareParams('?p2p=mym7ke')?.roomCode, 'MYM7KE');
});

test('"nobody has this code" and "the service cannot be reached" are told apart', async () => {
  const probe = (ok: boolean) => async () => ({ ok, latencyMs: 1 });
  const refused = new Error('Failed to connect to signaling server');
  assert.equal(await isRoomMissing('https://s', 'guest', refused, probe(true)), true);
  assert.equal(await isRoomMissing('https://s', 'guest', refused, probe(false)), false);
  assert.equal(await isRoomMissing('https://s', 'host', refused, probe(true)), false);
  assert.equal(await isRoomMissing('https://s', 'guest', new Error('Signaling server connection timeout'), probe(true)), false);
});

const canvas: any = { id: 'c1', title: 't', width: 100, height: 100 };
const fakeTransport = () => {
  const closed = new Set<() => void>();
  let open = false;
  const state = { connects: [] as string[], refuse: 0 };
  const transport: P2PSignalingTransport = {
    async connect(p) {
      state.connects.push(`${p.role}:${p.roomCode}:${p.peerId}`);
      if (state.refuse > 0) { state.refuse -= 1; throw new Error('Failed to connect to signaling server'); }
      open = true;
    },
    send() {},
    onMessage: () => () => {},
    onClose(cb) { closed.add(cb as () => void); return () => closed.delete(cb as () => void); },
    close() { open = false; },
    isConnected: () => open,
  };
  return { transport, state, drop: () => { open = false; for (const cb of [...closed]) cb(); }, isOpen: () => open };
};
const session = () => {
  const s = new P2PStarSession();
  s.registerBridge({ getCurrentCanvas: () => canvas, getCurrentLayers: () => [] } as any);
  return s;
};

test('the host keeps the room code alive after the phone dropped the connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const s = session();
  const net = fakeTransport();
  await s.createHostRoom({ userId: 'u', displayName: 'h', mode: 'signaling', customTransport: net.transport, initialCanvas: canvas, initialLayers: [] });
  net.state.refuse = 1;
  net.drop();
  net.drop();
  t.mock.timers.tick(1_000);
  await settle();
  assert.equal(net.state.connects.length, 2, 'one try at a time');
  assert.equal(net.isOpen(), false);
  t.mock.timers.tick(3_000);
  await settle();
  assert.equal(net.isOpen(), true);
  assert.equal(new Set(net.state.connects).size, 1, 'the same code and painter');
  assert.equal(s.getSnapshot().status, 'connected');
  await s.leaveRoom();
  net.drop();
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(net.state.connects.length, 3, 'a closed room stays closed');
});

test('a guest who cannot reach the service is led to the invite code', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  const s = session();
  const net = fakeTransport();
  net.state.refuse = 1;
  await assert.rejects(s.joinRoomByCode({ roomCode: 'MYM7KE', userId: 'g', displayName: 'g', customTransport: net.transport }));
  assert.equal(s.getSnapshot().natDiagnosis?.code, 'signaling_unreachable');
  assert.equal(prefersInviteCode(), true);
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 200 }));
  net.state.refuse = 1;
  await assert.rejects(s.joinRoomByCode({ roomCode: 'MYM7KE', userId: 'g', displayName: 'g', customTransport: net.transport }));
  assert.equal(s.getSnapshot().natDiagnosis?.code, 'signaling_room_missing');
  assert.equal(prefersInviteCode(), false);
});
