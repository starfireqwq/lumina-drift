import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createSocket } from 'node:dgram';
import { LanSignalingService } from '../electron/lanSignaling.ts';

const host = '127.0.0.1';
const options = { host, port: 0, enableDiscovery: false };
const meta = { roomCode: 'ABCDEF', title: '畫室', hostName: 'Alice', hasPassword: true };

function upgradeStatus(port: number, peerId: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request({ host, port, path: '/room/ABCDEF?peerId=' + peerId + '&role=guest',
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('upgrade', (_, socket) => { socket.destroy(); resolve(101); });
    req.on('error', reject);
    req.end();
  });
}

test('HTTP endpoints, empty room and port release', async t => {
  const service = new LanSignalingService(options);
  t.after(() => service.stop());
  const { port, primaryUrl } = await service.start(meta);
  assert.ok(port > 0 && port !== 3000);
  assert.equal(primaryUrl, 'http://' + host + ':' + port);
  for (const path of ['/health', '/lan-info']) {
    const res = await fetch(primaryUrl + path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { ok: true, room: meta,
      ...(path === '/health' ? { service: 'lumina-lan-signaling' } : { urls: [primaryUrl] }) });
  }
  assert.equal((await fetch(primaryUrl + '/anything', { method: 'OPTIONS' })).status, 204);
  assert.equal((await fetch(primaryUrl + '/health', { method: 'POST' })).status, 404);
  assert.equal((await fetch(primaryUrl + '/room/ABCDEF')).status, 404);
  assert.equal(await upgradeStatus(port, 'missing'), 404);
  await service.stop();
  assert.equal(service.getStatus().running, false);
  const rebound = new LanSignalingService({ ...options, port });
  t.after(() => rebound.stop());
  assert.equal((await rebound.start(meta)).port, port);
});

function connect(port: number, id: string, role = 'guest') {
  const ws = new WebSocket('ws://' + host + ':' + port + '/room/abcdef?peerId=' + id +
    '&role=' + role + '&name=' + id);
  const queue: string[] = [];
  const waits: Array<(value: string) => void> = [];
  ws.onmessage = event => {
    const resolve = waits.shift();
    if (resolve) resolve(event.data);
    else queue.push(event.data);
  };
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('WebSocket failed'));
  });
  const next = async () => {
    const raw = queue.shift() ?? await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No message for ' + id)), 3000);
      waits.push(value => { clearTimeout(timer); resolve(value); });
    });
    return JSON.parse(raw);
  };
  return { ws, opened, next };
}

test('native WebSocket signaling, limits and disconnects', async t => {
  const service = new LanSignalingService(options);
  t.after(() => service.stop());
  const { port } = await service.start(meta);
  const a = connect(port, 'Alice', 'host');
  await a.opened;
  const b = connect(port, 'Bob');
  await b.opened;
  const joined = (peerId: string, role = 'guest') =>
    ({ type: 'peer_joined', roomCode: 'ABCDEF', peerId, displayName: peerId, role });
  assert.deepEqual(await a.next(), joined('Bob'));
  assert.deepEqual(await b.next(), joined('Alice', 'host'));
  a.ws.send('{"type":"ping"}');
  assert.deepEqual(await a.next(), { type: 'pong' });
  for (const [sender, receiver, fromPeerId, toPeerId] of [
    [a, b, 'Alice', 'Bob'], [b, a, 'Bob', 'Alice'],
  ] as const) {
    const signal = { type: 'signal', toPeerId, fromPeerId: 'spoof', sdp: 'v=0\r\n' + '畫布'.repeat(100) };
    sender.ws.send(JSON.stringify(signal));
    assert.deepEqual(await receiver.next(), { ...signal, fromPeerId });
  }
  for (const payload of ['畫'.repeat(11000), 'x'.repeat(70000)]) {
    a.ws.send(payload);
    const error = await a.next();
    assert.equal(error.type, 'room_error');
    assert.equal(error.code, 'PAYLOAD_TOO_LARGE');
  }
  a.ws.send('{"type":"ping"}');
  assert.deepEqual(await a.next(), { type: 'pong' });
  for (let i = 0; i < 4; i++) {
    const id = 'extra' + i;
    await connect(port, id).opened;
    assert.deepEqual(await a.next(), joined(id));
  }
  assert.equal(await upgradeStatus(port, 'seventh'), 409);
  b.ws.close();
  assert.deepEqual(await a.next(), { type: 'peer_left', peerId: 'Bob' });
  const closed = new Promise<void>(resolve => { a.ws.onclose = () => resolve(); });
  await service.stop();
  await closed;
});

