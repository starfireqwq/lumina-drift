import test from 'node:test';
import type { CanvasModel } from '@atelier/shared';
import { HostAuthoritySequencer, type P2PStarPacket } from '../src/engine/p2p/p2pStarProtocol.ts';
import { P2PStarSession, type P2PCanvasBridge } from '../src/engine/p2p/P2PStarSession.ts';
import { tunnelLobbyPublisher } from '../src/services/tunnelLobbyPublisher.ts';
import { normalizePublicHttpsOrigin } from '../src/utils/serverLinks.ts';
import assert from 'node:assert/strict';
import workerMod, { PublicLobbyDO, SignalRoomDO, type Env } from '../../../infra/p2p-signaling-worker/worker.ts';
const worker = ('default' in workerMod ? (workerMod as { default: typeof workerMod }).default : workerMod) as typeof workerMod;
import {
  announceP2PPublicRoom, fetchP2PPublicRooms, signalingBaseHttpUrl, withdrawP2PPublicRoom,
  type P2PPublicRoomAnnouncePayload,
} from '../src/engine/p2p/p2pSignalingClient.ts';

const signaling = 'wss://signal.example/base/room/ABC123?role=host#test';
const base = 'https://signal.example/base';
const payload: P2PPublicRoomAnnouncePayload = {
  roomCode: 'ABC123', hostPeerId: 'secret+id', hostName: 'Artist', title: 'Studio',
  tags: ['art'], onlineCount: 2, maxMembers: 5, width: 800, height: 600,
  defaultGuestRole: 'viewer', hasPassword: false, requireApproval: true,
};

test('signaling base keeps path prefixes and removes room, query and hash', () => {
  assert.equal(signalingBaseHttpUrl(signaling), base);
  assert.equal(signalingBaseHttpUrl('ws://localhost:8080/'), 'http://localhost:8080');
  assert.equal(signalingBaseHttpUrl('https://signal.example/base///?a#b'), base);
  assert.equal(signalingBaseHttpUrl('http://localhost/room/ABC123'), 'http://localhost');
  for (const url of ['', 'invalid', 'ftp://signal.example', 'wss://', 'https://[']) {
    assert.equal(signalingBaseHttpUrl(url), null);
  }
});

test('public client maps summaries without copying private or untrusted fields', async () => {
  const rooms = await fetchP2PPublicRooms(signaling, {
    fetchFn: async (url, init) => {
      assert.equal(url, base + '/lobby');
      assert.equal(init?.method, 'GET');
      return Response.json({ rooms: [null, { roomCode: 'bad' }, { ...payload, mode: 'server', updatedAt: 17 }] });
    },
  });
  const { hostName, hostPeerId, ...summary } = payload;
  assert.deepEqual(rooms, [{ ...summary, mode: 'p2p', id: 'ABC123', ownerName: hostName, signalingUrl: signaling, updatedAt: 17 }]);
});

test('legacy, unavailable, malformed and timed out lobbies degrade safely', async () => {
  assert.deepEqual(await fetchP2PPublicRooms('invalid'), []);
  for (const status of [404, 500, 503]) {
    const fetchFn = async () => Response.json({ rooms: [payload] }, { status });
    assert.deepEqual(await fetchP2PPublicRooms(signaling, { fetchFn }), []);
    assert.equal(await announceP2PPublicRoom(signaling, payload, { fetchFn }), false);
    assert.equal(await withdrawP2PPublicRoom(signaling, 'ABC123', 'id', { fetchFn }), false);
  }
  for (const fetchFn of [async () => { throw Error('offline'); }, async () => new Response('{')]) {
    assert.deepEqual(await fetchP2PPublicRooms(signaling, { fetchFn }), []);
  }
  let aborted = false;
  assert.deepEqual(await fetchP2PPublicRooms(signaling, {
    timeoutMs: 5, fetchFn: (_, init) => new Promise<Response>(() => {
      init?.signal?.addEventListener('abort', () => { aborted = true; });
    }),
  }), []);
  assert.ok(aborted);
});

