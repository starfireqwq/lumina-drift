import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import { tileSocketParser } from '@atelier/shared';

function nextEvent<T>(socket: Socket, event: string, predicate?: (data: T) => boolean, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const receive = (data: T) => {
      if (predicate && !predicate(data)) return;
      clearTimeout(timeout);
      socket.off(event, receive);
      resolve(data);
    };
    const timeout = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error(`Timed out waiting for ${event}`));
    }, ms);
    socket.on(event, receive);
  });
}

/** Resolves true if `event` arrives within `ms` */
function arrives(socket: Socket, event: string, predicate: (data: any) => boolean, ms = 700): Promise<boolean> {
  return nextEvent(socket, event, predicate, ms).then(() => true, () => false);
}

async function runTest() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Run with the isolated test runner');
  const app = await (await import('../src/app')).buildApp();
  const sockets: Socket[] = [];
  try {
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const api = async (token: string, method: string, url: string, body?: unknown) => {
      const headers = new Headers();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      const response = await fetch(`${baseUrl}${url}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: response.status, data: await response.json() };
    };
    const register = async (username: string) => {
      const result = await api('', 'POST', '/api/auth/register', { username, password: 'password123', displayName: username });
      assert.equal(result.status, 201);
      return { token: result.data.token as string, userId: result.data.user.id as string };
    };
    const alice = await register('alice_s3d');
    const bob = await register('bob_s3d');
    const carol = await register('carol_s3d'); // viewer
    const canvasRes = await api(alice.token, 'POST', '/api/canvases', { title: 'Scene3DRoom', width: 800, height: 600 });
    assert.equal(canvasRes.status, 201);
    const canvasId = canvasRes.data.canvas.id as string;
    assert.equal((await api(bob.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(carol.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(alice.token, 'PATCH', `/api/canvases/${canvasId}/members/${carol.userId}/role`, { role: 'viewer' })).status, 200);

    const connect = async (token: string) => {
      const socket = io(baseUrl, { auth: { token, canvasId }, transports: ['websocket'], parser: tileSocketParser(socketParser) });
      sockets.push(socket);
      const scenePromise = nextEvent<{ canvasId: string; scene: unknown }>(socket, 'scene3d_state');
      await nextEvent(socket, 'connect');
      const first = await scenePromise;
      return { socket, first };
    };
    // 1. An empty room answers the joiner with no scene (the joiner's own scene seeds it)
    const a = await connect(alice.token);
    assert.equal(a.first.canvasId, canvasId);
    assert.equal(a.first.scene, null);
    const sockAlice = a.socket;
    const b = await connect(bob.token);
    const sockBob = b.socket;
    const c = await connect(carol.token);
    const sockCarol = c.socket;

    // 2. A shared scene reaches the others (not the sender) and late joiners get it on joining
    const scene = { objects: [{ id: 'm1', kind: 'mannequin', position: [0, 0, -4] }], camera: { x: 0, z: 0, height: 1.5 }, light: {} };
    const toBob = nextEvent<{ canvasId: string; scene: any }>(sockBob, 'scene3d_state');
    const echo = arrives(sockAlice, 'scene3d_state', () => true);
    sockAlice.emit('scene3d_update', { canvasId, scene });
    const got = await toBob;
    assert.equal(got.canvasId, canvasId);
    assert.deepEqual(got.scene, scene);
    assert.equal(await echo, false, 'the sender does not get its own change back');
    const d = await connect(bob.token);
    assert.deepEqual(d.first.scene, scene);
    d.socket.disconnect();

    // 3. A viewer cannot change the shared scene
    const viewerTry = arrives(sockBob, 'scene3d_state', () => true);
    sockCarol.emit('scene3d_update', { canvasId, scene: { objects: [] } });
    assert.equal(await viewerTry, false, 'a viewer change is dropped');

    // 4. Bad or oversized scenes are dropped
    const bad = arrives(sockAlice, 'scene3d_state', () => true);
    sockBob.emit('scene3d_update', { canvasId, scene: [1, 2] });
    sockBob.emit('scene3d_update', { canvasId, scene: { objects: 'x' } });
    sockBob.emit('scene3d_update', { canvasId, scene: { objects: [], pad: 'x'.repeat(300 * 1024) } });
    sockBob.emit('scene3d_update', { canvasId: 'not-my-room', scene: { objects: [] } });
    assert.equal(await bad, false, 'invalid scenes are not relayed');

    // 5. Bob's newer scene replaces Alice's for the room (last writer wins)
    const scene2 = { objects: [{ id: 'p1', kind: 'prop', prop: 'table' }], camera: {}, light: {} };
    const toAlice = nextEvent<{ scene: any }>(sockAlice, 'scene3d_state');
    sockBob.emit('scene3d_update', { canvasId, scene: scene2 });
    assert.deepEqual((await toAlice).scene, scene2);
    const e = await connect(carol.token);
    assert.deepEqual(e.first.scene, scene2);

    console.log('Scene3D room sync: all checks passed');
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
  }
}

runTest().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
