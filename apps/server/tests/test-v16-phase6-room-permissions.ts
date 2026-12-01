import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import { tileSocketParser, type AuthResponse } from '@atelier/shared';

async function jsonReq<T = any>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function connectSocket(baseUrl: string, auth: { token?: string; guestName?: string }): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = io(baseUrl, {
      transports: ['websocket'],
      parser: tileSocketParser(socketParser) as any,
      auth,
      reconnection: false,
    });
    const timer = setTimeout(() => {
      s.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 5000);
    s.once('connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForEvent<T = any>(socket: Socket, event: string, predicate?: (payload: T) => boolean, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timeout waiting for socket event '${event}'`));
    }, timeoutMs);
    const onEvent = (payload: T) => {
      if (predicate && !predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, onEvent);
      resolve(payload);
    };
    socket.on(event, onEvent);
  });
}

async function run() {
  const ownDataDir = !process.env.DATA_DIR;
  const dataDir = process.env.DATA_DIR || mkdtempSync(join(tmpdir(), 'lumina-phase6-acl-'));
  process.env.DATA_DIR = dataDir;
  process.env.DATABASE_PATH = process.env.DATABASE_PATH || join(dataDir, 'test.db');
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

  const { buildApp } = await import('../src/app');
  const { getPublicShareCanvas } = await import('../src/services/share-preview.service');
  const app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const sockets: Socket[] = [];
  try {
    // 1. Login server admin and register accounts: Alice (owner), Bob (room admin), Charlie (editor), Dave (viewer), Eve (visitor), Frank (whitelist test)
    const adminLogin = await jsonReq<AuthResponse>(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    const register = async (username: string, displayName: string) => {
      const r = await jsonReq<AuthResponse>(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username, password: 'Password123!', displayName },
      });
      assert.equal(r.status, 201, `register ${username}`);
      return r.data;
    };

    const alice = await register('alice_owner', 'Alice Owner');
    const bob = await register('bob_admin', 'Bob Admin');
    const charlie = await register('charlie_ed', 'Charlie Editor');
    const dave = await register('dave_view', 'Dave Viewer');
    const eve = await register('eve_visit', 'Eve Visitor');
    const frank = await register('frank_wl', 'Frank Whitelist');

    // Connect observer socket (Bob) BEFORE Alice creates canvas to verify global canvas_created broadcast
    const bobSock = await connectSocket(baseUrl, { token: bob.token });
    sockets.push(bobSock);
    const createdEventPromise = waitForEvent<{ canvas: { id: string; title: string; ownerId: string } }>(
      bobSock,
      'canvas_created',
      (ev) => ev.canvas?.title === 'Alice Imported Studio'
    );

    // 2. Alice creates a canvas (same endpoint used by .lumina/.psd/.kra import) -> Alice automatically becomes owner
    const createRes = await jsonReq(baseUrl, '/api/canvases', {
      method: 'POST',
      token: alice.token,
      body: { title: 'Alice Imported Studio', width: 1024, height: 768 },
    });
    assert.equal(createRes.status, 201);
    const canvasId: string = createRes.data.canvas.id;
    assert.equal(createRes.data.canvas.ownerId, alice.user.id);
    assert.equal(createRes.data.myMembership.role, 'owner');
    assert.equal(createRes.data.canvas.accessMode, 'invite');

    const createdEv = await createdEventPromise;
    assert.equal(createdEv.canvas.id, canvasId);
    assert.equal(createdEv.canvas.ownerId, alice.user.id);
    assert.ok(getPublicShareCanvas(canvasId), 'Public invite room is eligible for share preview');

    // 3. Alice assigns Bob=admin, Charlie=editor, Dave=viewer
    const setRole = (actorToken: string, targetId: string, role: string) =>
      jsonReq(baseUrl, `/api/canvases/${canvasId}/members/${targetId}/role`, {
        method: 'PATCH',
        token: actorToken,
        body: { role },
      });

    assert.equal((await setRole(alice.token, bob.user.id, 'admin')).status, 200);
    assert.equal((await setRole(alice.token, charlie.user.id, 'editor')).status, 200);
    assert.equal((await setRole(alice.token, dave.user.id, 'viewer')).status, 200);

    // 4. Role hierarchy enforcement: Bob (room admin) & Charlie (editor) & Dave (viewer) CANNOT delete, change privacy, manage whitelist, or touch owner
    for (const [label, token] of [
      ['room admin Bob', bob.token],
      ['editor Charlie', charlie.token],
      ['viewer Dave', dave.token],
    ] as const) {
      const delRes = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, { method: 'DELETE', token });
      assert.equal(delRes.status, 403, `${label} must not delete canvas`);

      const passRes = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
        method: 'PATCH',
        token,
        body: { accessMode: 'password', roomPassword: 'hacked' },
      });
      assert.equal(passRes.status, 403, `${label} must not change accessMode/password`);

      const wlModeRes = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
        method: 'PATCH',
        token,
        body: { accessMode: 'whitelist' },
      });
      assert.equal(wlModeRes.status, 403, `${label} must not switch to whitelist`);

      const addWlRes = await jsonReq(baseUrl, `/api/canvases/${canvasId}/members`, {
        method: 'POST',
        token,
        body: { username: frank.user.username },
      });
      assert.equal(addWlRes.status, 403, `${label} must not add whitelist member`);

      const demoteOwnerRes = await setRole(token, alice.user.id, 'viewer');
      assert.equal(demoteOwnerRes.status, 403, `${label} must not modify owner role`);
    }

    // Room admin Bob cannot promote Charlie to admin, but CAN change Charlie to viewer
    assert.equal((await setRole(bob.token, charlie.user.id, 'admin')).status, 403);
    assert.equal((await setRole(bob.token, charlie.user.id, 'viewer')).status, 200);
    // Editor Charlie cannot change Dave's role
    assert.equal((await setRole(charlie.token, dave.user.id, 'editor')).status, 403);

    // 5. Public (invite) -> Password switch: Eve (public visitor) & Guest are currently in room; switching evicts them & hides preview
    const eveSock = await connectSocket(baseUrl, { token: eve.token });
    const guestSock = await connectSocket(baseUrl, { guestName: 'GuestOne' });
    sockets.push(eveSock, guestSock);

    const eveJoined = waitForEvent(eveSock, 'room_state', (s) => s.canvasId === canvasId);
    const guestJoined = waitForEvent(guestSock, 'room_state', (s) => s.canvasId === canvasId);
    eveSock.emit('join_canvas', { canvasId });
    guestSock.emit('join_canvas', { canvasId });
    await Promise.all([eveJoined, guestJoined]);

    const bobUpdatePass = waitForEvent(
      bobSock,
      'canvas_updated',
      (ev) => ev.canvasId === canvasId && ev.accessMode === 'password'
    );
    const eveEvictedPass = waitForEvent(eveSock, 'error', (e) => e.code === 'PASSWORD_REQUIRED');
    const guestEvictedPass = waitForEvent(guestSock, 'error', (e) => e.code === 'PASSWORD_REQUIRED');

    // Switching to password without providing a password fails with 400
    assert.equal(
      (await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
        method: 'PATCH',
        token: alice.token,
        body: { accessMode: 'password' },
      })).status,
      400
    );

    const toPass = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
      method: 'PATCH',
      token: alice.token,
      body: { accessMode: 'password', roomPassword: 'studio-pass-62' },
    });
    assert.equal(toPass.status, 200);
    assert.equal(toPass.data.canvas.accessMode, 'password');
    assert.equal(toPass.data.canvas.hasPassword, true);
    await Promise.all([bobUpdatePass, eveEvictedPass, guestEvictedPass]);
    assert.equal(getPublicShareCanvas(canvasId), null, 'Password room must hide share preview');

    // Eve without password gets 403 on layers; with wrong password gets 400 on /join; with right password succeeds
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: eve.token })).status, 403);
    assert.equal(
      (await jsonReq(baseUrl, '/api/canvases/join', {
        method: 'POST',
        token: eve.token,
        body: { canvasId, roomPassword: 'wrong-pass' },
      })).status,
      400
    );
    assert.equal(
      (await jsonReq(baseUrl, '/api/canvases/join', {
        method: 'POST',
        token: eve.token,
        body: { canvasId, roomPassword: 'studio-pass-62' },
      })).status,
      200
    );
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: eve.token })).status, 200);

    // 6. Password -> Whitelist switch: non-whitelisted Frank is blocked everywhere until added by owner, and evicted when removed
    const bobUpdateWl = waitForEvent(
      bobSock,
      'canvas_updated',
      (ev) => ev.canvasId === canvasId && ev.accessMode === 'whitelist'
    );
    const toWl = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
      method: 'PATCH',
      token: alice.token,
      body: { accessMode: 'whitelist' },
    });
    assert.equal(toWl.status, 200);
    assert.equal(toWl.data.canvas.accessMode, 'whitelist');
    assert.equal(toWl.data.canvas.hasPassword, false);
    await bobUpdateWl;
    assert.equal(getPublicShareCanvas(canvasId), null, 'Whitelist room must hide share preview');

    // Frank (not in whitelist) is denied on REST layers, /join, and Socket join_canvas
    const frankLayersBlocked = await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: frank.token });
    assert.equal(frankLayersBlocked.status, 403);
    assert.equal(frankLayersBlocked.data.code, 'WHITELIST_REQUIRED');

    const frankJoinBlocked = await jsonReq(baseUrl, '/api/canvases/join', {
      method: 'POST',
      token: frank.token,
      body: { canvasId },
    });
    assert.equal(frankJoinBlocked.status, 403);
    assert.equal(frankJoinBlocked.data.code, 'WHITELIST_REQUIRED');

    const frankSock = await connectSocket(baseUrl, { token: frank.token });
    sockets.push(frankSock);
    const frankSockBlocked = waitForEvent(frankSock, 'error', (e) => e.code === 'WHITELIST_REQUIRED');
    frankSock.emit('join_canvas', { canvasId });
    await frankSockBlocked;

    // Alice adds Frank to whitelist -> Frank can read layers and join socket room
    const addFrank = await jsonReq(baseUrl, `/api/canvases/${canvasId}/members`, {
      method: 'POST',
      token: alice.token,
      body: { username: frank.user.username, role: 'editor' },
    });
    assert.equal(addFrank.status, 201);
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: frank.token })).status, 200);
    const frankSockAllowed = waitForEvent(frankSock, 'room_state', (s) => s.canvasId === canvasId);
    frankSock.emit('join_canvas', { canvasId });
    await frankSockAllowed;

    // Alice removes Frank from whitelist -> Frank is evicted immediately and loses REST access
    const frankEvicted = waitForEvent(frankSock, 'error', (e) => e.code === 'WHITELIST_REQUIRED');
    const delFrank = await jsonReq(baseUrl, `/api/canvases/${canvasId}/members/${frank.user.id}`, {
      method: 'DELETE',
      token: alice.token,
    });
    assert.equal(delFrank.status, 200);
    await frankEvicted;
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: frank.token })).status, 403);

    // Server admin CAN still read layers and override whitelist room without being listed
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: adminToken })).status, 200);

    // 7. Whitelist -> Invite (public) switch: preview restores & Frank/Guest can join again
    const bobUpdatePublic = waitForEvent(
      bobSock,
      'canvas_updated',
      (ev) => ev.canvasId === canvasId && ev.accessMode === 'invite'
    );
    const toPublic = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, {
      method: 'PATCH',
      token: adminToken, // Server admin override works!
      body: { accessMode: 'invite' },
    });
    assert.equal(toPublic.status, 200);
    assert.equal(toPublic.data.canvas.accessMode, 'invite');
    await bobUpdatePublic;
    assert.ok(getPublicShareCanvas(canvasId), 'Switching back to invite restores share preview');
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}/layers`, { token: frank.token })).status, 200);

    // 8. Owner Alice deletes her canvas -> succeeds & broadcasts canvas_deleted
    const deletedEvent = waitForEvent(bobSock, 'canvas_deleted', (ev) => ev.canvasId === canvasId);
    const aliceDel = await jsonReq(baseUrl, `/api/canvases/${canvasId}`, { method: 'DELETE', token: alice.token });
    assert.equal(aliceDel.status, 200);
    await deletedEvent;
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvasId}`, { token: alice.token })).status, 404);

    // 9. Server admin override: Alice creates another canvas, server admin can delete it
    const createRes2 = await jsonReq(baseUrl, '/api/canvases', {
      method: 'POST',
      token: alice.token,
      body: { title: 'Alice Second Canvas', width: 512, height: 512 },
    });
    assert.equal(createRes2.status, 201);
    const canvas2Id = createRes2.data.canvas.id;
    const adminDel = await jsonReq(baseUrl, `/api/canvases/${canvas2Id}`, { method: 'DELETE', token: adminToken });
    assert.equal(adminDel.status, 200);
    assert.equal((await jsonReq(baseUrl, `/api/canvases/${canvas2Id}`, { token: adminToken })).status, 404);

    console.log('✅ v1.6 Phase 6.2 room permissions, public/private/whitelist switching & global broadcasts passed!');
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
    if (ownDataDir) {
      try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows SQLite lock */ }
    }
  }
}

run().catch((err) => {
  console.error('❌ test-v16-phase6-room-permissions failed:', err);
  process.exit(1);
});
