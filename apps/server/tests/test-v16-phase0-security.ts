import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { io, type Socket } from 'socket.io-client';
import type { Server as SocketIOServer } from 'socket.io';
import * as socketParser from 'socket.io-parser';
import { encodePacket, tileSocketParser, type AuthResponse } from '@atelier/shared';
import { isTrustedLocalOrAppOrigin, parseCorsAllowlist } from '../src/utils/cors';
import { SlidingWindowRateLimiter, TokenBucketRateLimiter } from '../src/utils/rate-limiter';

const EXTERNAL_ORIGIN = 'https://evil.example';
const ANDROID_ORIGIN = 'https://appassets.androidplatform.net';
const ALLOWED_ORIGIN = 'https://trusted.example';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN2YAAAAASUVORK5CYII=';
const PASSWORD = 'test-password';
const ROOM_PASSWORD = 'test-room-password';
const DAY_MS = 24 * 60 * 60_000;

function testUtilities() {
  assert.deepEqual(parseCorsAllowlist(' https://first.example, , https://second.example '), {
    isWildcard: false, origins: new Set(['https://first.example', 'https://second.example']),
  });
  assert.equal(parseCorsAllowlist('*, https://first.example').isWildcard, true);
  for (const origin of [
    ANDROID_ORIGIN, 'capacitor://localhost', 'http://localhost:3000', 'https://127.0.0.1', 'https://[::1]:8443',
    'http://10.20.30.40', 'https://172.16.0.1', 'https://172.31.0.1', 'http://192.168.1.20',
    'http://100.64.0.1', 'https://100.127.0.1',
  ]) assert.equal(isTrustedLocalOrAppOrigin(origin), true, origin);
  for (const origin of [
    EXTERNAL_ORIGIN, 'null', 'http://localhost.example', 'https://localhost@evil.example',
    'https://localhost/path', 'https://localhost\n', 'http://127.0.0.2', 'https://172.15.0.1', 'https://172.32.0.1',
    'http://100.63.0.1', 'http://100.128.0.1', 'http://192.168.0.256', 'http://localhost:99999',
  ]) assert.equal(isTrustedLocalOrAppOrigin(origin), false, origin);

  const window = new SlidingWindowRateLimiter({ windowMs: 2000, max: 2, maxKeys: 2 });
  assert.equal(window.check('a', 0).remaining, 2);
  assert.equal(window.check('a', 0).remaining, 2);
  assert.deepEqual(window.record('a', 0), { allowed: true, remaining: 1, retryAfterSeconds: 0 });
  assert.deepEqual(window.consume('a', 500), { allowed: true, remaining: 0, retryAfterSeconds: 0 });
  assert.deepEqual(window.consume('a', 600), { allowed: false, remaining: 0, retryAfterSeconds: 2 });
  assert.equal(window.consume('a', 2000).allowed, true);
  assert.equal(window.check('a', 2500).remaining, 1);
  window.clear('a');
  assert.equal(window.check('a', 2500).remaining, 2);
  for (const key of ['a', 'b', 'c']) window.consume(key, 2500);
  assert.equal(window.check('a', 2500).remaining, 2);
  assert.equal(window.check('b', 2500).remaining, 1);
  window.reset();
  assert.equal(window.check('b', 2500).remaining, 2);

  const bucket = new TokenBucketRateLimiter({ capacity: 120, refillPerSecond: 120 });
  for (let i = 0; i < 120; i++) assert.equal(bucket.consume(1, 0), true);
  assert.equal(bucket.consume(1, 0), false);
  assert.equal(bucket.consume(1, 8), false);
  assert.equal(bucket.consume(1, 9), true);
  assert.equal(bucket.consume(120, 2000), true);
  assert.equal(bucket.consume(1, 2000), false);
}

function assertRateLimited(response: { statusCode: number; headers: { [key: string]: unknown } }) {
  assert.equal(response.statusCode, 429);
  assert.ok(Number(response.headers['retry-after']) >= 1);
}

