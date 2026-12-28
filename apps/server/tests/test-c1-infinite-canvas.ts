import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as parser from 'socket.io-parser';
import { decompressTileBuffer, tileSocketParser, type TileData } from '@atelier/shared';
import { buildApp } from '../src/app';
import { autoCreateCheckpoint, getLatestSnapshot } from '../src/services/snapshot.service';

function next(socket: Socket, event: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + event)), 5000);
    socket.once(event, data => { clearTimeout(timer); resolve(data); });
  });
}

const pixel = (col: number, row: number) => ({
  col, row, width: 1, height: 1, compression: 'raw', data: Uint8Array.of(10, 20, 30, 255),
});
const restTile = (col: number, row: number) => {
  const tile = pixel(col, row);
  return { ...tile, data: Buffer.from(tile.data).toString('base64') };
};
const coords = (tiles: TileData[]) => tiles.map(t => [t.col, t.row]).sort((a, b) => a[0] - b[0]);

async function run() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Use the isolated server test runner');
  const app = await buildApp();
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  let socket: Socket | undefined;
  let token = '';
  async function api(path: string, body?: unknown, status = body ? 201 : 200) {
    const response = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    });
    const result: any = await response.json();
    assert.equal(response.status, status, result.error || path);
    return result;
  }
  try {
    token = (await api('auth/register', { username: 'c1tester', displayName: 'C1', password: 'password123' })).token;
    for (const height of [2048, 32768]) {
      const { canvas } = await api('canvases', { title: '32K', width: 32768, height });
      assert.deepEqual([canvas.width, canvas.height, canvas.canvasMode], [32768, height, 'fixed']);
    }
    await api('canvases', { title: 'oversize', width: 32769, height: 2048 }, 400);
    await api('canvases', { title: 'oversize', width: 2048, height: 32769 }, 400);
    const { canvas, layers } = await api('canvases', { title: 'C1', width: 512, height: 512, canvasMode: 'infinite' });
    assert.equal(canvas.canvasMode, 'infinite');
    const canvasId = canvas.id;
    const layerId = layers.find((l: any) => !l.isLocked).id;
    const path = 'canvases/' + canvasId;
    const endpoint = path + '/layers/' + layerId + '/tiles';
    await api(endpoint, { tiles: [restTile(-10, -5), restTile(1, 1)] });
    await api(endpoint, { tiles: [restTile(-4097, 0)] }, 400);

    socket = io(base, { auth: { token, canvasId }, transports: ['websocket'], parser: tileSocketParser(parser), autoConnect: false });
    const joined = next(socket, 'room_state');
    socket.connect();
    await joined;
    const patch = { type: 'TILE_PATCH', canvasId, layerId, tiles: [pixel(-1, 3), pixel(4, -2)] };
    const broadcast = next(socket, 'op_broadcast');
    socket.emit('tile_patch', patch);
    assert.deepEqual(coords((await broadcast).payload.tiles), [[-1, 3], [4, -2]]);
    const rejected = next(socket, 'op_rejected');
    socket.emit('tile_patch', { ...patch, tiles: [pixel(0, 4096)] });
    assert.equal((await rejected).layerId, layerId);

    const expected = [[-10, -5], [-1, 3], [1, 1], [4, -2]];
    const { ops } = await api(path + '/ops');
    assert.deepEqual(coords(ops.flatMap((op: any) => op.payload.tiles)), expected);
    assert.ok(autoCreateCheckpoint(canvasId));
    const snapshotTiles = async () => (await api(path + '/snapshot')).bundle.layers.find((l: any) => l.layerId === layerId).tiles;
    assert.deepEqual(coords(await snapshotTiles()), expected);

    const resized = next(socket, 'canvas_resized');
    const result = await api(path + '/resize', {
      width: 4096, height: 2560, offsetX: 2560, offsetY: 1280, convertToFixed: true,
    }, 200);
    assert.equal(result.canvas.canvasMode, 'fixed');
    assert.equal((await resized).canvasMode, 'fixed');
    assert.equal((await api(path)).canvas.canvasMode, 'fixed');
    assert.deepEqual(coords(await snapshotTiles()), [[0, 0], [9, 8], [11, 6], [14, 3]]);
    const first = getLatestSnapshot(canvasId)!.bundle.layers.find(l => l.layerId === layerId)!.tiles.find(t => t.col === 0)!;
    const raw = decompressTileBuffer(first.data as Uint8Array, first.compression, first.width * first.height * 4);
    assert.deepEqual([...raw.subarray(0, 4)], [10, 20, 30, 255]);
    await api(endpoint, { tiles: [restTile(-1, 0)] }, 400);
    const fixedRejected = next(socket, 'op_rejected');
    socket.emit('tile_patch', patch);
    assert.equal((await fixedRejected).layerId, layerId);

    // No shrink or offset to trigger a resize: conversion itself must still clip.
    const other = await api('canvases', { title: 'Clip', width: 512, height: 512, canvasMode: 'infinite' });
    const clipPath = 'canvases/' + other.canvas.id;
    const writable = other.layers.find((l: any) => !l.isLocked);
    await api(clipPath + '/layers/' + writable.id + '/tiles', { tiles: [restTile(-1, 0), restTile(0, 0)] });
    const clipped = await api(clipPath + '/resize', { width: 512, height: 512, convertToFixed: true }, 200);
    assert.equal(clipped.canvas.canvasMode, 'fixed');
    assert.deepEqual(coords((await api(clipPath + '/snapshot')).bundle.layers.flatMap((l: any) => l.tiles)), [[0, 0]]);
  } finally {
    socket?.disconnect();
    await app.close();
  }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
