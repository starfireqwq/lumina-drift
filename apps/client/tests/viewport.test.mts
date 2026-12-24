import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanvasViewport } from '../src/engine/Viewport.ts';
import { projectTransformBox } from '../src/utils/transformProjection.ts';

test('zoom keeps the pointer over the same canvas point inside an offset workspace', () => {
  const viewport = new CanvasViewport(2048, 1024);
  const left = 90;
  const top = 88;
  viewport.setDomElement({
    getBoundingClientRect: () => ({ left, top }),
  } as HTMLElement);
  const pointer = { x: 413, y: 271 };

  for (const rotation of [0, Math.PI / 7]) {
    for (const mirror of [false, true]) {
      viewport.centerInView(720, 590);
      viewport.panBy(37, -24);
      viewport.setRotation(rotation);
      viewport.setMirrorX(mirror);
      const anchor = viewport.screenToCanvas(pointer.x, pointer.y);

      for (const [factor, count, limit] of [[1.12, 70, 32], [1 / 1.12, 80, 0.05]]) {
        for (let step = 0; step < count; step++) {
          viewport.zoomAt(pointer.x, pointer.y, factor);
          const projected = viewport.canvasToScreen(anchor.x, anchor.y);
          const st = viewport.getState();
          // At unrotated 1:1 physical scale, updateTransform intentionally snaps display position to the physical pixel grid (<= 0.5 / displayScale CSS px)
          const isOneToOneSnap = Math.abs(st.rotation) < 1e-4 && Math.abs(st.zoom * viewport.getDisplayScale() - 1) < 1e-3;
          const tol = isOneToOneSnap ? 0.5 / viewport.getDisplayScale() + 1e-7 : 1e-7;
          assert.ok(Math.abs(projected.x - (pointer.x - left)) < tol);
          assert.ok(Math.abs(projected.y - (pointer.y - top)) < tol);
        }
        assert.equal(viewport.getState().zoom, limit);
      }
    }
  }
});

test('fit centers a large drawing in a narrow viewport', () => {
  const viewport = new CanvasViewport(16384, 8192);
  viewport.centerInView(375, 420);
  const topLeft = viewport.canvasToScreen(0, 0);
  const bottomRight = viewport.canvasToScreen(16384, 8192);

  assert.deepEqual(viewport.canvasToScreen(8192, 4096), { x: 187.5, y: 210 });
  assert.ok(topLeft.x >= 0 && topLeft.y >= 0);
  assert.ok(bottomRight.x <= 375 && bottomRight.y <= 420);
});

test('free-transform handles project the same corners as the applied pixels in rotated and mirrored views', () => {
  const viewport = new CanvasViewport(512, 512);
  viewport.centerInView(640, 480);
  viewport.setRotation(Math.PI / 6);
  viewport.panBy(25, -40);
  const project = viewport.canvasToScreen.bind(viewport);

  for (const mirrorX of [false, true]) {
    viewport.setMirrorX(mirrorX);
    for (const width of [170, -170]) {
      for (const height of [80, -80]) {
        const box = { x: 100, y: 130, width, height, rotation: Math.PI / 5 };
        const screen = projectTransformBox(box, viewport.getState().zoom, project);
        const [a, b, c, d] = screen.matrix;
        for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          const localX = (u - 0.5) * width;
          const localY = (v - 0.5) * height;
          const expected = project(
            box.x + width / 2 + localX * Math.cos(box.rotation) - localY * Math.sin(box.rotation),
            box.y + height / 2 + localX * Math.sin(box.rotation) + localY * Math.cos(box.rotation),
          );
          const x = (u - 0.5) * screen.width;
          const y = (v - 0.5) * screen.height;
          assert.ok(Math.abs(expected.x - (screen.left + screen.width / 2 + a * x + c * y)) < 1e-7);
          assert.ok(Math.abs(expected.y - (screen.top + screen.height / 2 + b * x + d * y)) < 1e-7);
        }
      }
    }
  }
});

