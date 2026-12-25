import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dockActions,
  getDockLayout,
  LAYOUT_VERSION,
  loadDockLayout,
  sanitizeDockLayout,
  workspaceActions,
  type DockLayoutState,
  type SlidersDock,
} from '../src/components/workspace/dockStore.ts';
import { nearestSlidersDrop, type SlidersDropTarget } from '../src/components/workspace/useBrushSlidersDock.ts';

const load = (layout: unknown) => loadDockLayout({ getItem: () => JSON.stringify(layout) ?? null });
const defaults = () => loadDockLayout({ getItem: () => null });

test('brush sliders start on the inner edge between the left dock and the canvas', () => {
  const layout = defaults();
  assert.equal(layout.railSide, 'left');
  assert.deepEqual(layout.slidersDock, { edge: 'left', slot: 'inner' });
});

test('layouts without a sliders position fall back to the default inner slot for their rail side', () => {
  for (const version of [4, 5, 6, LAYOUT_VERSION]) {
    for (const railSide of ['left', 'right'] as const) {
      const layout: Partial<DockLayoutState> = { ...defaults(), version, railSide };
      delete layout.slidersDock;
      const loaded = load(layout);
      assert.equal(loaded.version, LAYOUT_VERSION);
      assert.deepEqual(loaded.slidersDock, { edge: railSide, slot: 'inner' });
      assert.deepEqual(sanitizeDockLayout(layout)?.slidersDock, loaded.slidersDock);
    }
  }
});

test('invalid stored or imported positions fall back to the current rail side', () => {
  const layout = { ...defaults(), railSide: 'right' };
  const expected = { edge: 'right', slot: 'inner' };
  for (const slidersDock of [null, {}, { edge: 'front', slot: 'outer' }, { edge: 'left', slot: 'unknown' }, { edge: 'top', slot: 'inner' }]) {
    assert.deepEqual(load({ ...layout, slidersDock }).slidersDock, expected);
    assert.deepEqual(sanitizeDockLayout({ ...layout, slidersDock })?.slidersDock, expected);
  }
});

test('setSlidersDock updates the layout and explicit positions survive loading and preset application', () => {
  dockActions.reset();
  try {
    const positions: SlidersDock[] = [
      { edge: 'left', slot: 'betweenRailAndDock' },
      { edge: 'right', slot: 'inner' },
      { edge: 'top', slot: 'outer' },
      { edge: 'bottom', slot: 'outer' },
    ];
    for (const position of positions) {
      dockActions.setSlidersDock(position);
      const layout = getDockLayout();
      assert.deepEqual(layout.slidersDock, position);
      assert.deepEqual(load(layout).slidersDock, position);
      assert.deepEqual(sanitizeDockLayout(layout)?.slidersDock, position);
    }
    assert.equal(workspaceActions.apply('comic'), true);
    assert.deepEqual(getDockLayout().slidersDock, positions.at(-1));
  } finally {
    dockActions.reset();
  }
});

test('only the default rail-relative position follows a handedness change', () => {
  dockActions.reset();
  try {
    dockActions.setRailSide('right');
    assert.deepEqual(getDockLayout().slidersDock, { edge: 'right', slot: 'inner' });
    dockActions.setRailSide('left');
    assert.deepEqual(getDockLayout().slidersDock, { edge: 'left', slot: 'inner' });
    for (const position of [
      { edge: 'right', slot: 'outer' },
      { edge: 'left', slot: 'outer' },
      { edge: 'top', slot: 'outer' },
    ] as const) {
      dockActions.setRailSide('left');
      dockActions.setSlidersDock(position);
      dockActions.setRailSide('right');
      assert.deepEqual(getDockLayout().slidersDock, position);
    }
  } finally {
    dockActions.reset();
  }
});

const targets: SlidersDropTarget[] = [
  { dock: { edge: 'top', slot: 'outer' }, rect: { left: 100, top: 20, right: 500, bottom: 24 } },
  { dock: { edge: 'bottom', slot: 'outer' }, rect: { left: 100, top: 400, right: 500, bottom: 404 } },
  { dock: { edge: 'left', slot: 'outer' }, rect: { left: 0, top: 40, right: 4, bottom: 380 } },
  { dock: { edge: 'left', slot: 'betweenRailAndDock' }, rect: { left: 40, top: 40, right: 44, bottom: 380 } },
  { dock: { edge: 'left', slot: 'inner' }, rect: { left: 80, top: 40, right: 84, bottom: 380 } },
  { dock: { edge: 'right', slot: 'outer' }, rect: { left: 600, top: 40, right: 604, bottom: 380 } },
  { dock: { edge: 'right', slot: 'betweenRailAndDock' }, rect: { left: 560, top: 40, right: 564, bottom: 380 } },
  { dock: { edge: 'right', slot: 'inner' }, rect: { left: 520, top: 40, right: 524, bottom: 380 } },
];

test('nearestSlidersDrop measures distance to the full indicator and chooses a stable winner on a tie', () => {
  for (const target of targets) {
    const { left, top } = target.rect;
    assert.equal(nearestSlidersDrop(left + 1, top + 1, targets), target);
  }
  assert.equal(nearestSlidersDrop(101, 27, targets), targets[0], 'the horizontal strip is close near its end');
  assert.equal(nearestSlidersDrop(100, 402, targets), targets[1]);
  assert.equal(nearestSlidersDrop(32, 360, targets), targets[3]);
  assert.equal(nearestSlidersDrop(22, 120, targets), targets[2], 'the first equally close strip wins');
  assert.equal(nearestSlidersDrop(-100, 600, targets), targets[2]);
  assert.equal(nearestSlidersDrop(0, 0, []), null);
});