test('announce and withdraw send the expected requests', async () => {
  const calls: Request[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init));
    return Response.json({ ok: true });
  };
  assert.ok(await announceP2PPublicRoom(signaling, payload, { fetchFn }));
  assert.ok(await withdrawP2PPublicRoom(signaling, 'abc-123', payload.hostPeerId, { fetchFn }));
  const [post, del] = calls;
  assert.equal(post.url, base + '/lobby/announce');
  assert.equal(post.method, 'POST');
  assert.equal(post.headers.get('content-type'), 'application/json');
  assert.deepEqual(await post.json(), payload);
  assert.equal(del.url, base + '/lobby/ABC123?hostPeerId=secret%2Bid');
  assert.equal(del.method, 'DELETE');
  assert.equal(del.headers.get('X-Host-Peer-Id'), payload.hostPeerId);
});

const request = (suffix = '', init?: RequestInit) => new Request('https://signal.example/lobby' + suffix, init);
function fixture() {
  let time = 1000;
  const lobby = new PublicLobbyDO({} as ConstructorParameters<typeof PublicLobbyDO>[0], {} as Env, () => time);
  const post = (values: Record<string, unknown> = {}) =>
    lobby.fetch(request('/announce', { method: 'POST', body: JSON.stringify({ ...payload, ...values }) }));
  const list = async (query = '') => (await (await lobby.fetch(request(query))).json()).rooms;
  const remove = (init: RequestInit = {}, query = '') =>
    lobby.fetch(request('/ABC123' + query, { ...init, method: 'DELETE' }));
  return { lobby, post, list, remove, tick(ms: number) { time += ms; } };
}

test('ownership, renewal and expiry use server time', async () => {
  const { post, list, tick } = fixture();
  assert.deepEqual(await (await post()).json(), { ok: true });
  const [room] = await list();
  assert.equal('hostPeerId' in room, false);
  assert.equal(room.updatedAt, 1000);
  assert.equal((await post({ hostPeerId: 'other' })).status, 409);
  tick(80000);
  assert.ok((await post({ title: 'Renewed' })).ok);
  tick(89999);
  assert.deepEqual(await list(), [{ ...room, title: 'Renewed', updatedAt: 81000 }]);
  tick(2);
  assert.deepEqual(await list(), []);
  assert.ok((await post({ hostPeerId: 'other' })).ok);
});

test('validation bounds UTF-8 bytes and stores only sanitized summary fields', async () => {
  const { post, list } = fixture();
  for (const values of [{ roomCode: 'abc123' }, { roomCode: 'ABC' }, { hostPeerId: ' ' }, { hostPeerId: 'x'.repeat(65) }]) {
    assert.equal((await post(values)).status, 400);
  }
  assert.equal((await post({ title: '畫'.repeat(700) })).status, 413);
  await post({ title: '\n' + 'x'.repeat(70), hostName: 'A\0' + 'b'.repeat(40), tags: [
    'a\tb', 'x'.repeat(25), 3, 'c', 'd', 'e', 'f',
  ], onlineCount: 9, maxMembers: 0, width: -1, height: 3.9, extra: 'ignored' });
  const [room] = await list();
  assert.equal(room.title, 'x'.repeat(60));
  assert.equal(room.hostName, 'A' + 'b'.repeat(31));
  assert.deepEqual(room.tags, ['ab', 'x'.repeat(20), 'c', 'd', 'e']);
  assert.deepEqual([room.onlineCount, room.maxMembers, room.width, room.height], [6, 2, 1, 3]);
  assert.equal('extra' in room, false);
});

test('listing sorts by occupancy then freshness and filters summaries', async () => {
  const { post, tick, list } = fixture();
  await post();
  tick(10);
  await post({ roomCode: 'BBB222', hasPassword: true });
  await post({ roomCode: 'CCC333', onlineCount: 5, tags: ['ink'] });
  const codes = async (query: string) => (await list(query)).map((r: typeof payload) => r.roomCode);
  assert.deepEqual(await codes(''), ['CCC333', 'BBB222', 'ABC123']);
  assert.deepEqual(await codes('?tag=ink'), ['CCC333']);
  assert.deepEqual(await codes('?q=ARTIST&availableOnly=true&noPasswordOnly=1'), ['ABC123']);
  assert.deepEqual(await codes('?q=missing'), []);
});

