import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as parser from 'socket.io-parser';
import { tileSocketParser, type RoomStatePacket, type LayerModel } from '@atelier/shared';
import { buildApp } from '../src/app';

function next(socket: Socket, event: string, matches: (data: any) => boolean = () => true): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error('Timed out waiting for ' + event));
    }, 5000);
    function receive(data: any) {
      if (!matches(data)) return;
      clearTimeout(timer);
      socket.off(event, receive);
      resolve(data);
    }
    socket.on(event, receive);
  });
}

async function run() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Use the isolated server test runner');
  const app = await buildApp();
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  const sockets: Socket[] = [];
  let token = '';
  async function api(path: string, body?: unknown) {
    const response = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    });
    const result: any = await response.json();
    assert.equal(response.status, body ? 201 : 200, result.error || path);
    return result;
  }
  async function join(authToken: string, canvasId: string, supportsRgba16f: boolean) {
    const socket = io(base, {
      auth: { token: authToken }, forceNew: true, autoConnect: false,
      transports: ['websocket'], parser: tileSocketParser(parser),
    });
    sockets.push(socket);
    const joined = next(socket, 'room_state', state => state.canvasId === canvasId);
    socket.connect();
    socket.emit('join_canvas', { canvasId, supportsRgba16f });
    const state: RoomStatePacket = await joined;
    assert.equal(state.members.find(m => m.socketId === socket.id)?.supportsRgba16f, supportsRgba16f);
    return { socket, state };
  }
  try {
    const register = (username: string) => api('auth/register', { username, displayName: username, password: 'password123' });
    const owner = await register('depthowner');
    const peer = await register('depthpeer');
    const viewer = await register('depthviewer');
    token = owner.token;
    const defaults = { width: 512, height: 512, visibility: 'public' };
    const high = await api('canvases', { ...defaults, title: 'Wide', colorDepth: 16, colorSpace: 'display-p3' });
    const standard = await api('canvases', { ...defaults, title: 'Standard' });
    for (const [created, depth, space] of [[high, 16, 'display-p3'], [standard, 8, 'srgb']] as const) {
      const stored = await api('canvases/' + created.canvas.id);
      for (const { canvas } of [created, stored]) {
        assert.deepEqual([canvas.colorDepth, canvas.colorSpace], [depth, space]);
      }
    }

    const canvasId = high.canvas.id;
    const layerId = high.layers.find((layer: LayerModel) => !layer.isLocked).id;
    const { socket: a } = await join(token, canvasId, true);
    const { socket: b, state } = await join(peer.token, canvasId, true);
    assert.equal(state.members.length, 2);
    assert.equal(state.colorDepth, 16);
    assert.equal(state.highColorDepthEditable, true);
    const peerId = state.members.find(m => m.socketId === b.id)!.userId;
    const peerLayer = (await api('canvases/' + canvasId)).layers.find((l: LayerModel) => l.ownerId === peerId && !l.isLocked);
    assert.ok(peerLayer);
    const stroke = { canvasId, layerId, opType: 'STROKE', payload: { points: [] } };
    const patch = { type: 'TILE_PATCH', canvasId, layerId: peerLayer.id, tiles: [
      { col: 0, row: 0, width: 1, height: 1, bitDepth: 16, compression: 'raw', data: Uint8Array.of(1, 2, 3, 4, 5, 6, 255, 255) },
    ] };
    const write = async () => {
      const broadcast = next(b, 'op_broadcast');
      a.emit('op_commit', stroke);
      assert.equal((await broadcast).opType, 'STROKE');
      const patched = next(a, 'op_broadcast', op => op.opType === 'TILE_PATCH');
      b.emit('tile_patch', patch);
      const tile = (await patched).payload.tiles[0];
      assert.equal(tile.bitDepth, 16);
      assert.deepEqual([...tile.data], [...patch.tiles[0].data]);
    };
    await write();
    const locked = next(a, 'room_state', s => s.members.length === 3);
    const { socket: c, state: blocked } = await join(viewer.token, canvasId, false);
    assert.equal(blocked.highColorDepthEditable, false);
    assert.equal((await locked).highColorDepthEditable, false);
    for (const opType of ['STROKE', 'ERASE', 'SMART_FILL', 'LASSO', 'FILTER']) {
      const rejected = next(a, 'op_rejected');
      a.emit('op_commit', { ...stroke, opType });
      const result = await rejected;
      assert.equal(result.type, 'OP_REJECTED');
      assert.match(result.reason, /RGBA16F/);
    }
    for (const socket of [b, c]) {
      const rejected = next(socket, 'op_rejected');
      socket.emit('tile_patch', patch);
      assert.match((await rejected).reason, /RGBA16F/);
    }
    const unlocked = next(a, 'room_state', s => s.members.length === 2);
    c.emit('leave_canvas', { canvasId });
    assert.equal((await unlocked).highColorDepthEditable, true);
    await write();

    const normal = await join(token, standard.canvas.id, false);
    assert.equal('colorDepth' in normal.state, false);
    assert.equal('highColorDepthEditable' in normal.state, false);
    const accepted = next(normal.socket, 'op_broadcast');
    normal.socket.emit('op_commit', {
      ...stroke, canvasId: standard.canvas.id, layerId: standard.layers.find((l: LayerModel) => !l.isLocked).id,
    });
    assert.equal((await accepted).opType, 'STROKE');
  } finally {
    for (const socket of sockets) socket.disconnect();
    await app.close();
  }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
