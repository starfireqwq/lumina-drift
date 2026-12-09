import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Container, RenderTexture, Sprite } from 'pixi.js';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { GUTTER, PITCH, TileAtlas, type Slot } from '../src/engine/TileAtlas.ts';
import { planTileGutters } from '../src/engine/layerManager/gutterPlan.ts';

function tileAt(col: number, row: number, w = 256, h = 256) {
  const slot = { page: row, index: col, x: col * PITCH + GUTTER, y: GUTTER };
  return { col, row, w, h, slot };
}

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
type Tile = ReturnType<typeof tileAt>;

test('an interior tile copies each of its eight neighbor edges and corners', () => {
  const tile = tileAt(1, 1);
  const plans = planTileGutters(tile, 3, 3, GUTTER, tileAt);
  const expected = [
    [-1, -1, -4, -4, 252, 252, 4, 4],
    [0, -1, 0, -4, 0, 252, 256, 4],
    [1, -1, 256, -4, 0, 252, 4, 4],
    [-1, 0, -4, 0, 252, 0, 4, 256],
    [1, 0, 256, 0, 0, 0, 4, 256],
    [-1, 1, -4, 256, 252, 0, 4, 4],
    [0, 1, 0, 256, 0, 0, 256, 4],
    [1, 1, 256, 256, 0, 0, 4, 4],
  ];
  assert.deepEqual(plans, expected.map(([dc, dr, dx, dy, sx, sy, width, height]) => {
    const { slot } = tileAt(tile.col + dc, tile.row + dr);
    return {
      dc, dr, kind: 'copy',
      writes: [{
        target: tile.slot,
        rect: rect(tile.slot.x + dx, tile.slot.y + dy, width, height),
        source: { slot, rect: rect(slot.x + sx, slot.y + sy, width, height) },
      }],
    };
  }));
});

test('partial edge tiles clamp outside the canvas, clear transparent gutters and defer cold ones', () => {
  const edgeGrid = (col: number, row: number) => tileAt(col, row, col === 1 ? 2 : 256, row === 1 ? 3 : 256);
  const corner = edgeGrid(1, 1);
  const north = edgeGrid(1, 0);
  const plans = planTileGutters(corner, 2, 2, GUTTER, (col, row) => {
    if (col === 1) return north;
    if (row === 1) return 'cold';
    return undefined;
  });
  assert.deepEqual(plans, [
    { dc: -1, dr: -1, kind: 'clear', writes: [{ target: corner.slot, rect: rect(264, 0, 4, 4), source: null }] },
    { dc: 0, dr: -1, kind: 'copy', writes: [{
      target: corner.slot, rect: rect(268, 0, 2, 4), source: { slot: north.slot, rect: rect(268, 256, 2, 4) },
    }] },
    { dc: 1, dr: -1, kind: 'clamp' },
    { dc: -1, dr: 0, kind: 'defer' },
    { dc: 1, dr: 0, kind: 'clamp' },
    { dc: -1, dr: 1, kind: 'clamp' },
    { dc: 0, dr: 1, kind: 'clamp' },
    { dc: 1, dr: 1, kind: 'clamp' },
  ]);

  const west = edgeGrid(0, 1);
  const right = planTileGutters(west, 2, 2, GUTTER, edgeGrid).find(({ dc, dr }) => dc === 1 && dr === 0);
  assert.ok(right?.kind === 'copy');
  assert.deepEqual(right.writes.map(({ rect: dst, source }) => [dst, source?.rect]), [
    [rect(260, 4, 2, 3), rect(268, 4, 2, 3)],
    [rect(262, 4, 1, 3), rect(269, 4, 1, 3)],
    [rect(263, 4, 1, 3), rect(269, 4, 1, 3)],
  ]);
});

test('writing a live tile marks it and its eight neighbors dirty', () => {
  const item = { gpu: new Map<string, Tile>(), rt: null, destroyed: false };
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) item.gpu.set(`${col}_${row}`, { ...tileAt(col, row), item } as Tile);
  }
  const tile = item.gpu.get('1_1')!;
  const uploads: unknown[][] = [];
  const manager = Object.assign(Object.create(LayerManager.prototype) as {
    writeTilePixels(tile: Tile, pixels: Uint8Array | null, x: number, y: number, w: number, h: number): void;
    dirtyGutters: Set<Tile>;
  }, {
    cols: 4, rows: 4, atlas: { writePixels: (...args: unknown[]) => uploads.push(args) },
  });

  manager.writeTilePixels(tile, null, 0, 0, 256, 256);
  assert.deepEqual(uploads, [[tile.slot, null, 0, 0, 256, 256, 256, 256]]);
  assert.deepEqual(new Set([...manager.dirtyGutters].map(({ col, row }) => `${col}_${row}`)), new Set([
    '0_0', '1_0', '2_0', '0_1', '1_1', '2_1', '0_2', '1_2', '2_2',
  ]));
});

test('atlas stages feedback copies once and writes each destination page once', () => {
  const passes: Array<{ target: RenderTexture; sources: unknown[] }> = [];
  const dirty: unknown[] = [];
  const renderer = {
    render({ container, target, clear }: { container: Container; target: RenderTexture; clear: boolean }) {
      assert.equal(clear, false);
      const sources = container.children.map((child) => {
        const sprite = child as Sprite;
        assert.equal(sprite.blendMode, 'none');
        assert.notEqual(sprite.texture.source, target.source);
        return sprite.texture.source;
      });
      passes.push({ target, sources });
    },
  };
  const atlas = new TileAtlas(renderer as never, { markDirty: (source: unknown) => dirty.push(source) } as never, 2);
  const first = atlas.alloc()!;
  const second = atlas.alloc()!;
  atlas.alloc();
  atlas.alloc();
  const otherPage = atlas.alloc()!;
  const interior = (slot: Slot) => ({ slot, rect: rect(slot.x, slot.y, 4, 4) });
  const gutter = (slot: Slot) => rect(slot.x - 4, slot.y - 4, 4, 4);
  try {
    atlas.syncGutters([
      { target: first, rect: gutter(first), source: interior(second) },
      { target: second, rect: gutter(second), source: null },
      { target: otherPage, rect: gutter(otherPage), source: interior(first) },
    ]);
    const page = atlas.texture(first);
    const other = atlas.texture(otherPage);
    assert.equal(passes.length, 3);
    assert.deepEqual(passes[0].sources, [page.source]);
    assert.equal(passes[1].target, page);
    assert.equal(passes[1].sources.length, 2);
    assert.equal(passes[1].sources[0], passes[0].target.source);
    assert.equal(passes[2].target, other);
    assert.deepEqual(passes[2].sources, [page.source]);
    assert.deepEqual(dirty, [page.source, other.source]);
  } finally {
    atlas.destroy();
  }
});