test('capacity permits renewals and frees expired slots on writes', async () => {
  const { post, tick, list } = fixture();
  for (let i = 0; i < 200; i++) assert.ok((await post({ roomCode: String(i).padStart(6, '0') })).ok);
  assert.equal((await post()).status, 503);
  tick(100);
  assert.ok((await post({ roomCode: '000001' })).ok);
  tick(89950);
  assert.ok((await post()).ok);
  assert.equal((await list()).length, 2);
});

test('withdraw verifies credentials and accepts internal requests', async () => {
  const { post, remove, list } = fixture();
  await post();
  assert.equal((await remove({}, '?hostPeerId=wrong')).status, 403);
  assert.equal((await remove()).status, 403);
  assert.equal((await list()).length, 1);
  assert.ok((await remove({}, '?hostPeerId=secret%2Bid')).ok);
  assert.deepEqual(await list(), []);
  for (const init of [
    { headers: { 'X-Host-Peer-Id': payload.hostPeerId } },
    { body: JSON.stringify({ hostPeerId: payload.hostPeerId }) },
    { headers: { 'X-Internal-Withdraw': '1' } },
  ]) {
    await post();
    assert.ok((await remove(init)).ok);
    assert.deepEqual(await list(), []);
  }
});

function environment(fetch: (req: Request) => Promise<Response>): Env {
  return { PUBLIC_LOBBY: { idFromName: (name: string) => name, get: (id: string) => {
    assert.equal(id, 'global');
    return { fetch };
  } } } as unknown as Env;
}

test('public routing protects internal withdrawal, supports CORS, fallback and throttling', async () => {
  const { lobby, post, list } = fixture();
  const env = environment(req => lobby.fetch(req));
  const options = await worker.fetch(request('', { method: 'OPTIONS' }), env);
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-headers'), 'content-type, x-host-peer-id');
  assert.deepEqual(await (await worker.fetch(request(), {} as Env)).json(), { rooms: [] });
  assert.equal((await worker.fetch(request('/announce', { method: 'POST' }), {} as Env)).status, 503);
  await post();
  const forged = await worker.fetch(request('/ABC123', { method: 'DELETE', headers: { 'X-Internal-Withdraw': '1' } }), env);
  assert.equal(forged.status, 403);
  assert.equal(forged.headers.get('access-control-allow-origin'), '*');
  assert.equal((await list()).length, 1);
  const get = (ip: string) => worker.fetch(request('', { headers: { 'CF-Connecting-IP': ip } }), env);
  for (let i = 0; i < 30; i++) assert.equal((await get('192.0.2.1')).status, 200);
  assert.equal((await get('192.0.2.1')).status, 429);
  assert.equal((await get('192.0.2.2')).status, 200);
});

test('host or final guest disconnect withdraws immediately, other guests leave the listing intact', async () => {
  const { lobby, post, list } = fixture();
  const calls: Request[] = [];
  const env = environment(req => { calls.push(req); return lobby.fetch(req); });
  for (const [role, others, withdraw] of [['guest', 1, false], ['host', 1, true], ['guest', 0, true]] as const) {
    await post();
    const ws = { deserializeAttachment: () => ({ role, peerId: 'id', roomCode: 'ABC123' }) };
    const state = { getWebSockets: () => others ? [ws, { send() {} }] : [ws] };
    const room = new SignalRoomDO(state as unknown as ConstructorParameters<typeof SignalRoomDO>[0], env);
    await room.webSocketClose(ws as unknown as WebSocket);
    assert.equal((await list()).length, withdraw ? 0 : 1);
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.method, 'DELETE');
    assert.equal(call.url, 'https://lobby.internal/lobby/ABC123');
    assert.equal(call.headers.get('X-Internal-Withdraw'), '1');
  }
});

const tunnel = {
  mode: 'tunnel', canvasId: 'ABC123', serverUrl: 'https://room.trycloudflare.com',
  onlineCount: 0, maxMembers: 99, tags: ['水彩\u0000練習', '星空🌙', '風景'],
};