test('fragmented text with interleaved ping, split and coalesced frames', { timeout: 4000 }, async t => {
  const service = new LanSignalingService(options);
  t.after(() => service.stop());
  const { port } = await service.start(meta);
  const req = request({ host, port, path: '/room/ABCDEF?role=host&peerId=raw',
    headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
  const socket = await new Promise<import('node:http').IncomingMessage['socket']>((resolve, reject) => {
    req.on('error', reject);
    req.on('upgrade', (_, stream) => resolve(stream as import('node:http').IncomingMessage['socket']));
    req.end();
  });
  t.after(() => { socket.destroy(); });
  const masked = (first: number, text: string) => {
    const data = Buffer.from(text);
    const mask = Buffer.from([11, 22, 33, 44]);
    return Buffer.concat([Buffer.from([first, 128 | data.length]), mask,
      data.map((byte, i) => byte ^ mask[i % 4])]);
  };
  const first = masked(1, '{"type":');
  socket.write(first.subarray(0, 3));
  await new Promise(resolve => setTimeout(resolve, 20));
  socket.write(Buffer.concat([first.subarray(3), masked(137, 'hi'), masked(128, '"ping"}'),
    masked(138, ''), masked(129, '{"type":"ping"}')]));
  const pong = Buffer.from('\x81\x0f{"type":"pong"}', 'latin1');
  const expected = Buffer.concat([Buffer.from([138, 2, 104, 105]), pong, pong]);
  let received = Buffer.alloc(0);
  for await (const chunk of socket) {
    received = Buffer.concat([received, chunk]);
    if (received.length >= expected.length) break;
  }
  assert.deepEqual(received, expected);
});

test('occupied UDP port does not prevent TCP signaling', async t => {
  const busy = createSocket('udp4');
  await new Promise<void>(resolve => busy.bind(0, host, resolve));
  t.after(() => { busy.close(); });
  const service = new LanSignalingService({ host, discoveryPort: busy.address().port });
  t.after(() => service.stop());
  const { port } = await service.start(meta);
  const client = connect(port, 'Alice', 'host');
  await client.opened;
  client.ws.send('{"type":"ping"}');
  assert.deepEqual(await client.next(), { type: 'pong' });
});

test('UDP discovery, public metadata and shutdown during scan', async t => {
  const probe = createSocket('udp4');
  await new Promise<void>(resolve => probe.bind(0, host, resolve));
  const discoveryPort = probe.address().port;
  await new Promise<void>(resolve => probe.close(resolve));
  const service = new LanSignalingService({ host, discoveryPort });
  const guest = new LanSignalingService({ host, discoveryPort });
  t.after(async () => { await guest.stop(); await service.stop(); });
  const { primaryUrl } = await service.start(meta);
  service.updateRoom({ onlineCount: 2 });
  const rooms = await guest.discover(200);
  assert.equal(rooms.length, 1);
  assert.deepEqual(rooms[0], { ...meta, onlineCount: 2, maxMembers: 6, signalingUrl: primaryUrl,
    source: 'udp', discoveredAt: rooms[0].discoveredAt });
  const scanning = guest.discover(5000);
  await guest.stop();
  await scanning;
  await service.stop();
  assert.deepEqual(await guest.discover(100), []);
});
