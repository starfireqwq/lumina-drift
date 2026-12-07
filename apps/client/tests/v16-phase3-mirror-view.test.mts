import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TILE_SIZE as TS } from '@atelier/shared';
import type { Container, RenderTexture, Renderer } from 'pixi.js';
import {
  DEFAULT_MIRROR_PREFS,
  DEFAULT_MIRROR_VIEW,
  MIRROR_MAX_FPS,
  MIRROR_MIN_FPS,
  MIRROR_PREFS_KEY,
  MIRROR_PROXY_MAX_SIDE,
  MIRROR_REFRESH_MS,
  MIRROR_ZOOM_MAX,
  MIRROR_ZOOM_MIN,
  REC709_WEIGHTS,
  applyRec709Grayscale,
  clampMirrorZoom,
  computeMirrorTransform,
  flipMirrorView,
  loadMirrorPrefs,
  mirrorCanvasToScreen,
  mirrorFitScale,
  mirrorGuideLines,
  mirrorRefreshDelay,
  mirrorScreenToCanvas,
  panMirrorBy,
  rec709Gray,
  rec709Luminance,
  saveMirrorPrefs,
  zoomMirrorAt,
} from '../src/components/workspace/mirrorViewUtils.ts';
import { LAYOUT_VERSION, PANEL_IDS, loadDockLayout } from '../src/components/workspace/dockStore.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';