test('dynamic displayScale updates actual-size zoom, fit cap, magnetic snap, and odd-canvas 1:1 pixel alignment', () => {
  for (const scale of [1.5, 2]) {
    const viewport = new CanvasViewport(501, 501);
    let changeEvents = 0;
    viewport.setOnChange(() => { changeEvents++; });

    viewport.setDisplayScale(scale);
    assert.equal(viewport.getDisplayScale(), scale);
    assert.ok(Math.abs(viewport.getActualSizeZoom() - 1 / scale) < 1e-12);

    const afterFirstSet = changeEvents;
    viewport.setDisplayScale(scale);
    assert.equal(changeEvents, afterFirstSet, 'setDisplayScale with identical value should be a no-op');

    // Fit cap: small canvas in large viewport is capped at 1.5 / displayScale
    viewport.centerInView(2400, 1800, true);
    assert.ok(Math.abs(viewport.getState().zoom - 1.5 / scale) < 1e-9);
    assert.equal(viewport.isFitTo(2400, 1800), true);

    // Odd-dimension canvas at 1:1 physical scale aligns canvas origin to exact integer physical pixels
    viewport.centerInView(800, 600, false);
    assert.ok(Math.abs(viewport.getState().zoom - 1 / scale) < 1e-12);
    viewport.panBy(0.3, 0.7);
    const origin = viewport.canvasToScreen(0, 0);
    assert.ok(
      Math.abs(origin.x * scale - Math.round(origin.x * scale)) < 1e-6,
      `expected integer physical x at displayScale=${scale}, got ${origin.x * scale}`
    );
    assert.ok(
      Math.abs(origin.y * scale - Math.round(origin.y * scale)) < 1e-6,
      `expected integer physical y at displayScale=${scale}, got ${origin.y * scale}`
    );

    // Magnetic snap to 1 / displayScale when zooming into ±3.5% neighborhood
    viewport.setZoom((1 / scale) * 1.05);
    viewport.zoomAt(400, 300, 1 / 1.03);
    assert.ok(
      Math.abs(viewport.getState().zoom - 1 / scale) < 1e-12,
      `expected zoomAt to snap to ${1 / scale} at displayScale=${scale}, got ${viewport.getState().zoom}`
    );
  }
});

test('a slow pinch passes 100% as far as a fast one, pausing there on the way', () => {
  for (const scale of [1, 1.5, 3]) {
    for (const [from, spread] of [[0.7, 2], [1.4, 0.5]]) {
      for (const moves of [4, 40, 400]) {
        const viewport = new CanvasViewport(2048, 1024);
        viewport.setDisplayScale(scale);
        viewport.setZoom(from / scale);
        const anchor = viewport.screenToCanvas(120, 160);
        viewport.beginPinch();
        let onActualSize = 0;
        for (let i = 1; i <= moves; i++) {
          const at = (k: number) => 1 + ((spread - 1) * k) / moves;
          viewport.pinchAt(120, 160, at(i) / at(i - 1));
          if (viewport.getState().zoom === 1 / scale) onActualSize++;
        }
        assert.ok(Math.abs(viewport.getState().zoom * scale - from * spread) < 1e-9);
        if (moves > 100) assert.ok(onActualSize > 1);
        const projected = viewport.canvasToScreen(anchor.x, anchor.y);
        assert.ok(Math.hypot(projected.x - 120, projected.y - 160) < 1e-7);
      }
    }
  }
});

test('a pinch from exactly 100% leaves it at the first small move', () => {
  const viewport = new CanvasViewport(2048, 1024);
  viewport.beginPinch();
  viewport.pinchAt(100, 100, 1.004);
  assert.ok(Math.abs(viewport.getState().zoom - 1.004) < 1e-12);
});

test('zooming out reaches the whole of a huge canvas on a phone', () => {
  const viewport = new CanvasViewport(8600, 6000);
  viewport.setDomElement({
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 412, height: 682 }),
  } as HTMLElement);
  viewport.centerInView(412, 682);
  const fit = viewport.getState().zoom;
  assert.ok(fit < 0.05);
  viewport.zoomAt(200, 300, 4);
  viewport.beginPinch();
  for (let i = 0; i < 50; i++) viewport.pinchAt(200, 300, 0.9);
  assert.ok(Math.abs(viewport.getState().zoom - fit) < 1e-12);
  const state = viewport.getState();
  viewport.zoomAt(200, 300, 4);
  viewport.setState(state);
  assert.ok(Math.abs(viewport.getState().zoom - fit) < 1e-12);
});
