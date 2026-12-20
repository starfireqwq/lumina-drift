import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dockActions,
  dockColKey,
  getDockColumnState,
  getDockColumnWidth,
  getDockDrawers,
  getDockLayout,
  getFloatGroupState,
  getSideDockColumns,
  getSideDockTotalWidth,
  panelColOf,
  sanitizeDockLayout,
  type PanelId,
} from '../src/components/workspace/dockStore.ts';

test('multi-column side dock: dockInNewColumn creates adjacent columns, preserves widths, and compacts on vacate', () => {
  dockActions.reset();
  // Initially right side has navigator/info + layers in col 0
  assert.deepEqual(getSideDockColumns(getDockLayout(), 'right'), [0]);

  // Split navigator into a new column to the LEFT of col 0 (insertCol = 0)
  dockActions.dockInNewColumn(['navigator'], 'right', 0);
  const afterSplit = getDockLayout();
  assert.deepEqual(getSideDockColumns(afterSplit, 'right'), [0, 1]);
  assert.equal(panelColOf(afterSplit.panels.navigator), 0);
  assert.equal(panelColOf(afterSplit.panels.layers), 1);

  // Resize column 1 independently without changing column 0
  const col0Before = getDockColumnWidth(afterSplit, 'right', 0);
  dockActions.setDockColumnSize('right', 1, 340);
  assert.equal(getDockColumnWidth(getDockLayout(), 'right', 0), col0Before);
  assert.equal(getDockColumnWidth(getDockLayout(), 'right', 1), 340);

  // Add a 3rd column (materials) on the right side
  dockActions.dockInNewColumn(['materials'], 'right', 2);
  assert.deepEqual(getSideDockColumns(getDockLayout(), 'right'), [0, 1, 2]);
  assert.equal(panelColOf(getDockLayout().panels.materials), 2);

  // Move navigator out to float: col 0 is vacated, remaining cols compact to [0, 1] and layers promotes its 340px width
  dockActions.floatAt('navigator', { x: 100, y: 120, w: 300, h: 320 });
  const compacted = getDockLayout();
  assert.deepEqual(getSideDockColumns(compacted, 'right'), [0, 1]);
  assert.equal(panelColOf(compacted.panels.layers), 0);
  assert.equal(panelColOf(compacted.panels.materials), 1);
  assert.equal(getDockColumnWidth(compacted, 'right', 0), 340);
});

test('collapsible icon strip: toggles strip mode, opens/switches/closes flyout drawers, and updates total width', () => {
  dockActions.reset();
  dockActions.dockInNewColumn(['materials'], 'right', 0);
  dockActions.setDockColumnSize('right', 0, 320);
  dockActions.setDockColumnSize('right', 1, 280);
  assert.equal(getSideDockTotalWidth(getDockLayout(), 'right', 1), 600);

  // Collapse col 1 into a slim 36px icon strip
  dockActions.setDockColumnIconStrip('right', 1, true);
  assert.equal(getDockColumnState(getDockLayout(), 'right', 1).iconStrip, true);
  assert.equal(getSideDockTotalWidth(getDockLayout(), 'right', 1), 320 + 36);

  // Click layers icon -> opens flyout drawer
  dockActions.toggleDockDrawer('right', 1, 'layers');
  assert.equal(getDockDrawers()[dockColKey('right', 1)], 'layers');

  // Click info icon in the same strip -> switches drawer directly
  dockActions.toggleDockDrawer('right', 1, 'info');
  assert.equal(getDockDrawers()[dockColKey('right', 1)], 'info');

  // Click info again -> closes drawer
  dockActions.toggleDockDrawer('right', 1, 'info');
  assert.equal(getDockDrawers()[dockColKey('right', 1)], undefined);

  // Calling show() on a panel inside a collapsed strip auto-opens its flyout drawer
  dockActions.show('layers');
  assert.equal(getDockDrawers()[dockColKey('right', 1)], 'layers');

  // Expanding the column back clears iconStrip and closes the drawer
  dockActions.setDockColumnIconStrip('right', 1, false);
  assert.equal(Boolean(getDockColumnState(getDockLayout(), 'right', 1).iconStrip), false);
  assert.equal(getDockDrawers()[dockColKey('right', 1)], undefined);
});

test('all standard panels including reference3d & materials support floating, pill minimization, and layout sanitization', () => {
  dockActions.reset();
  const targets: PanelId[] = ['reference3d', 'materials', 'layers', 'navigator', 'color', 'subView'];
  for (const id of targets) {
    dockActions.show(id);
    dockActions.minimizePanelToPill(id, { x: 80, y: 120 });
    const afterPill = getDockLayout();
    assert.equal(afterPill.panels[id].place, 'float', `${id} floats when minimized to pill`);
    assert.equal(getFloatGroupState(afterPill, afterPill.panels[id].group).minimized, true, `${id} minimized to pill`);

    // Dock into new column on right, then verify sanitizeDockLayout preserves col & dockColumns
    dockActions.dockInNewColumn([id], 'right', 0);
  }

  dockActions.setDockColumnIconStrip('right', 0, true);
  const raw = JSON.parse(JSON.stringify(getDockLayout()));
  const sanitized = sanitizeDockLayout(raw);
  assert.ok(sanitized);
  assert.equal(getDockColumnState(sanitized, 'right', 0).iconStrip, true);
  assert.ok(getSideDockColumns(sanitized, 'right').length >= 2);
});