test('tunnel listings share the lobby but have isolated ownership, expiry and withdrawal', async () => {
  const { lobby, post, list, tick } = fixture();
  await post();
  assert.equal((await post(tunnel)).status, 200);
  const [direct, room] = await list();
  assert.equal(direct.mode, 'p2p');
  assert.equal(room.mode, 'tunnel');
  assert.equal(room.canvasId, tunnel.canvasId);
  assert.equal(room.serverUrl, tunnel.serverUrl);
  assert.deepEqual(room.tags, ['水彩練習', '星空🌙', '風景']);
  assert.deepEqual([room.onlineCount, room.maxMembers], [0, 32]);
  assert.ok(!('hostPeerId' in room) && !('roomCode' in room));
  assert.equal((await post({ ...tunnel, hostPeerId: 'other' })).status, 409);
  const del = (init: RequestInit) => request('/tunnel/ABC123', { method: 'DELETE', ...init });
  const env = environment(req => lobby.fetch(req));
  assert.equal((await worker.fetch(del({ headers: { 'X-Internal-Withdraw': '1' } }), env)).status, 403);
  assert.equal((await lobby.fetch(del({ body: JSON.stringify({ hostPeerId: 'wrong' }) }))).status, 403);
  assert.ok((await worker.fetch(del({ headers: { 'X-Host-Peer-Id': payload.hostPeerId } }), env)).ok);
  assert.deepEqual(await list(), [direct]);
  await post(tunnel);
  tick(45_000);
  await post(tunnel);
  tick(89_999);
  assert.equal((await list()).length, 1);
  tick(1);
  assert.deepEqual(await list(), []);
});

test('tunnel validation rejects local addresses, credentials and malformed identities', async () => {
  const { post, list } = fixture();
  for (const serverUrl of ['http://example.org', 'https://localhost:3000', 'https://127.0.0.1',
    'https://192.168.1.5', 'https://[::1]', 'https://127.1', 'https://0x7f000001',
    'https://office.local', 'https://x.internal', 'https://x.localhost', 'https://single',
    'https://a:b@room.example', 'https://room.example?', 'https://room.example#hash']) {
    assert.equal((await post({ ...tunnel, serverUrl })).status, 400, serverUrl);
  }
  for (const canvasId of ['', 'bad/id', 'a'.repeat(65)]) assert.equal((await post({ ...tunnel, canvasId })).status, 400);
  assert.deepEqual(await list(), []);
});

test('client maps both transports and only exposes the tunnel endpoint for tunnel rooms', async () => {
  const { post, lobby } = fixture();
  await post();
  await post(tunnel);
  const rooms = await fetchP2PPublicRooms(signaling, { fetchFn: () => lobby.fetch(request()) });
  assert.deepEqual(rooms.map(r => [r.mode, r.id, r.roomCode, r.serverUrl, r.ownerName]), [
    ['p2p', 'ABC123', 'ABC123', undefined, 'Artist'],
    ['tunnel', 'ABC123', undefined, tunnel.serverUrl, 'Artist'],
  ]);
  assert.ok(rooms.every(r => r.signalingUrl === signaling && !('hostPeerId' in r)));
});

const canvas = { id: 'canvas_1', title: 'Canvas', width: 800, height: 600, tags: ['水彩'], hasPassword: true } as CanvasModel;

test('authority grants editor by default and protects the host', () => {
  const auth = new HostAuthoritySequencer({ canvas, layers: [], hostPeerId: 'h', hostUserId: 'owner', hostDisplayName: 'Host' });
  auth.addMember({ peerId: 'g', userId: 'guest', displayName: 'Guest', role: 'guest', connected: true });
  assert.equal(auth.getMemberPermission('g'), 'editor');
  assert.ok(auth.setMemberPermission('g', 'viewer'));
  assert.equal(auth.getMemberPermission('g'), 'viewer');
  assert.ok(auth.setMemberPermission('g', 'editor'));
  assert.equal(auth.setMemberPermission('h', 'viewer'), false);
  assert.equal(auth.setMemberPermission('missing', 'viewer'), false);
  assert.equal(auth.getMemberPermission('h'), 'editor');
});

