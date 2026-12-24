import assert from 'node:assert/strict';
import { packTileBases, tileToRgba, type OpRejectedPacket, type TileData, type UserPayload } from '@atelier/shared';
import { buildApp } from '../src/app';

/** Two painters edit the same tile before either sees the other's edit: the stored canvas keeps both */
const tile = (data: Uint8Array): TileData => ({ col: 0, row: 0, width: 256, height: 256, compression: 'raw', data });
const line = (from: Uint8Array, y: number, colour: number[]) => {
  const px = from.slice();
  for (let x = 0; x < 256; x++) px.set(colour, (y * 256 + x) * 4);
  return px;
};
const BLACK = [0, 0, 0, 255], GREY = [90, 90, 90, 255];

async function main() {
  const app = await buildApp();
  try {
    const name = `merge_${Date.now()}`;
    const { token, user } = (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'password123', displayName: '甲' } })).json();
    const headers = { authorization: `Bearer ${token}` };
    const { canvas } = (await app.inject({ method: 'POST', url: '/api/canvases', headers, payload: { title: 't', width: 256, height: 256 } })).json();
    const { layer } = (await app.inject({ method: 'POST', url: `/api/canvases/${canvas.id}/layers`, headers, payload: { name: 'L', aclMode: 'shared_all' } })).json();
    const rooms = (app as unknown as { roomManager: { commitOp: Function; broadcastCanvasResized: Function } }).roomManager;
    let rejected: OpRejectedPacket | null = null;
    const send = (socketId: string, baseSeq: number, before: Uint8Array, after: Uint8Array, extra: object = {}, layerId = layer.id): number =>
      rooms.commitOp({ user: user as UserPayload, socketId, reject: (r: OpRejectedPacket) => { rejected = r; } }, {
        canvasId: canvas.id, layerId, opType: 'TILE_PATCH',
        payload: { tiles: [tile(after)], baseSeq, clientOpId: `${socketId}_${baseSeq}`, tileBases: packTileBases([tile(before)], [tile(after)]), ...extra },
      });
    const latest = async () => {
      const { ops } = (await app.inject({ url: `/api/canvases/${canvas.id}/ops?sinceSeq=0`, headers })).json();
      const payload = ops.at(-1).payload;
      const t = payload.tiles[0];
      return { payload, px: tileToRgba({ ...t, data: typeof t.data === 'string' ? new Uint8Array(Buffer.from(t.data, 'base64')) : Uint8Array.from(Object.values(t.data.data ?? t.data)) }) };
    };
    const has = (px: Uint8Array, y: number) => px[y * 256 * 4 + 3] === 255;

    const empty = new Uint8Array(256 * 256 * 4);
    const first = send('A', 0, empty, line(empty, 10, BLACK));
    const second = send('B', first - 1, empty, line(empty, 20, GREY));
    let now = await latest();
    assert.ok(has(now.px, 10) && has(now.px, 20), 'both lines are stored');
    assert.equal(now.payload.tileBases, undefined, 'the tile before the edit is not kept');

    // A undoes its line having seen only its own edit
    send('A', first, line(empty, 10, BLACK), empty, { isUndo: true });
    now = await latest();
    assert.ok(!has(now.px, 10) && has(now.px, 20), 'an undo takes only its own line');

    // Seen by the painter: stored as sent
    send('A', second + 1, now.px, empty);
    assert.ok(!has((await latest()).px, 20));

    // Damaged data from a client is stored as it always was, without stopping the room
    send('B', 0, empty, line(empty, 30, GREY), { tiles: [{ ...tile(new Uint8Array([1, 2, 3])), compression: 'lz4' }] });
    send('A', 0, empty, line(empty, 40, BLACK));
    assert.ok(has((await latest()).px, 40));

    send('A', 0, empty, empty, {}, 'gone');
    assert.equal((rejected as OpRejectedPacket | null)?.clientOpId, 'A_0', 'a rejection names the edit');
    console.log('✅ Concurrent edits of a tile are merged');
  } finally {
    await app.close();
  }
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