async function assertCors(app: FastifyInstance, origin: string | undefined, allowed: string | undefined, credentials: boolean) {
  const response = await app.inject({
    method: origin ? 'OPTIONS' : 'GET', url: '/health',
    headers: {
      ...(origin ? { origin } : {}),
      'access-control-request-method': 'GET', 'access-control-request-private-network': 'true',
    },
  });
  if (allowed) assert.equal(response.statusCode, 204);
  assert.equal(response.headers['access-control-allow-origin'], allowed);
  assert.equal(response.headers['access-control-allow-credentials'], credentials ? 'true' : undefined);
  assert.equal(response.headers['access-control-allow-private-network'], credentials ? 'true' : undefined);
}

async function assertSocketCors(base: string, origin: string, allowed: string | null, credentials: boolean) {
  const response = await fetch(`${base}/socket.io/?EIO=4&transport=polling`, {
    method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' },
  });
  if (allowed) assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), allowed);
  assert.equal(response.headers.get('access-control-allow-credentials'), credentials ? 'true' : null);
  await response.arrayBuffer();
  const socket = io(base, {
    transports: ['websocket'], extraHeaders: { origin }, timeout: 5000, reconnection: false, autoConnect: false,
  });
  try {
    const connected = await new Promise<boolean>((resolve) => {
      socket.once('connect', () => resolve(true));
      socket.once('connect_error', () => resolve(false));
      socket.connect();
    });
    assert.equal(connected, allowed !== null);
  } finally {
    socket.disconnect();
  }
}

async function testHttpLimits(app: FastifyInstance, member: AuthResponse) {
  const post = (route: string, payload: object, remoteAddress: string) =>
    app.inject({ method: 'POST', url: `/api/auth/${route}`, payload, remoteAddress });

  for (let i = 0; i < 10; i++) {
    const response = await post('login', { username: ' AbsentUser ', password: 'wrong' }, '192.0.2.10');
    assert.equal(response.statusCode, 401);
  }
  assertRateLimited(await app.inject({
    method: 'POST', url: '/api/auth/login', remoteAddress: '192.0.2.10',
    headers: { 'X-Forwarded-For': '198.51.100.6' },
    payload: { username: 'absentuser', password: 'wrong' },
  }));
  assert.equal((await post('login', { username: 'absentuser', password: 'wrong' }, '192.0.2.11')).statusCode, 401);

  const username = member.user.username;
  for (let i = 0; i < 9; i++) {
    assert.equal((await post('login', { username, password: 'wrong' }, '192.0.2.12')).statusCode, 401);
  }
  assert.equal((await post('login', { username, password: PASSWORD }, '192.0.2.12')).statusCode, 200);
  const parallel = await Promise.all(Array.from({ length: 11 }, () =>
    post('login', { username, password: 'wrong' }, '192.0.2.12')));
  assert.equal(parallel.filter((response) => response.statusCode === 401).length, 10);
  const limited = parallel.filter((response) => response.statusCode === 429);
  assert.equal(limited.length, 1);
  assertRateLimited(limited[0]);

  for (let i = 0; i < 10; i++) {
    assert.equal((await post('register', { username: `register-${i}`, password: PASSWORD }, '192.0.2.13')).statusCode, 201);
  }
  assertRateLimited(await post('register', { username: 'one-more', password: PASSWORD }, '192.0.2.13'));
  for (let i = 0; i < 15; i++) assert.equal((await post('guest', {}, '192.0.2.13')).statusCode, 201);
  assertRateLimited(await post('guest', {}, '192.0.2.13'));
}

