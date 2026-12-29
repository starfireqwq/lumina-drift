import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CARD_LEAN, FoilCard, cardCorner, findStaticBaseCutoff, quantizeFoilTilt, resolveFoilPreviewSides,
} from '../src/engine/foilCard.ts';

test('preview budgets follow device limits even with a wide layout', () => {
  const desktop = { isConstrained: false, isMobileOrTablet: false, deviceMemoryGb: 16 };
  for (const deviceMemoryGb of [6, 8]) {
    const tablet = { isTablet: true, isAndroid: true, isConstrained: true, isMobileOrTablet: true, deviceMemoryGb };
    assert.deepEqual(resolveFoilPreviewSides(tablet, false), { interactive: 512, settled: 768 });
  }
  for (const phone of [true, false]) {
    assert.deepEqual(resolveFoilPreviewSides({ ...desktop, deviceMemoryGb: 4 }, phone), { interactive: 448, settled: 640 });
  }
  assert.deepEqual(resolveFoilPreviewSides(desktop, true), { interactive: 448, settled: 640 });
  assert.deepEqual(resolveFoilPreviewSides(desktop, false), { interactive: 768, settled: 1024 });
});

test('drag jitter shares a key and a pose, settling preserves the fourth digit', () => {
  const tilt = quantizeFoilTilt(0.1234, -0.0001, true);
  assert.deepEqual(tilt, { x: 0.123, y: 0, key: '0.123:0.000' });
  assert.deepEqual(quantizeFoilTilt(0.1233, 0.0001, true), tilt);
  assert.notEqual(quantizeFoilTilt(0.1236, 0, true).key, tilt.key);
  assert.deepEqual(quantizeFoilTilt(0.1234, -0.0001, false), { x: 0.1234, y: -0.0001, key: '0.1234:-0.0001' });
});

test('static prefix stops before nested foil and backs up over the entire clip chain', () => {
  const plain = (count: number) => Array.from({ length: count }, () => ({}));
  const foil = { effects: { enabled: true, foil: { enabled: true, opacity: 1 } } };
  assert.equal(findStaticBaseCutoff([...plain(130), foil, {}]), 130);
  assert.equal(findStaticBaseCutoff([...plain(10), { children: [{ children: [foil] }] }]), 10);
  assert.equal(findStaticBaseCutoff([...plain(9), { clipToBelow: true }, { ...foil, clipToBelow: true }]), 8);
  assert.equal(findStaticBaseCutoff([{ ...foil, clipToBelow: true }]), 0);
  assert.equal(findStaticBaseCutoff([]), -1);
  assert.equal(findStaticBaseCutoff([...plain(132),
    { effects: { ...foil.effects, enabled: false } },
    { effects: { enabled: true, foil: { enabled: false, opacity: 1 } } },
    { effects: { enabled: true, foil: { enabled: true, opacity: 0 } } },
  ]), -1);
});

test('opposite corners remain centered when flat and inside the frame at full lean', () => {
  assert.equal(CARD_LEAN, 28);
  for (const [w, h] of [[1, 4096], [4096, 1], [512, 512]]) {
    const [a, b, depth] = cardCorner(-1, -1, 0, 0, w, h);
    assert.deepEqual(cardCorner(1, 1, 0, 0, w, h), [-a, -b, depth]);
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      for (const u of [-1, 1]) for (const v of [-1, 1]) {
        const [px, py, d] = cardCorner(u, v, x, y, w, h);
        assert.ok(d > 0 && Math.max(Math.abs(px), Math.abs(py)) / d <= 0.980001);
      }
    }
  }
});

test('live GL draws the shadow and card on the target, with no 2D copy', () => {
  let draws = 0, lost = false;
  const gl = new Proxy({
    getParameter: () => 4096, getProgramParameter: () => true, getAttribLocation: () => 0,
    getError: () => 0, NO_ERROR: 0, isContextLost: () => lost,
    getExtension: () => null,
    drawArrays: () => { draws++; },
    uniform3fv: (_location: unknown, values: number[]) => {
      assert.equal(values.length, 12);
      assert.ok(values.every(Number.isFinite));
      for (let i = 0; i < 12; i += 3) {
        assert.ok(values[i] * 0.5 + values[i + 1] * 0.25 + values[i + 2] > 0);
      }
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => ({})) });
  const contexts: string[] = [];
  const target = { width: 0, height: 0, getContext(kind: string) { contexts.push(kind); return gl; } } as unknown as HTMLCanvasElement;
  const source = { width: 512, height: 256 } as HTMLCanvasElement;
  const card = new FoilCard(target);
  const look = { x: 1, y: -1, shineOnly: false, background: '#101014' };
  assert.ok(card.drawLive(source, look, target));
  assert.deepEqual([target.width, target.height, draws], [512, 256, 2]);
  assert.ok(card.drawLive(source, { ...look, shineOnly: true }, target));
  assert.ok(card.drawLive(source, { ...look, background: null }, target));
  assert.equal(draws, 4);
  lost = true;
  assert.equal(card.drawLive(source, look, target), false);
  assert.deepEqual(contexts, ['webgl']);
  card.close();
});

test('affine fallback retains export dimensions and draws live without GL', () => {
  const calls: string[] = [];
  const ctx = {
    save() {}, restore() {}, clearRect() {}, transform() { calls.push('transform'); },
    drawImage() { calls.push('draw'); },
  };
  const target = { width: 800, height: 400, getContext: (kind: string) => kind === '2d' ? ctx : null } as unknown as HTMLCanvasElement;
  const source = { width: 512, height: 256 } as HTMLCanvasElement;
  const look = { x: 0.4, y: 0.5, shineOnly: false, background: null };
  const card = new FoilCard(target);
  card.draw(source, look, target);
  assert.deepEqual([target.width, target.height], [800, 400]);
  assert.ok(card.drawLive(source, look, target));
  assert.deepEqual([target.width, target.height], [512, 256]);
  assert.deepEqual(calls, ['transform', 'draw', 'transform', 'draw']);
  card.close();
});