test('host gates the initial sync, refuses viewer writes, bans and unbans', async () => {
  const host = new P2PStarSession();
  host.registerBridge({ exportLayerTiles: async () => [] } as unknown as P2PCanvasBridge);
  await host.createHostRoom({ mode: 'offline', userId: 'owner', displayName: 'Host', initialCanvas: canvas,
    initialLayers: [], roomTitle: 'Night', roomPassword: 'key', defaultGuestRole: 'viewer' });
  const packets: P2PStarPacket[] = [];
  const session = host as unknown as {
    peers: Map<string, unknown>;
    sendPacketToLink(link: unknown, packet: P2PStarPacket): Promise<void>;
    streamInitialCanvasToGuest(): Promise<void>;
    handleStarPacket(link: unknown, packet: unknown): Promise<void>;
  };
  let syncs = 0;
  session.sendPacketToLink = async (_, packet) => { packets.push(packet); };
  session.streamInitialCanvasToGuest = async () => { syncs++; };
  const join = async (peerId: string, roomPassword: string) => {
    const link = { peerId, admission: 'pending', dc: { readyState: 'open', close() {} }, pc: { close() {} }, reassembler: { clear() {} } };
    session.peers.set(peerId, link);
    await session.handleStarPacket(link, { type: 'HELLO', peerId, userId: 'guest', displayName: 'Guest', roomPassword });
    return link;
  };
  await join('a', 'wrong');
  assert.equal(syncs, 0);
  assert.ok(packets.some(p => p.type === 'HOST_KICKED' && p.reason === 'password_invalid'));
  const link = await join('b', 'key');
  assert.equal(syncs, 1);
  assert.equal(host.getSnapshot().members[1].permission, 'viewer');
  await session.handleStarPacket(link, { type: 'OP_TILE_PATCH', layerId: 'l', tiles: [], clientOpId: 'edit' });
  await session.handleStarPacket(link, { type: 'OP_LAYER_ADD_REQ' });
  assert.ok(packets.some(p => p.type === 'OP_REJECTED' && p.clientOpId === 'edit'));
  assert.equal(host.getSnapshot().hostSeq, 0);
  host.setMemberPermission('b', 'editor');
  assert.ok(packets.some(p => p.type === 'MEMBER_PERMISSION_UPDATE' && p.permission === 'editor'));
  await host.kickMember('b', true);
  assert.equal(host.getSnapshot().members.length, 1);
  await join('c', 'key');
  assert.equal(syncs, 1);
  assert.equal(host.getSnapshot().bannedMembers[0].userId, 'guest');
  host.unbanMember('guest');
  await host.updateHostRoomSettings({ roomPassword: null, roomTitle: 'Day', defaultGuestRole: 'editor' });
  await join('d', '');
  assert.equal(syncs, 2);
  assert.equal(host.getSnapshot().hasPassword, false);
  assert.equal(host.getSnapshot().roomTitle, 'Day');
  assert.equal(host.getSnapshot().members[1].permission, 'editor');
  await host.leaveRoom({ notifyPeers: false });
});

test('guest follows the host permission list and keeps the kick reason after leaving', async () => {
  const guest = new P2PStarSession();
  const session = guest as unknown as {
    snapshot: ReturnType<P2PStarSession['getSnapshot']>;
    handleStarPacket(link: unknown, packet: unknown): Promise<void>;
  };
  session.snapshot = { ...guest.getSnapshot(), active: true, role: 'guest', localPeerId: 'g' };
  const link = { admission: 'accepted' };
  const member = { peerId: 'g', userId: 'guest', role: 'guest', permission: 'viewer' };
  await session.handleStarPacket(link, { type: 'WELCOME_MANIFEST', canvas, members: [member],
    totalTileCount: 0, hostPeerId: 'host', hostSeq: 0, roomTitle: 'Night', hasPassword: true });
  assert.equal(guest.getSnapshot().myPermission, 'viewer');
  assert.equal(guest.canPaintLayer('layer').ok, false);
  await session.handleStarPacket(link, { type: 'MEMBER_PERMISSION_UPDATE', peerId: 'g', userId: 'guest',
    permission: 'editor', members: [{ ...member, permission: 'editor' }] });
  assert.equal(guest.getSnapshot().myPermission, 'editor');
  await session.handleStarPacket(link, { type: 'HOST_KICKED', reason: 'kicked', message: 'Removed' });
  assert.equal(guest.getSnapshot().active, false);
  assert.equal(guest.getSnapshot().kickedReason?.reason, 'kicked');
  guest.clearKickedReason();
  assert.equal(guest.getSnapshot().kickedReason, null);
});