async function createCanvas(app: FastifyInstance, token: string, roomPassword?: string) {
  const response = await app.inject({
    method: 'POST', url: '/api/canvases', headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Security test canvas', width: 320, height: 240, roomPassword },
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<{ canvas: { id: string; inviteCode: string } }>().canvas;
}

async function testRoomPasswordLimits(app: FastifyInstance, token: string, canvas: { id: string; inviteCode: string }) {
  const remoteAddress = '192.0.2.20';
  const room = `/api/canvases/${canvas.id}`;
  const read = (path: string, password?: string, ip = remoteAddress) => app.inject({
    url: `${room}${path}`, remoteAddress: ip, headers: password ? { 'X-Room-Password': password } : {},
  });
  const tryJoin = (roomPassword: string, ip = remoteAddress) => app.inject({
    method: 'POST', url: '/api/canvases/join', remoteAddress: ip,
    headers: { authorization: `Bearer ${token}` }, payload: { inviteCode: canvas.inviteCode, roomPassword },
  });

  const metadata = await read('');
  assert.equal(metadata.statusCode, 200);
  assert.deepEqual(metadata.json().layers, []);
  assert.equal((await read('/layers')).statusCode, 403);
  for (let i = 0; i < 11; i++) assert.equal((await read('/layers', 'wrong')).statusCode, 403);
  assert.equal((await read('/layers', ROOM_PASSWORD)).statusCode, 200);
  for (let i = 0; i < 11; i++) assert.equal((await tryJoin('wrong')).statusCode, 400);
  assert.equal((await read('/layers', 'wrong')).statusCode, 403);
  assertRateLimited(await tryJoin(ROOM_PASSWORD));
  for (const path of ['', '/layers', '/snapshot', '/ops', '/members', '/collab-state']) {
    assertRateLimited(await read(path, ROOM_PASSWORD));
  }
  assertRateLimited(await app.inject({
    url: `${room}/folder-access`, remoteAddress,
    headers: { authorization: `Bearer ${token}`, 'X-Room-Password': ROOM_PASSWORD },
  }));
  assert.equal((await tryJoin(ROOM_PASSWORD, '192.0.2.21')).statusCode, 200);
}

async function testProfileAndRefresh(app: FastifyInstance, member: AuthResponse) {
  const { db } = await import('../src/db');
  const { users } = await import('../src/db/schema');
  const { eq } = await import('drizzle-orm');
  const { sanitizeDisplayName, validateAvatarUrl } = await import('../src/services/auth.service');
  const headers = { authorization: `Bearer ${member.token}` };
  const profile = (payload: object) => app.inject({ method: 'PATCH', url: '/api/auth/profile', headers, payload });
  const refresh = (token = member.token) => app.inject({
    method: 'POST', url: '/api/auth/refresh', headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(sanitizeDisplayName('  A\u0000lice\u0085  '), 'Alice');
  assert.equal(sanitizeDisplayName('😀'.repeat(40)).length, 80);
  assert.equal(validateAvatarUrl(''), null);
  assert.throws(() => validateAvatarUrl(10 as unknown as string));
  for (const displayName of ['x'.repeat(41), '\u0000\u001f\u007f\u009f', '  ']) {
    assert.equal((await profile({ displayName })).statusCode, 400);
    assert.equal((await app.inject({
      method: 'POST', url: '/api/auth/guest', payload: { displayName },
    })).statusCode, 400);
    assert.equal((await app.inject({
      method: 'POST', url: '/api/auth/register', payload: { username: 'invalid-name', password: PASSWORD, displayName },
    })).statusCode, 400);
  }
  for (const avatarUrl of [
    'data:image/svg+xml;base64,AAAA', 'javascript:alert(1)', 'http://example.com/avatar.png',
    'data:text/html;base64,AAAA', 'https://example.com/a b.png', 'https://example.com/a\u0085.png',
    'data:image/png;base64,A', `data:image/png;base64,${'A'.repeat(256 * 1024)}`,
  ]) assert.equal((await profile({ avatarUrl })).statusCode, 400, avatarUrl.slice(0, 80));
  for (const avatarUrl of ['https://example.com/avatar.png', PNG, null]) {
    const response = await profile({ displayName: '  Fresh\u007f Name ', avatarUrl });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json<AuthResponse>().user.displayName, 'Fresh Name');
    assert.equal(response.json<AuthResponse>().user.avatarUrl, avatarUrl);
  }

  const original = app.jwt.verify<{ iat: number; exp: number }>(member.token);
  assert.equal(original.exp - original.iat, 30 * DAY_MS / 1000);
  const shortExpiry = Math.floor(Date.now() / 1000) + 60;
  const shortToken = app.jwt.sign({ id: member.user.id, exp: shortExpiry });
  const refreshed = await refresh(shortToken);
  assert.equal(refreshed.statusCode, 200);
  const { token, user } = refreshed.json<AuthResponse>();
  assert.notEqual(token, shortToken);
  assert.equal(user.displayName, 'Fresh Name');
  const claims = app.jwt.verify<{ iat: number; exp: number }>(token);
  assert.equal(claims.exp - claims.iat, 30 * DAY_MS / 1000);
  assert.ok(claims.exp > shortExpiry);
  assert.equal((await app.inject({
    url: '/api/auth/me', headers: { authorization: `Bearer ${token}` },
  })).statusCode, 200);
  const expiredToken = app.jwt.sign({ id: user.id, exp: Math.floor(Date.now() / 1000) - 60 });
  assert.equal((await refresh(expiredToken)).statusCode, 401);
  db.update(users).set({ isActive: 0 }).where(eq(users.id, user.id)).run();
  assert.equal((await refresh()).statusCode, 401);
}

async function testGuestCleanup(ownerId: string) {
  const { db } = await import('../src/db');
  const { users } = await import('../src/db/schema');
  const { inArray } = await import('drizzle-orm');
  const { cleanupExpiredGuests, findUserById, registerGuestUser } = await import('../src/services/auth.service');
  const { createCanvas, joinCanvas } = await import('../src/services/canvas.service');

  const abandoned = await registerGuestUser();
  const owner = await registerGuestUser();
  const member = await registerGuestUser();
  const recent = await registerGuestUser();
  await createCanvas(owner.id, { title: 'Owned by an expired guest', width: 320, height: 240 });
  const canvas = await createCanvas(ownerId, { title: 'Expired guest membership', width: 320, height: 240 });
  await joinCanvas(canvas.id, member.id);
  db.update(users).set({ updatedAt: Date.now() - 25 * 60 * 60_000 })
    .where(inArray(users.id, [abandoned.id, owner.id, member.id, ownerId])).run();

  assert.equal(cleanupExpiredGuests(), 1);
  assert.equal(findUserById(abandoned.id), null);
  for (const id of [owner.id, member.id, recent.id, ownerId]) assert.ok(findUserById(id), id);
  assert.equal(cleanupExpiredGuests(), 0);
}

async function testSocketLimits(app: FastifyInstance, base: string, canvasId: string) {
  const { io: server } = app.roomManager as unknown as { io: SocketIOServer };
  assert.equal(server.engine.opts.maxHttpBufferSize, 32 * 1024 * 1024);
  const sockets: Socket[] = [];
  const connect = () => new Promise<Socket>((resolve, reject) => {
    const socket = io(base, { transports: ['websocket'], parser: tileSocketParser(socketParser), timeout: 5000, reconnection: false });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
  const flush = (socket: Socket) => socket.timeout(5000).emitWithAck('time_sync', {});
  try {
    const guest = await connect();
    const errors: Array<{ code: string; retryAfterSeconds?: number }> = [];
    guest.on('error', (error) => errors.push(error));
    guest.emit('binary_packet', 'not binary');
    guest.emit('binary_packet', Buffer.alloc(256 * 1024 + 1));
    await flush(guest);
    assert.deepEqual(errors.splice(0).map(({ code }) => code), ['INVALID_PACKET', 'PACKET_TOO_LARGE']);

    const missing = 'missing-canvas';
    const binaryJoin = (id: string) => encodePacket({ type: 'JOIN_CANVAS', canvasId: id });
    for (let i = 0; i < 19; i++) guest.emit('join_canvas', { canvasId: missing });
    guest.emit('binary_packet', binaryJoin(missing));
    guest.emit('join_canvas', { canvasId });
    guest.emit('binary_packet', binaryJoin(canvasId));
    await flush(guest);
    assert.equal(errors.filter(({ code }) => code === 'CANVAS_NOT_FOUND').length, 20);
    const joinErrors = errors.splice(0).filter(({ code }) => code === 'RATE_LIMITED');
    assert.equal(joinErrors.length, 2);
    assert.ok(joinErrors.every(({ retryAfterSeconds }) => Number(retryAfterSeconds) >= 1));
    assert.ok(!server.sockets.adapter.rooms.get(`canvas_${canvasId}`)?.has(guest.id!));

    const secondGuest = await connect();
    secondGuest.emit('join_canvas', { canvasId });
    await flush(secondGuest);
    assert.ok(server.sockets.adapter.rooms.get(`canvas_${canvasId}`)?.has(secondGuest.id!));

    const binaryLeave = encodePacket({ type: 'LEAVE_CANVAS', canvasId: missing });
    for (let i = 0; i < 300; i++) guest.emit('binary_packet', binaryLeave);
    await flush(guest);
    assert.deepEqual(errors.map(({ code }) => code), ['RATE_LIMITED']);
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

async function main() {
  testUtilities();
  const dataDir = mkdtempSync(join(tmpdir(), 'lumina-v16-security-'));
  Object.assign(process.env, {
    DATA_DIR: dataDir, DATABASE_PATH: join(dataDir, 'test.db'), PORT: '0',
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: PASSWORD, JWT_SECRET: randomUUID(),
    JWT_EXPIRES_IN: '', CORS_ORIGIN: '*', TRUST_PROXY: 'loopback',
  });
  const apps: FastifyInstance[] = [];
  try {
    const { buildApp } = await import('../src/app');
    const app = await buildApp();
    apps.push(app);
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    await assertCors(app, EXTERNAL_ORIGIN, '*', false);
    await assertCors(app, ANDROID_ORIGIN, ANDROID_ORIGIN, true);
    await assertCors(app, undefined, undefined, false);
    assert.equal((await app.inject({ url: '/health', headers: { origin: ANDROID_ORIGIN } }))
      .headers['access-control-allow-private-network'], undefined);
    await assertSocketCors(base, EXTERNAL_ORIGIN, '*', false);
    await assertSocketCors(base, ANDROID_ORIGIN, ANDROID_ORIGIN, true);

    async function register(username: string) {
      const response = await app.inject({
        method: 'POST', url: '/api/auth/register', payload: { username, password: PASSWORD },
      });
      assert.equal(response.statusCode, 201, response.body);
      return response.json<AuthResponse>();
    }
    const owner = await register('owner');
    const member = await register('member');
    await testHttpLimits(app, member);
    const locked = await createCanvas(app, owner.token, ROOM_PASSWORD);
    await testRoomPasswordLimits(app, member.token, locked);

    process.env.CORS_ORIGIN = `${ALLOWED_ORIGIN}, https://also-trusted.example`;
    process.env.JWT_EXPIRES_IN = '2h';
    const strictApp = await buildApp();
    apps.push(strictApp);
    const strictBase = await strictApp.listen({ host: '127.0.0.1', port: 0 });
    await assertCors(strictApp, ALLOWED_ORIGIN, ALLOWED_ORIGIN, true);
    await assertCors(strictApp, EXTERNAL_ORIGIN, undefined, false);
    await assertSocketCors(strictBase, ALLOWED_ORIGIN, ALLOWED_ORIGIN, true);
    await assertSocketCors(strictBase, EXTERNAL_ORIGIN, null, false);
    const headers = { 'X-Room-Password': ROOM_PASSWORD };
    assert.equal((await strictApp.inject({
      url: `/api/canvases/${locked.id}/layers`, headers, remoteAddress: '192.0.2.20',
    })).statusCode, 200);
    const login = await strictApp.inject({
      method: 'POST', url: '/api/auth/login', remoteAddress: '192.0.2.12',
      payload: { username: member.user.username, password: PASSWORD },
    });
    assert.equal(login.statusCode, 200);
    const claims = strictApp.jwt.verify<{ iat: number; exp: number }>(login.json<AuthResponse>().token);
    assert.equal(claims.exp - claims.iat, 7200);

    await testProfileAndRefresh(app, member);
    await testGuestCleanup(owner.user.id);
    await testSocketLimits(app, base, (await createCanvas(app, owner.token)).id);
  } finally {
    await Promise.all(apps.map((app) => app.close()));
    try {
      const { sqlite } = await import('../src/db');
      sqlite.close();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
  console.log('v1.6 Phase 0 security checks passed');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
