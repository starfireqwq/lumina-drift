import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConcurrentTileMerger, mergeConcurrentPixels, packTileBases, tileToRgba, unpackTileBase, UnconfirmedTileEdits,
  type OpBroadcastPacket, type TileData,
} from '@atelier/shared';
import { RemoteStrokeCoalescer } from '../src/engine/RemoteStrokeCoalescer';
import { ownTilePatchConfirmation } from '../src/engine/p2p/p2pStarProtocol';

const SIZE = 16;
const BLACK = [0, 0, 0, 255], RED = [255, 0, 0, 255], SOFT_GREY = [64, 64, 64, 128];
const tile = (data: Uint8Array, col = 0): TileData => ({ col, row: 0, width: SIZE, height: SIZE, compression: 'raw', data });
const blank = () => new Uint8Array(SIZE * SIZE * 4);
const paint = (px: Uint8Array, row: number, [r, g, b, a]: number[]) => {
  const out = px.slice();
  for (let i = row * SIZE * 4; i < (row + 1) * SIZE * 4; i += 4) {
    [r, g, b, a].forEach((v, k) => { out[i + k] = Math.round(v + out[i + k] * (1 - a / 255)); });
  }
  return out;
};
const pixel = (px: Uint8Array, row: number) => [...px.subarray(row * SIZE * 4, row * SIZE * 4 + 4)];