test('public HTTPS origins strip paths and reject unsafe lobby addresses', () => {
  assert.equal(normalizePublicHttpsOrigin('https://draw.example.com'), 'https://draw.example.com');
  assert.equal(normalizePublicHttpsOrigin('HTTPS://DRAW.EXAMPLE.COM:443/room'), 'https://draw.example.com');
  assert.equal(normalizePublicHttpsOrigin('https://draw.example.com:8443/'), 'https://draw.example.com:8443');
  for (const value of [
    null, 42, '', 'http://draw.example.com', 'https://localhost', 'https://127.0.0.1',
    'https://192.168.1.5', 'https://[::1]', 'https://server', 'https://draw.local',
    'https://draw.lan', 'https://draw.internal', 'https://draw.localdomain', 'https://draw.home.arpa',
    'https://user:pass@draw.example.com', 'https://@draw.example.com', ' https://draw.example.com',
    'https://draw.example.com/a b', 'https://draw.example.com/\n', 'https://draw.example.com/\\room',
    'https://draw.example.com?x', 'https://draw.example.com/#room',
  ]) assert.equal(normalizePublicHttpsOrigin(value), null, String(value));
});

test('stopping the built-in tunnel leaves external HTTPS listings published', async t => {
  const calls: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(new Request(url, init));
    return Response.json({ ok: true });
  });
  const publisher = tunnelLobbyPublisher;
  const externalUrl = 'https://draw.example.com:8443';
  const builtInCanvas = { ...canvas, id: 'canvas_2' };
  const params = { signalingUrl: signaling, onlineCount: 1, hostName: 'Host' };
  try {
    assert.ok(await publisher.publishRoom({ ...params, canvas, serverUrl: externalUrl, fromBuiltInTunnel: false }));
    assert.ok(await publisher.publishRoom({ ...params, canvas: builtInCanvas, serverUrl: tunnel.serverUrl, fromBuiltInTunnel: true }));
    assert.equal(publisher.getPublishedUrl(builtInCanvas.id), tunnel.serverUrl);
    await publisher.unpublishBuiltInTunnelRooms();
    assert.equal(publisher.getPublishedUrl(builtInCanvas.id), null);
    assert.equal(publisher.getPublishedUrl(canvas.id), externalUrl);
    assert.deepEqual(publisher.getSnapshot().publishedCanvasIds, [canvas.id]);
    assert.deepEqual(calls.map(r => r.method), ['POST', 'POST', 'DELETE']);
    assert.equal(calls[2].headers.get('X-Host-Peer-Id'), (await calls[1].json()).hostPeerId);
  } finally {
    await publisher.unpublishAll();
  }
});

test('publisher renews every 45 seconds and withdraws after pending metadata updates', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const calls: Request[] = [];
  let releaseUpdate!: () => void;
  const update = new Promise<void>(resolve => { releaseUpdate = resolve; });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(new Request(url, init));
    if (calls.length === 3) await update;
    return Response.json({ ok: true });
  });
  const publisher = tunnelLobbyPublisher;
  try {
    assert.ok(await publisher.publishRoom({ signalingUrl: signaling, serverUrl: tunnel.serverUrl, canvas, onlineCount: 0, hostName: 'Host' }));
    assert.deepEqual(publisher.getSnapshot().publishedCanvasIds, [canvas.id]);
    t.mock.timers.tick(45_000);
    await new Promise(resolve => setImmediate(resolve));
    publisher.updateRoomMeta(canvas.id, { onlineCount: 3 });
    const closing = publisher.unpublishAll();
    assert.equal(publisher.isPublished(canvas.id), false);
    assert.equal(calls.length, 3);
    releaseUpdate();
    await closing;
    t.mock.timers.tick(45_000);
    assert.deepEqual(calls.map(r => r.method), ['POST', 'POST', 'POST', 'DELETE']);
    const first = await calls[0].json();
    assert.equal(first.hasPassword, true);
    assert.equal((await calls[2].json()).onlineCount, 3);
    assert.equal(new URL(calls[3].url).searchParams.get('hostPeerId'), first.hostPeerId);
    assert.equal(calls[3].headers.get('X-Host-Peer-Id'), first.hostPeerId);
    assert.equal(publisher.isPublished(canvas.id), false);
  } finally {
    releaseUpdate();
    await publisher.unpublishAll();
  }
});
