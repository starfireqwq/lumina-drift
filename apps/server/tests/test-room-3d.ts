import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import { packPaint3D, paint3DKey, PAINT3D_MASK, tileSocketParser, unpackPaint3D, type Paint3DHead, type Room3DAnswer, type Room3DMessage } from '@atelier/shared';

/** 3D layers and paint on 3D objects in a server room: relayed, kept for those who come later, checked */
async function runTest() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Run with the isolated test runner');
  const app = await (await import('../src/app')).buildApp();
  const sockets: Socket[] = [];
  try {
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const api = async (token: string, method: string, url: string, body?: unknown) => {
      const response = await fetch(`${baseUrl}${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) } });
      return { status: response.status, data: await response.json() };
    };
    const register = async (username: string) => {
      const { data } = await api('', 'POST', '/api/auth/register', { username, password: 'password123', displayName: username });
      return { token: data.token as string, userId: data.user.id as string };
    };
    const alice = await register('alice_r3d'), bob = await register('bob_r3d'), carol = await register('carol_r3d');
    const canvasId = (await api(alice.token, 'POST', '/api/canvases', { title: 'Room3D', width: 800, height: 600 })).data.canvas.id as string;
    for (const who of [bob, carol]) assert.equal((await api(who.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(alice.token, 'PATCH', `/api/canvases/${canvasId}/members/${carol.userId}/role`, { role: 'viewer' })).status, 200);
    const layer = async (layerType: string) => (await api(alice.token, 'POST', `/api/canvases/${canvasId}/layers`, { name: layerType, layerType })).data.layer.id as string;
    const layer3d = await layer('scene3d'), raster = await layer('raster');

    const connect = async (token: string) => {
      const socket = io(baseUrl, { auth: { token, canvasId }, transports: ['websocket'], parser: tileSocketParser(socketParser) });
      sockets.push(socket);
      const got: Room3DMessage[] = [];
      socket.on('room_3d', (data: { canvasId: string; msg: Room3DMessage }) => { assert.equal(data.canvasId, canvasId); got.push(data.msg); });
      await new Promise((done) => socket.once('scene3d_state', done));
      const ask = (msg: unknown, id = canvasId) => socket.timeout(5000).emitWithAck('room_3d', { canvasId: id, msg }) as Promise<Room3DAnswer>;
      return { socket, got, ask };
    };
    const a = await connect(alice.token), b = await connect(bob.token), c = await connect(carol.token);
    const settle = () => new Promise((done) => setTimeout(done, 60));
    const no = async (answer: Promise<Room3DAnswer>, why: string, what: string) => assert.deepEqual(await answer, { ok: false, why }, what);

    assert.deepEqual(await a.ask({ t: 'hello' }), { ok: true, layers: {}, paints: [] });

    // 3D layers
    const scene = { objects: [{ id: 'cup', kind: 'prop' }], camera: { height: 2 } };
    assert.deepEqual(await a.ask({ t: 'layer', layerId: layer3d, scene }), { ok: true });
    await settle();
    assert.deepEqual(b.got, [{ t: 'layer', layerId: layer3d, scene }]);
    assert.equal(a.got.length, 0, 'the sender does not get it back');
    await no(b.ask({ t: 'layer', layerId: layer3d, scene }), 'denied', 'someone else\'s layer');
    await no(a.ask({ t: 'layer', layerId: raster, scene }), 'denied', 'not a 3D layer');
    await no(a.ask({ t: 'layer', layerId: layer3d, scene: { objects: [], pad: 'x'.repeat(300 * 1024) } }), 'denied', 'too big');
    await no(a.ask({ t: 'hello' }, 'another-room'), 'denied', 'a room one is not in');

    // Paint
    const head: Paint3DHead = { objId: 'cup', size: 1024, blank: false, fill: { albedo: [200, 200, 200, 255] } };
    const dot = (n: number) => new Uint8Array([n, n, n, 255]);
    const square = (id: number, n: number, mask = false) => packPaint3D([...(mask ? [[paint3DKey(id, PAINT3D_MASK), dot(9)] as [number, Uint8Array]] : []), [paint3DKey(id, 0), dot(n)]]);
    await no(a.ask({ t: 'paint', layerId: null, head, data: square(1, 1) }), 'whole', 'the room does not know this object');
    assert.deepEqual(await a.ask({ t: 'paint', layerId: null, head, whole: 'first', data: square(1, 1) }), { ok: true });
    await no(b.ask({ t: 'paint', layerId: null, head, whole: 'first', data: square(1, 2) }), 'exists', 'two people start on one object');
    assert.deepEqual(await b.ask({ t: 'paint', layerId: null, head: { ...head, fill: {} }, data: square(2, 3, true) }), { ok: true });
    await no(b.ask({ t: 'paint', layerId: null, head: { ...head, size: 2048 }, data: square(2, 3) }), 'whole', 'another size');
    await no(b.ask({ t: 'paint', layerId: null, head, data: packPaint3D([[paint3DKey(256, 0), dot(1)]]) }), 'denied', 'a square outside the texture');
    await no(c.ask({ t: 'paint', layerId: null, head, data: square(1, 9) }), 'denied', 'a viewer');
    await no(b.ask({ t: 'paint', layerId: layer3d, head, data: square(1, 9) }), 'denied', 'on someone else\'s 3D layer');
    await settle();
    const seen = c.got.filter((m) => m.t === 'paint');
    assert.equal(seen.length, 2, 'viewers see both');
    assert.equal(unpackPaint3D(new Uint8Array(seen[1].data), 1024)!.length, 2, 'the mask goes to those who are there');

    // Someone who comes later, also after everyone left
    for (const s of sockets) s.disconnect();
    await settle();
    const later = await connect(bob.token);
    const hello = await later.ask({ t: 'hello' });
    assert.deepEqual(hello, { ok: true, layers: { [layer3d]: scene }, paints: ['cup'] });
    const got = await later.ask({ t: 'get', objId: 'cup' });
    assert(got.ok && got.paint);
    assert.deepEqual(got.paint.head, head);
    const kept = unpackPaint3D(new Uint8Array(got.paint.data), 1024)!.map(([key, bytes]) => [key, bytes[0]]);
    assert.deepEqual(kept.sort((x, y) => x[0] - y[0]), [[paint3DKey(1, 0), 1], [paint3DKey(2, 0), 3]], 'the newest squares, without masks');
    assert.deepEqual(await later.ask({ t: 'get', objId: 'nothing' }), { ok: true, paint: null });

    // Too fast: told to wait, not dropped in silence
    const many = await Promise.all(Array.from({ length: 220 }, () => later.ask({ t: 'hello' })));
    assert.ok(many.some((x) => !x.ok && x.why === 'later'));
    assert.equal((await api(alice.token, 'DELETE', `/api/canvases/${canvasId}`)).status, 200);
    const { sqlite } = await import('../src/db');
    for (const table of ['canvas_3d', 'canvas_3d_squares']) assert.equal((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, `${table} goes with the canvas`);
    console.log('Room 3D: all checks passed');
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
  }
}

runTest().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
