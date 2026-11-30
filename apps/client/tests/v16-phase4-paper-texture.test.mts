import test from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer, TilingSprite } from 'pixi.js';
import {
  DEFAULT_PAPER_TEXTURE,
  PAPER_TEXTURE_KINDS,
  isPaperTextureVisible,
  normalizePaperTexture,
  type CanvasPaperTexture,
} from '@atelier/shared';
import {
  PAPER_TEXTURE_SIZE,
  PAPER_TEXTURE_STORE_KEY,
  bakePaperTexture,
  blendPaperChannel,
  generatePaperTexture,
  loadPaperTexture,
  savePaperTexture,
  subscribePaperTexture,
} from '../src/engine/paperTexture.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const N = PAPER_TEXTURE_SIZE;
const close = (a: number, b: number, eps: number, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} ≈ ${b}`);

function withStorage(fn: () => void) {
  const prev = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    fn();
  } finally {
    if (prev === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = prev;
  }
}

test('six procedural 256×256 paper grains: deterministic, distinct and light enough to multiply', () => {
  assert.deepEqual([...PAPER_TEXTURE_KINDS], ['coldPress', 'sketch', 'linen', 'washi', 'kraft', 'halftone']);
  const means: number[] = [];
  for (const kind of PAPER_TEXTURE_KINDS) {
    const tile = generatePaperTexture(kind);
    assert.equal(tile.length, N * N, `${kind} is ${N}×${N}`);
    assert.equal(generatePaperTexture(kind), tile, 'cached');
    let sum = 0;
    for (const v of tile) sum += v;
    const mean = sum / tile.length;
    means.push(mean);
    assert.ok(mean > 150 && mean < 240, `${kind} mean ${mean.toFixed(1)} is a light paper`);
  }
  for (let a = 0; a < PAPER_TEXTURE_KINDS.length; a++) {
    for (let b = a + 1; b < PAPER_TEXTURE_KINDS.length; b++) {
      const ta = generatePaperTexture(PAPER_TEXTURE_KINDS[a]);
      const tb = generatePaperTexture(PAPER_TEXTURE_KINDS[b]);
      let diff = 0;
      for (let i = 0; i < ta.length; i++) diff += Math.abs(ta[i] - tb[i]);
      assert.ok(diff / ta.length > 5, `${PAPER_TEXTURE_KINDS[a]} ≠ ${PAPER_TEXTURE_KINDS[b]}`);
    }
  }
});

test('every grain is seamless: the step across the tile edge is never an outlier among its own columns / rows', () => {
  for (const kind of PAPER_TEXTURE_KINDS) {
    const t = generatePaperTexture(kind);
    const colStep = (c: number) => {
      let s = 0;
      for (let y = 0; y < N; y++) s += Math.abs(t[y * N + c] - t[y * N + ((c + 1) % N)]);
      return s / N;
    };
    const rowStep = (r: number) => {
      let s = 0;
      for (let x = 0; x < N; x++) s += Math.abs(t[r * N + x] - t[((r + 1) % N) * N + x]);
      return s / N;
    };
    const cols = Array.from({ length: N - 1 }, (_, c) => colStep(c));
    const rows = Array.from({ length: N - 1 }, (_, r) => rowStep(r));
    const seamX = colStep(N - 1);
    const seamY = rowStep(N - 1);
    assert.ok(seamX <= Math.max(...cols) * 1.05 + 0.5, `${kind}: seam x ${seamX.toFixed(2)} ≤ interior max ${Math.max(...cols).toFixed(2)}`);
    assert.ok(seamY <= Math.max(...rows) * 1.05 + 0.5, `${kind}: seam y ${seamY.toFixed(2)} ≤ interior max ${Math.max(...rows).toFixed(2)}`);
    // Patterned grains (weave, dots) repeat every 8 px: the edge step equals the step at the same phase inside
    if (kind === 'halftone') {
      close(seamX, colStep(127), 1.5, `${kind} edge column matches the column at the same phase`);
      close(seamY, rowStep(127), 1.5, `${kind} edge row matches the row at the same phase`);
    }
  }
});

test('blend modes follow the W3C formulas', () => {
  close(blendPaperChannel(0.8, 0.5, 'multiply'), 0.4, 1e-12);
  close(blendPaperChannel(0.3, 0.6, 'overlay'), 2 * 0.3 * 0.6, 1e-12);
  close(blendPaperChannel(0.7, 0.6, 'overlay'), 1 - 2 * 0.3 * 0.4, 1e-12);
  close(blendPaperChannel(0.42, 0.5, 'soft-light'), 0.42, 1e-12, 'soft light with mid grey is a no-op');
  close(blendPaperChannel(0.2, 0.25, 'soft-light'), 0.2 - 0.5 * 0.2 * 0.8, 1e-12);
  close(blendPaperChannel(0.64, 0.75, 'soft-light'), 0.64 + 0.5 * (0.8 - 0.64), 1e-12);
  close(blendPaperChannel(0.7, 0.6, 'linear-burn'), 0.3, 1e-12);
  assert.equal(blendPaperChannel(0.2, 0.3, 'linear-burn'), 0);
  for (const mode of ['multiply', 'linear-burn'] as const) close(blendPaperChannel(0.66, 1, mode), 0.66, 1e-12, `${mode} with white keeps the colour`);
});

const flat = (w: number, h: number, rgba: [number, number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return data;
};
const on = (patch: Partial<CanvasPaperTexture>): CanvasPaperTexture => normalizePaperTexture({ ...DEFAULT_PAPER_TEXTURE, enabled: true, ...patch });

test('baking matches the overlay: texel centres at scale 1, strength mix, alpha kept, bands join exactly', () => {
  const W = 300;
  const H = 280;
  const white = flat(W, H, [255, 255, 255, 255]);
  assert.equal(bakePaperTexture(white, W, H, on({ kind: 'linen', strength: 1, blendMode: 'multiply', scale: 1 })), true);
  const tile = generatePaperTexture('linen');
  for (const [x, y] of [[0, 0], [17, 99], [255, 255], [256, 3], [299, 279]]) {
    assert.equal(white[(y * W + x) * 4], tile[(y % N) * N + (x % N)], `pixel ${x},${y} = texel (wraps past 256)`);
    assert.equal(white[(y * W + x) * 4 + 3], 255, 'alpha unchanged');
  }
  // Half strength multiply lands half way between white and the texel
  const half = flat(4, 1, [255, 255, 255, 255]);
  bakePaperTexture(half, 4, 1, on({ kind: 'linen', strength: 0.5 }));
  close(half[0], (255 + tile[0]) / 2, 1, 'strength mixes the blend in');
  // Off, zero strength and transparent pixels are left alone
  const untouched = flat(8, 8, [120, 60, 30, 255]);
  assert.equal(bakePaperTexture(untouched, 8, 8, { ...on({}), enabled: false }), false);
  assert.equal(bakePaperTexture(untouched, 8, 8, on({ strength: 0 })), false);
  assert.deepEqual([...untouched.slice(0, 4)], [120, 60, 30, 255]);
  const clear = flat(8, 8, [10, 20, 30, 0]);
  bakePaperTexture(clear, 8, 8, on({ strength: 1 }));
  assert.deepEqual([...clear.slice(0, 4)], [10, 20, 30, 0], 'transparent pixels keep their bytes');
  // Two bands baked with their origin equal one bake of the whole image (huge canvases are baked in bands)
  const whole = flat(64, 40, [200, 180, 150, 255]);
  const top = flat(64, 15, [200, 180, 150, 255]);
  const bottom = flat(64, 25, [200, 180, 150, 255]);
  const cfg = on({ kind: 'coldPress', scale: 1.75, strength: 0.8, blendMode: 'soft-light' });
  bakePaperTexture(whole, 64, 40, cfg);
  bakePaperTexture(top, 64, 15, cfg, 0);
  bakePaperTexture(bottom, 64, 25, cfg, 15);
  assert.deepEqual([...whole], [...top, ...bottom]);
});

test('scale 25%–400%: the grain repeats every 256 × scale pixels and gets smoother as it grows', () => {
  const W = 256;
  const step = (data: Uint8ClampedArray) => {
    let s = 0;
    for (let x = 1; x < W; x++) s += Math.abs(data[x * 4] - data[(x - 1) * 4]);
    return s / (W - 1);
  };
  const quarter = flat(W, 1, [255, 255, 255, 255]);
  bakePaperTexture(quarter, W, 1, on({ kind: 'kraft', scale: 0.25, strength: 1 }));
  for (let x = 0; x + 64 < W; x++) assert.equal(quarter[x * 4], quarter[(x + 64) * 4], 'period 64 px at 25 %');
  const one = flat(W, 1, [255, 255, 255, 255]);
  const four = flat(W, 1, [255, 255, 255, 255]);
  bakePaperTexture(one, W, 1, on({ kind: 'kraft', scale: 1, strength: 1 }));
  bakePaperTexture(four, W, 1, on({ kind: 'kraft', scale: 4, strength: 1 }));
  assert.ok(step(four) < step(one) * 0.6, `400 % is a softer, larger grain (${step(four).toFixed(2)} < ${step(one).toFixed(2)})`);
  const n = normalizePaperTexture({ enabled: true, kind: 'nope' as never, scale: 99, strength: -2, blendMode: 'screen' as never });
  assert.deepEqual(n, { enabled: true, kind: 'coldPress', scale: 4, strength: 0, blendMode: 'multiply' });
  assert.equal(normalizePaperTexture({ scale: 0.01 }).scale, 0.25);
  assert.equal(isPaperTextureVisible(n), false, 'zero strength shows nothing');
});

test('per-viewer, per-canvas setting: saved locally, junk cleaned, capped, subscribers told', () => {
  withStorage(() => {
    let calls = 0;
    const stop = subscribePaperTexture(() => calls++);
    assert.deepEqual(loadPaperTexture('c1'), DEFAULT_PAPER_TEXTURE);
    savePaperTexture('c1', { enabled: true, kind: 'washi', scale: 2, strength: 0.7, blendMode: 'overlay' });
    savePaperTexture('c2', { enabled: true, kind: 'halftone' });
    assert.deepEqual(loadPaperTexture('c1'), { enabled: true, kind: 'washi', scale: 2, strength: 0.7, blendMode: 'overlay' });
    assert.equal(loadPaperTexture('c2').kind, 'halftone');
    assert.equal(calls, 2);
    stop();
    savePaperTexture('__proto__', { enabled: true });
    assert.equal(({} as Record<string, unknown>).enabled, undefined, 'no prototype pollution');
    for (let i = 0; i < 80; i++) savePaperTexture(`bulk-${i}`, { enabled: true });
    const stored = JSON.parse(globalThis.localStorage.getItem(PAPER_TEXTURE_STORE_KEY)!);
    assert.ok(Object.keys(stored).length <= 64, 'at most 64 canvases kept');
    globalThis.localStorage.setItem(PAPER_TEXTURE_STORE_KEY, '{not json');
    assert.deepEqual(loadPaperTexture('c1'), DEFAULT_PAPER_TEXTURE, 'broken storage falls back to off');
  });
});

test('LayerManager: the grain lives outside the layer composite and follows the setting', () => {
  const manager = new LayerManager({ render() {} } as unknown as Renderer, 640, 480);
  let stageChanges = 0;
  manager.onStageChange = () => stageChanges++;
  try {
    const container = manager.paperTextureContainer;
    let node = container.parent;
    while (node) {
      assert.notEqual(node, manager.rootContainer, 'never inside rootContainer (colour picking, thumbnails and exports read that)');
      node = node.parent;
    }
    for (const child of manager.rootContainer.children) assert.notEqual(child, container);
    assert.equal(manager.getPaperTexture(), null);
    manager.setPaperTexture({ enabled: true, kind: 'linen', scale: 2, strength: 0.6, blendMode: 'soft-light' });
    const sprite = container.children[0] as TilingSprite;
    assert.equal(sprite.visible, true);
    assert.equal(sprite.blendMode, 'soft-light');
    close(sprite.alpha, 0.6, 1e-9);
    assert.equal(sprite.tileScale.x, 2);
    assert.equal(sprite.width, 640);
    assert.equal(sprite.height, 480);
    assert.equal(manager.getPaperTexture()?.kind, 'linen');
    const before = stageChanges;
    manager.setPaperTexture({ enabled: false });
    assert.equal(sprite.visible, false);
    assert.equal(manager.getPaperTexture(), null);
    assert.ok(stageChanges > before, 'the view is redrawn');
  } finally {
    manager.destroy();
  }
});

test('paper texture strings in four languages', () => {
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const p = locale.paperTexture;
    for (const kind of PAPER_TEXTURE_KINDS) assert.ok(p.kinds[kind].trim().length > 0);
    for (const value of [p.title, p.toggleHint, p.scale, p.strength, p.blendMode, p.localHint, p.exportBake, p.exportBakeHint,
      p.blendModes.multiply, p.blendModes.overlay, p.blendModes.softLight, p.blendModes.linearBurn,
      p.help.summary, p.help.use, p.help.export, p.help.local]) {
      assert.ok(typeof value === 'string' && value.trim().length > 0);
    }
  }
});
