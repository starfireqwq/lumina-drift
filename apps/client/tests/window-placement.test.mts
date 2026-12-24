import assert from 'node:assert/strict';
import test from 'node:test';
import { placeWindow, type Box, type Obstacle } from '../src/components/workspace/windowPlacement';

/** The desktop layout: panels at both sides, bars on top, the timeline under the canvas */
function page(w: number, h: number, paper: (view: Box) => Box) {
  const view = { x: 370, y: 147, w: w - 670, h: h - 471 };
  const drawing = paper(view);
  const obstacles: Obstacle[] = [
    { x: 90, y: 147, w: 280, h: h - 184, weight: 1 }, { x: w - 300, y: 147, w: 300, h: h - 184, weight: 2 },
    { x: 0, y: 147, w: 90, h: h - 184, weight: 3 }, { x: 0, y: 72, w, h: 75, weight: 8 },
    { x: 370, y: h - 324, w: w - 670, h: 224, weight: 8 }, { ...view, weight: 0.3 }, { ...drawing, weight: 5 },
  ];
  const place = (size: { w: number; h: number }, more: Obstacle[] = []) =>
    placeWindow(size, { x: w - 300 - size.w, y: 76 }, { x: 0, y: 48, w, h: h - 48 }, [...obstacles, ...more]);
  return { view, drawing, place };
}
const covers = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const square = (view: Box) => { const side = view.h * 0.75; return { x: view.x + (view.w - side) / 2, y: view.y + (view.h - side) / 2, w: side, h: side }; };

test('in a small window the drawing and the layers stay free', () => {
  const { drawing, place } = page(1280, 800, square);
  for (const size of [{ w: 280, h: 359 }, { w: 312, h: 372 }, { w: 284, h: 250 }, { w: 340, h: 480 }]) {
    const at = { ...place(size), ...size };
    assert.ok(!covers(at, drawing), JSON.stringify(at));
    assert.ok(at.x + at.w <= 980, 'the right panels stay free');
    assert.ok(at.y >= 147, `the bars on top stay free ${JSON.stringify(at)}`);
  }
});

test('where there is room beside the drawing, that is the place', () => {
  const { view, drawing, place } = page(1920, 1080, square);
  const size = { w: 280, h: 359 };
  const at = { ...place(size), ...size };
  assert.ok(!covers(at, drawing) && at.x >= view.x && at.x + at.w <= view.x + view.w, JSON.stringify(at));
});

test('a second window does not open on top of the first', () => {
  const { place } = page(1280, 800, square);
  const size = { w: 280, h: 250 };
  const first = { ...place(size), ...size };
  assert.ok(!covers({ ...place(size, [{ ...first, weight: 3 }]), ...size }, first));
});

test('the usual place is kept when nothing is better, and the window stays inside', () => {
  assert.deepEqual(placeWindow({ w: 200, h: 100 }, { x: 300, y: 60 }, { x: 0, y: 48, w: 800, h: 500 }, []), { x: 300, y: 60 });
  assert.deepEqual(placeWindow({ w: 200, h: 900 }, { x: 900, y: 0 }, { x: 0, y: 48, w: 800, h: 500 }, []), { x: 592, y: 48 });
});