describe('edits of the same tile made at once', () => {
  it('keeps both lines, and what is below a soft edge', () => {
    const base = blank();
    const line = paint(base, 3, BLACK);
    const soft = paint(paint(base, 3, SOFT_GREY), 5, SOFT_GREY);
    const both = mergeConcurrentPixels(base, line, soft);
    assert.equal(pixel(both, 3)[3], 255, 'the black line has no hole where the grey went over it');
    assert.deepEqual(pixel(both, 5), SOFT_GREY);
    assert.deepEqual(pixel(mergeConcurrentPixels(line, soft, base, true), 5), SOFT_GREY, 'an undo leaves other ink alone');
  });

  it('packs only what an edit changed, and gives the tile before it back', () => {
    const before = paint(blank(), 2, RED), after = paint(before, 4, BLACK);
    const [base] = packTileBases([tile(before)], [tile(after)]);
    assert.deepEqual(unpackTileBase(base, after), before);
    const [fromBlank] = packTileBases([tile(blank())], [tile(after)]);
    assert.equal(fromBlank.data, undefined);
    assert.deepEqual(unpackTileBase(fromBlank, after), blank());
    assert.deepEqual(packTileBases([], [tile(after)]), [], 'unknown stays unknown');
  });

  it('leaves edits alone that saw each other, and older versions that cannot tell', () => {
    const merger = new ConcurrentTileMerger();
    const send = (sender: string, seq: number, baseSeq: number, px: Uint8Array, base: Uint8Array | null) =>
      merger.order({ layerId: 'l', sender, seq, baseSeq, tiles: [tile(px)], baseOf: () => base });
    const first = paint(blank(), 1, BLACK);
    assert.equal(send('a', 1, 0, first, blank()).merged, false);
    assert.equal(send('b', 2, 1, paint(first, 2, RED), first).merged, false);
    assert.equal(send('old', 3, 0, first, null).merged, false);
    const { merged, tiles } = send('c', 4, 0, paint(blank(), 9, RED), blank());
    assert.equal(merged, true);
    assert.deepEqual(pixel(tileToRgba(tiles[0]), 1), BLACK);
    merger.forgetLayer('l');
    assert.equal(send('d', 5, 0, first, blank()).merged, false);
  });

  // Painters with slow, uneven connections: everyone draws and undoes over what they see
  for (let seed = 1; seed <= 20; seed++) {
    it(`every screen ends up like the stored copy, with all the ink (${seed})`, () => {
      let state = seed * 7919;
      const random = (n: number) => (state = (state * 1103515245 + 12345) & 0x7fffffff) % n;
      const merger = new ConcurrentTileMerger();
      let stored = blank(), seq = 0;
      const painters = [0, 1, 2].map((n) => ({
        name: `p${n}`, screen: blank(), shown: 0, edits: new UnconfirmedTileEdits(), up: [] as Array<() => void>, down: [] as Array<() => void>,
        last: null as { before: Uint8Array; after: Uint8Array; row: number } | null, rows: new Set<number>(), next: 0,
      }));
      const commit = (p: typeof painters[0], before: Uint8Array, after: Uint8Array, isUndo: boolean) => {
        const id = `${p.name}_${p.next++}`, baseSeq = p.shown;
        p.edits.add('l', id, [tile(before)], [tile(after)], isUndo);
        p.screen = after;
        const [base] = packTileBases([tile(before)], [tile(after)]);
        p.up.push(() => {
          const at = ++seq;
          const { tiles, merged } = merger.order({
            layerId: 'l', sender: p.name, seq: at, baseSeq, tiles: [tile(after)], baseOf: (_t, px) => unpackTileBase(base, px), isUndo,
          });
          stored = tileToRgba(tiles[0]).slice();
          for (const q of painters) {
            q.down.push(() => {
              q.shown = at;
              const shown = q === p ? q.edits.settle('l', id, merged ? tiles : []) : q.edits.receive('l', tiles);
              if (shown.length) q.screen = tileToRgba(shown[0]).slice();
            });
          }
        });
      };
      const act = (p: typeof painters[0], n: number) => {
        const row = n * 5 + p.next % 5; // solid lines, each painter in rows of their own
        const before = p.screen;
        if (p.last && random(4) === 0) {
          // Undo: my line's pixels go back, the rest stays as it is now
          const after = before.slice();
          after.set(p.last.before.subarray(p.last.row * SIZE * 4, (p.last.row + 1) * SIZE * 4), p.last.row * SIZE * 4);
          p.rows.delete(p.last.row);
          p.last = null;
          commit(p, before, after, true);
          return;
        }
        if (p.rows.has(row)) return;
        const after = paint(before, row, [BLACK, RED, [0, 0, 255, 255]][n]);
        p.last = { before, after, row };
        p.rows.add(row);
        commit(p, before, after, false);
      };
      for (let step = 0; step < 60; step++) {
        const n = random(3), p = painters[n];
        const what = random(3);
        if (what === 0) act(p, n);
        else (what === 1 ? p.up : p.down).shift()?.();
      }
      while (painters.some((p) => p.up.length || p.down.length)) for (const p of painters) (p.up.shift() ?? p.down.shift())?.();
      for (const p of painters) {
        assert.deepEqual(p.screen, stored, `${p.name} sees the stored picture`);
        for (let row = 0; row < 15; row++) {
          assert.equal(pixel(stored, row)[3] === 255, painters[Math.floor(row / 5)].rows.has(row), `row ${row}`);
        }
      }
    });
  }

  it('keeps the rest of a large edit on top while its parts are confirmed', () => {
    const edits = new UnconfirmedTileEdits();
    const mine = paint(blank(), 1, BLACK), theirs = paint(blank(), 2, RED);
    edits.add('l', 'fill', [tile(blank(), 0), tile(blank(), 1)], [tile(mine, 0), tile(mine, 1)]);
    edits.settle('l', 'fill', [], [{ col: 0, row: 0 }]);
    assert.equal(edits.covers('l', [tile(mine, 0)]), false);
    const [shown] = edits.receive('l', [tile(theirs, 1)]);
    assert.deepEqual(pixel(tileToRgba(shown), 1), BLACK);
    assert.deepEqual(pixel(tileToRgba(shown), 2), RED);
    edits.settle('l', 'fill', [], [{ col: 1, row: 0 }]);
    assert.equal(edits.covers('l', [tile(mine, 1)]), false);
  });

  it('does not move edits past a confirmation when they are drawn together', () => {
    const op = (seq: number, tilesMerged?: boolean): OpBroadcastPacket => ({
      type: 'OP_BROADCAST', canvasId: 'c', seq, userId: 'u', displayName: '', layerId: 'l', opType: 'TILE_PATCH',
      payload: { tiles: [tile(blank())], clientOpId: `o${seq}` }, timestamp: 0, tilesMerged,
    });
    const own = ownTilePatchConfirmation('c', 'l', 'mine', 3, []);
    const { ops } = new RemoteStrokeCoalescer().coalesceBatch([op(1, true), op(2), own, op(4)]);
    assert.deepEqual(ops.map((o) => o.seq), [2, 3, 4]);
    assert.equal(ops[0].tilesMerged, true);
  });
});