const close = (actual: number, expected: number, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≈ ${expected}`);

test('Rec.709 value check: weights, linear-light luminance and the grey it maps to', () => {
  close(REC709_WEIGHTS.r + REC709_WEIGHTS.g + REC709_WEIGHTS.b, 1);
  assert.equal(rec709Gray(0, 0, 0), 0);
  assert.equal(rec709Gray(255, 255, 255), 255);
  for (const v of [1, 37, 128, 200, 254]) assert.ok(Math.abs(rec709Gray(v, v, v) - v) <= 1, `neutral grey ${v} keeps its value`);
  close(rec709Luminance(255, 0, 0), 0.2126);
  close(rec709Luminance(0, 255, 0), 0.7152);
  close(rec709Luminance(0, 0, 255), 0.0722);
  // Linear light: pure blue reads dark, green light, yellow almost white
  assert.ok(Math.abs(rec709Gray(0, 0, 255) - 76) <= 1, `blue → ${rec709Gray(0, 0, 255)}`);
  assert.ok(Math.abs(rec709Gray(255, 0, 0) - 127) <= 1, `red → ${rec709Gray(255, 0, 0)}`);
  assert.ok(Math.abs(rec709Gray(0, 255, 0) - 220) <= 1, `green → ${rec709Gray(0, 255, 0)}`);
  assert.ok(Math.abs(rec709Gray(255, 255, 0) - 247) <= 1, `yellow → ${rec709Gray(255, 255, 0)}`);
  assert.ok(rec709Gray(0, 255, 0) > rec709Gray(255, 0, 0) && rec709Gray(255, 0, 0) > rec709Gray(0, 0, 255), 'G > R > B');
});

test('applyRec709Grayscale works in place and leaves alpha alone', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 128, 10, 200, 30, 0]);
  applyRec709Grayscale(data);
  assert.deepEqual([data[0], data[1], data[2], data[3]], [rec709Gray(255, 0, 0), rec709Gray(255, 0, 0), rec709Gray(255, 0, 0), 255]);
  assert.deepEqual([data[4], data[5], data[6], data[7]], [rec709Gray(0, 0, 255), rec709Gray(0, 0, 255), rec709Gray(0, 0, 255), 128]);
  assert.equal(data[8], data[9]);
  assert.equal(data[9], data[10]);
  assert.equal(data[11], 0);
});

test('the proxy refresh stays inside the 15–20 fps budget', () => {
  const fps = 1000 / MIRROR_REFRESH_MS;
  assert.ok(fps >= MIRROR_MIN_FPS && fps <= MIRROR_MAX_FPS, `${fps.toFixed(1)} fps`);
  assert.equal(mirrorRefreshDelay(-Infinity, 1000), 0, 'the first refresh runs at once');
  assert.equal(mirrorRefreshDelay(1000, 1020), MIRROR_REFRESH_MS - 20);
  assert.equal(mirrorRefreshDelay(1000, 1000 + MIRROR_REFRESH_MS + 5), 0);
  assert.ok(MIRROR_PROXY_MAX_SIDE <= 640, 'the proxy stays low-res');
});

test('view transform: fit, flip around the panel centre, zoom about the pointer, pan', () => {
  const view = { w: 300, h: 200 };
  const canvas = { w: 1200, h: 900 };
  const fit = mirrorFitScale(view, canvas);
  close(fit, Math.min(284 / 1200, 184 / 900));
  const base = computeMirrorTransform(view, canvas, DEFAULT_MIRROR_VIEW);
  const centre = mirrorCanvasToScreen(view, canvas, DEFAULT_MIRROR_VIEW, { x: 600, y: 450 });
  close(centre.x, 150);
  close(centre.y, 100);
  assert.ok(base.a > 0);

  const flipped = flipMirrorView(DEFAULT_MIRROR_VIEW);
  assert.equal(flipped.flipX, true);
  assert.ok(computeMirrorTransform(view, canvas, flipped).a < 0, 'a flipped view mirrors x');
  const left = mirrorCanvasToScreen(view, canvas, DEFAULT_MIRROR_VIEW, { x: 0, y: 0 });
  const leftFlipped = mirrorCanvasToScreen(view, canvas, flipped, { x: 0, y: 0 });
  close(left.x + leftFlipped.x, 300, 1e-6);
  assert.equal(flipMirrorView(flipped).flipX, false);

  const anchor = { x: 210, y: 64 };
  const under = mirrorScreenToCanvas(view, canvas, flipped, anchor);
  const zoomed = zoomMirrorAt(view, canvas, flipped, 2, anchor);
  close(zoomed.zoom, 2);
  const stillUnder = mirrorScreenToCanvas(view, canvas, zoomed, anchor);
  close(stillUnder.x, under.x, 1e-6);
  close(stillUnder.y, under.y, 1e-6);

  const panned = panMirrorBy(zoomed, 15, -7);
  const moved = mirrorCanvasToScreen(view, canvas, panned, under);
  close(moved.x, anchor.x + 15, 1e-6);
  close(moved.y, anchor.y - 7, 1e-6);

  assert.equal(clampMirrorZoom(100), MIRROR_ZOOM_MAX);
  assert.equal(clampMirrorZoom(0.0001), MIRROR_ZOOM_MIN);
  assert.equal(clampMirrorZoom(Number.NaN), 1);
  assert.equal(zoomMirrorAt(view, canvas, { ...DEFAULT_MIRROR_VIEW, zoom: MIRROR_ZOOM_MAX }, 2, anchor).zoom, MIRROR_ZOOM_MAX);
});

test('composition guides: thirds and centre lines across the canvas', () => {
  const lines = mirrorGuideLines({ w: 900, h: 600 });
  assert.equal(lines.length, 6);
  const xs = lines.filter(([a, b]) => a.x === b.x).map(([a]) => a.x).sort((p, q) => p - q);
  const ys = lines.filter(([a, b]) => a.y === b.y).map(([a]) => a.y).sort((p, q) => p - q);
  assert.deepEqual(xs, [300, 450, 600]);
  assert.deepEqual(ys, [200, 300, 400]);
});

test('toggles persist per device and bad storage falls back to the defaults', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  assert.deepEqual(loadMirrorPrefs(storage), DEFAULT_MIRROR_PREFS);
  saveMirrorPrefs({ grayscale: true, paper: false, guides: true }, storage);
  assert.deepEqual(loadMirrorPrefs(storage), { grayscale: true, paper: false, guides: true });
  store.set(MIRROR_PREFS_KEY, '{"grayscale":"yes","paper":0}');
  assert.deepEqual(loadMirrorPrefs(storage), DEFAULT_MIRROR_PREFS);
  store.set(MIRROR_PREFS_KEY, '{not json');
  assert.deepEqual(loadMirrorPrefs(storage), DEFAULT_MIRROR_PREFS);
  assert.deepEqual(loadMirrorPrefs(null), DEFAULT_MIRROR_PREFS);
});

test('dockStore v5 → current: the layout and its minimized pills survive, mirrorView is added hidden', () => {
  assert.equal(LAYOUT_VERSION, 7);
  assert.ok(PANEL_IDS.includes('mirrorView'));
  const defaults = loadDockLayout({ getItem: () => null });
  assert.equal(defaults.version, 7);
  assert.equal(defaults.panels.mirrorView.visible, false);
  assert.equal(defaults.panels.mirrorView.place, 'float');

  const { mirrorView, ...v5Panels } = defaults.panels;
  const v5 = {
    ...defaults,
    version: 5,
    panels: { ...v5Panels, layers: { ...v5Panels.layers, place: 'float', group: 'painting', float: { x: 40, y: 50, w: 320, h: 480 } } },
    order: defaults.order.filter((id) => id !== 'mirrorView'),
    floatGroups: { painting: { minimized: true, orientation: 'vertical', pillPos: { x: 12, y: 300 } } },
    railSide: 'right',
    dockSize: { left: 280, right: 333, bottom: 210 },
  };
  const migrated = loadDockLayout({ getItem: () => JSON.stringify(v5) });
  assert.equal(migrated.version, 7);
  assert.deepEqual(migrated.floatGroups, v5.floatGroups, 'v5 pills are kept (they were dropped by the v4 path)');
  assert.deepEqual(migrated.panels.layers, v5.panels.layers);
  assert.deepEqual(migrated.panels.mirrorView, mirrorView);
  assert.deepEqual(migrated.order, [...v5.order, 'mirrorView']);
  assert.equal(migrated.railSide, 'right');
  assert.deepEqual(migrated.dockSize, v5.dockSize);

  const v6Again = loadDockLayout({ getItem: () => JSON.stringify(migrated) });
  assert.deepEqual(v6Again, migrated, 'a current layout loads unchanged');
  const unknown = loadDockLayout({ getItem: () => JSON.stringify({ ...migrated, version: 3 }) });
  assert.deepEqual(unknown, defaults, 'an unknown version falls back to the defaults');
});

// ---------------------------------------------------------------- shared proxy (LayerManager)

class TestCanvas {
  width = 0;
  height = 0;
  readonly context = {
    clearRect: () => {},
    drawImage: () => {},
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  };
  getContext() { return this.context; }
  asElement() { return this as unknown as HTMLCanvasElement; }
}

function proxyFixture(t: TestContext) {
  const restore: (() => void)[] = [];
  const setGlobal = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    restore.push(() => (previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name)));
  };
  setGlobal('__ATELIER_TEST_DEVICE_PROFILE__', { deviceMemory: 8 });
  setGlobal('document', { createElement: () => new TestCanvas() });
  setGlobal('requestAnimationFrame', () => 0);
  setGlobal('cancelAnimationFrame', () => {});
  const renders: Array<{ width: number; height: number; paperShown: boolean }> = [];
  let frame = new TestCanvas();
  const renderer = {
    gl: { MAX_TEXTURE_SIZE: 0, getParameter: () => 16384, isContextLost: () => false },
    render({ container, target }: { container: Container; target: RenderTexture }) {
      if (container !== manager.rootContainer) return;
      renders.push({ width: target.width, height: target.height, paperShown: manager.backgroundGraphic.visible });
      frame = new TestCanvas();
      frame.width = target.width;
      frame.height = target.height;
    },
    extract: { canvas: () => frame },
  } as unknown as Renderer;
  const manager = new LayerManager(renderer, 2 * TS, TS);
  t.after(() => {
    try { manager.destroy(); } finally { for (const undo of restore) undo(); }
  });
  return { manager, renders };
}

test('navigator and New View share one proxy render; the paperless view keeps its own cache', (t) => {
  const { manager, renders } = proxyFixture(t);
  const nav = new TestCanvas();
  const mirror = new TestCanvas();
  const release = manager.retainPreviewResolution(160);

  assert.equal(manager.renderNavigatorPreview(nav.asElement(), 80), true);
  assert.deepEqual(renders.map((r) => [r.width, r.height]), [[160, 80]], 'built once at the size the open view holds');
  assert.deepEqual([nav.width, nav.height], [80, 40], 'the navigator gets its own (smaller) size');
  assert.equal(manager.renderNavigatorPreview(mirror.asElement(), 160), true);
  assert.equal(manager.renderNavigatorPreview(nav.asElement(), 80), true);
  assert.equal(manager.renderNavigatorPreview(mirror.asElement(), 160), true);
  assert.equal(renders.length, 1, 'no second Pixi render for the second consumer');
  assert.deepEqual([mirror.width, mirror.height], [160, 80]);

  // Paper off in the New View: its own slot, rendered without the paper, the shared one is untouched
  assert.equal(manager.renderNavigatorPreview(mirror.asElement(), 160, { paper: false }), true);
  assert.equal(renders.length, 2);
  assert.equal(renders[1].paperShown, false, 'the paper is hidden while the paperless proxy renders');
  assert.equal(manager.backgroundGraphic.visible, true, 'and shown again afterwards');
  assert.equal(manager.renderNavigatorPreview(nav.asElement(), 80), true);
  assert.equal(manager.renderNavigatorPreview(mirror.asElement(), 160, { paper: false }), true);
  assert.equal(renders.length, 2, 'both caches stay valid side by side');
  assert.equal(manager.renderNavigatorPreview(mirror.asElement(), 160, { paper: true }), true);
  assert.equal(renders.length, 2, 'paper on while the main view shows paper = the shared proxy');

  // A content change (here the paper colour) re-renders each mode once
  manager.updateBackground('#ff0000');
  manager.renderNavigatorPreview(nav.asElement(), 80);
  manager.renderNavigatorPreview(mirror.asElement(), 160);
  manager.renderNavigatorPreview(mirror.asElement(), 160, { paper: false });
  assert.equal(renders.length, 4);

  // The panel closes: the navigator goes back to its own size
  release();
  manager.renderNavigatorPreview(nav.asElement(), 80);
  assert.deepEqual(renders.at(-1) && [renders.at(-1)!.width, renders.at(-1)!.height], [80, 40]);
  assert.equal(manager.retainPreviewResolution(Number.NaN)(), undefined, 'a bad size holds nothing');
});
