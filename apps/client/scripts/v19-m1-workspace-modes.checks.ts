import assert from 'node:assert/strict';
import {
  BUILTIN_DESKTOP_MINIMAL_PRESETS,
  MAX_CUSTOM_DESKTOP_MINIMAL_PRESETS,
  WORKSPACE_MODE_STORAGE_KEY,
  getWorkspaceModeState,
  normalizeWorkspaceModeState,
  resolveWorkspaceChromeVisibility,
  workspaceModeActions,
} from '../src/components/workspace/workspaceModeStore';
import {
  LAYER_SWIPE_ACTION_WIDTH,
  classifyLayerSwipeMove,
  computeSoloVisibilityPlan,
  settleLayerSwipe,
} from '../src/components/workspace/layerSwipeDrawer';
import {
  ThreeFingerScrubDetector,
  normalizeTouchGestureSettings,
} from '../src/engine/touchGestures';
import {
  POPUP_WHEEL_MAX_SLOTS,
  POPUP_WHEEL_MIN_SLOTS,
  POPUP_WHEEL_STORAGE_KEY,
  buildPresetGroupSlots,
  classifyBrushArchetype,
  getPopupWheelConfig,
  normalizePopupWheelConfig,
  popupWheelActions,
  resolvePopupWheelSlots,
  shortBrushBadgeLabel,
} from '../src/components/workspace/popupPaletteStore';
import { computePopupPalettePosition, computeRadialSlotPositions, computeWheelGeometry } from '../src/utils/popupPaletteMath';
import { clampGlassOpacity, isGlassSurface } from '../src/theme/themes';

// Lightweight in-memory localStorage mock for Node check execution
const memoryStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() { return memoryStore.size; },
  clear() { memoryStore.clear(); },
  getItem(key: string) { return memoryStore.has(key) ? memoryStore.get(key)! : null; },
  key(index: number) { return Array.from(memoryStore.keys())[index] ?? null; },
  removeItem(key: string) { memoryStore.delete(key); },
  setItem(key: string, value: string) { memoryStore.set(key, String(value)); },
};

console.log('--- Running v1.9.0 M1 Workspace, Swipe Drawer, Scrub Gesture & Popup Wheel Checks ---');

// 1. workspaceModeStore: mode switching, lossless previousMode & visibility matrix
workspaceModeActions.resetForTests();
assert.equal(getWorkspaceModeState().mode, 'professional');

workspaceModeActions.setMode('tablet-minimal');
assert.equal(getWorkspaceModeState().mode, 'tablet-minimal');
assert.equal(getWorkspaceModeState().previousMode, 'professional');

workspaceModeActions.setMode('pocket');
assert.equal(getWorkspaceModeState().mode, 'pocket');
assert.equal(getWorkspaceModeState().previousMode, 'tablet-minimal');

workspaceModeActions.setMode('desktop-minimal');
assert.equal(getWorkspaceModeState().mode, 'desktop-minimal');
assert.equal(getWorkspaceModeState().previousMode, 'pocket');

workspaceModeActions.setMode('professional');
assert.equal(getWorkspaceModeState().mode, 'professional');

// Toggle helper
workspaceModeActions.toggleMinimalMode(true);
assert.equal(getWorkspaceModeState().mode, 'pocket');
workspaceModeActions.toggleMinimalMode(true);
assert.equal(getWorkspaceModeState().mode, 'professional');
workspaceModeActions.toggleMinimalMode(false);
assert.equal(getWorkspaceModeState().mode, 'desktop-minimal');

// 6 desktop minimal module switches + persistence
workspaceModeActions.setDesktopMinimalModule('topMenuBar', true);
workspaceModeActions.setDesktopMinimalModule('leftToolRail', true);
workspaceModeActions.setDesktopMinimalModule('sideSliders', true);
workspaceModeActions.setEdgeToEdgeCanvas(true);
const persisted = JSON.parse(memoryStore.get(WORKSPACE_MODE_STORAGE_KEY) || '{}');
assert.equal(persisted.desktopMinimal.modules.topMenuBar, true);
assert.equal(persisted.desktopMinimal.modules.leftToolRail, true);
assert.equal(persisted.desktopMinimal.modules.sideSliders, true);
assert.equal(persisted.edgeToEdgeCanvas, true);

// Capsule editing (add, remove, move, reorder)
workspaceModeActions.addCapsuleItem('desktop', 'reference3d');
assert.ok(getWorkspaceModeState().desktopMinimal.capsule.items.includes('reference3d'));
workspaceModeActions.moveCapsuleItem('desktop', 'reference3d', -1);
workspaceModeActions.removeCapsuleItem('desktop', 'fitView');
assert.ok(!getWorkspaceModeState().desktopMinimal.capsule.items.includes('fitView'));
workspaceModeActions.addCapsuleItem('tablet', 'filters');
assert.ok(getWorkspaceModeState().tabletCapsuleItems.includes('filters'));

// Presets: builtin apply, save custom, cycle, max cap, delete
assert.equal(BUILTIN_DESKTOP_MINIMAL_PRESETS.length, 3);
assert.equal(workspaceModeActions.applyDesktopMinimalPreset('minimal-painterly'), true);
assert.equal(getWorkspaceModeState().desktopMinimal.activePresetId, 'minimal-painterly');
assert.equal(getWorkspaceModeState().desktopMinimal.modules.sideSliders, true);
assert.equal(getWorkspaceModeState().edgeToEdgeCanvas, true);

const savedPreset = workspaceModeActions.saveDesktopMinimalPreset('My Custom Studio');
assert.ok(savedPreset);
assert.equal(getWorkspaceModeState().desktopMinimal.activePresetId, savedPreset.id);
workspaceModeActions.cycleDesktopMinimalPreset();
assert.equal(getWorkspaceModeState().desktopMinimal.activePresetId, 'minimal-lineart');
assert.equal(workspaceModeActions.deleteDesktopMinimalPreset(savedPreset.id), true);

for (let i = 0; i < MAX_CUSTOM_DESKTOP_MINIMAL_PRESETS; i++) {
  assert.ok(workspaceModeActions.saveDesktopMinimalPreset(`Preset ${i + 1}`));
}
assert.equal(workspaceModeActions.saveDesktopMinimalPreset('Overflow'), null);

// Corrupt storage resilience
const recovered = normalizeWorkspaceModeState({
  mode: 'invalid-mode',
  tabletCapsuleItems: ['nope'],
  desktopMinimal: { modules: { topMenuBar: 'yes' }, capsule: { dockEdge: 'mars', items: [] } },
});
assert.equal(recovered.mode, 'professional');
assert.ok(recovered.tabletCapsuleItems.length > 0);
assert.ok(recovered.desktopMinimal.capsule.items.length > 0);

// Visibility matrix checks
const visProDesktop = resolveWorkspaceChromeVisibility({
  mode: 'professional',
  canvasFullscreen: false,
  simpleModeActive: false,
  isPhone: false,
  isTouchTablet: false,
  desktopMinimal: getWorkspaceModeState().desktopMinimal,
  edgeToEdgeCanvas: true,
});
assert.equal(visProDesktop.showTopMenuBar, true);
assert.equal(visProDesktop.showDesktopDocks, true);
assert.equal(visProDesktop.showFloatingPanels, true);
assert.equal(visProDesktop.showLegacyTouchChrome, false);
assert.equal(visProDesktop.edgeToEdgeCanvas, false);

const visProPhone = resolveWorkspaceChromeVisibility({
  mode: 'professional',
  canvasFullscreen: false,
  simpleModeActive: false,
  isPhone: true,
  isTouchTablet: false,
  desktopMinimal: getWorkspaceModeState().desktopMinimal,
  edgeToEdgeCanvas: false,
});
assert.equal(visProPhone.showLegacyTouchChrome, true);
assert.equal(visProPhone.showDesktopDocks, false);
assert.equal(visProPhone.showPocketChrome, false);

const visTabletMin = resolveWorkspaceChromeVisibility({
  mode: 'tablet-minimal',
  canvasFullscreen: false,
  simpleModeActive: false,
  isPhone: false,
  isTouchTablet: true,
  desktopMinimal: getWorkspaceModeState().desktopMinimal,
  edgeToEdgeCanvas: true,
});
assert.equal(visTabletMin.showTabletMinimalChrome, true);
assert.equal(visTabletMin.showFloatingPanels, true); // Allows floating window / pill mix-and-match
assert.equal(visTabletMin.showTopMenuBar, false);
assert.equal(visTabletMin.edgeToEdgeCanvas, true);
assert.equal(visTabletMin.drawerPlacement, 'right');

const visPocket = resolveWorkspaceChromeVisibility({
  mode: 'pocket',
  canvasFullscreen: false,
  simpleModeActive: false,
  isPhone: true,
  isTouchTablet: false,
  desktopMinimal: getWorkspaceModeState().desktopMinimal,
  edgeToEdgeCanvas: true,
});
assert.equal(visPocket.showPocketChrome, true);
assert.equal(visPocket.showLegacyTouchChrome, false);
assert.equal(visPocket.showFloatingPanels, true); // panels pulled out of the drawer float in every mode
assert.equal(visPocket.drawerPlacement, 'bottom');

const visDesktopMin = resolveWorkspaceChromeVisibility({
  mode: 'desktop-minimal',
  canvasFullscreen: false,
  simpleModeActive: false,
  isPhone: false,
  isTouchTablet: false,
  desktopMinimal: {
    ...getWorkspaceModeState().desktopMinimal,
    modules: {
      topMenuBar: true,
      toolOptionsBar: false,
      statusBar: true,
      canvasTabsBar: false,
      leftToolRail: true,
      sideSliders: true,
    },
  },
  edgeToEdgeCanvas: true,
});
assert.equal(visDesktopMin.showTopMenuBar, true);
assert.equal(visDesktopMin.showToolOptionsBar, false);
assert.equal(visDesktopMin.showStatusBar, true);
assert.equal(visDesktopMin.showCanvasTabs, false);
assert.equal(visDesktopMin.showLeftToolRail, true);
assert.equal(visDesktopMin.showSideSliders, true);
assert.equal(visDesktopMin.showDesktopDocks, false);
assert.equal(visDesktopMin.showFloatingPanels, true);
assert.equal(visDesktopMin.showPopoutPanels, true);
assert.equal(visDesktopMin.showDesktopMinimalCapsule, true);

const visFs = resolveWorkspaceChromeVisibility({
  mode: 'desktop-minimal',
  canvasFullscreen: true,
  simpleModeActive: false,
  isPhone: false,
  isTouchTablet: false,
  desktopMinimal: getWorkspaceModeState().desktopMinimal,
  edgeToEdgeCanvas: false,
});
assert.equal(visFs.showTopMenuBar, false);
assert.equal(visFs.showDesktopMinimalCapsule, false);
assert.equal(visFs.showFloatingPanels, false);
assert.equal(visFs.edgeToEdgeCanvas, true);
console.log('✓ workspaceModeStore & visibility matrix passed');

// 2. layerSwipeDrawer: geometry + solo/restore with ancestor folders
assert.equal(classifyLayerSwipeMove(-30, 4, false).axis, 'horizontal');
assert.equal(classifyLayerSwipeMove(-30, 4, false).offsetPx, -30);
assert.equal(classifyLayerSwipeMove(-200, 4, false).offsetPx, -LAYER_SWIPE_ACTION_WIDTH);
assert.equal(classifyLayerSwipeMove(-4, 30, false).axis, 'vertical');
assert.equal(classifyLayerSwipeMove(-6, 4, false).axis, 'idle');

assert.equal(settleLayerSwipe(-60, 0, false), true);
assert.equal(settleLayerSwipe(-20, 0, false), false);
assert.equal(settleLayerSwipe(-20, -0.5, false), true);
assert.equal(settleLayerSwipe(-100, 0.5, true), false);

const sampleLayers = [
  { id: 'folder-a', isVisible: true, parentId: null },
  { id: 'child-1', isVisible: true, parentId: 'folder-a' },
  { id: 'child-2', isVisible: false, parentId: 'folder-a' },
  { id: 'other', isVisible: true, parentId: null },
];
const solo1 = computeSoloVisibilityPlan(sampleLayers, 'child-1', null, null);
assert.equal(solo1.activeSoloId, 'child-1');
assert.deepEqual(solo1.updates, [{ id: 'other', isVisible: false }]);

// Apply updates and solo-switch to child-2 (which was hidden originally)
const afterSolo1 = sampleLayers.map((l) => {
  const upd = solo1.updates.find((u) => u.id === l.id);
  return upd ? { ...l, isVisible: upd.isVisible } : l;
});
const solo2 = computeSoloVisibilityPlan(afterSolo1, 'child-2', solo1.activeSoloId, solo1.snapshot);
assert.equal(solo2.activeSoloId, 'child-2');
assert.deepEqual(solo2.updates, [
  { id: 'child-1', isVisible: false },
  { id: 'child-2', isVisible: true },
]);

// Toggle child-2 again restores original snapshot exactly
const afterSolo2 = afterSolo1.map((l) => {
  const upd = solo2.updates.find((u) => u.id === l.id);
  return upd ? { ...l, isVisible: upd.isVisible } : l;
});
const restored = computeSoloVisibilityPlan(afterSolo2, 'child-2', solo2.activeSoloId, solo2.snapshot);
assert.equal(restored.activeSoloId, null);
assert.equal(restored.snapshot, null);
assert.deepEqual(restored.updates, [
  { id: 'child-1', isVisible: true },
  { id: 'child-2', isVisible: false },
  { id: 'other', isVisible: true },
]);
console.log('✓ layerSwipeDrawer geometry & solo/restore passed');

// 3. ThreeFingerScrubDetector & normalizeTouchGestureSettings
assert.equal(normalizeTouchGestureSettings(undefined).threeFingerScrubClear, true);
assert.equal(normalizeTouchGestureSettings({ threeFingerScrubClear: false }).threeFingerScrubClear, false);

const makeThree = (cx: number, cy: number) => new Map<number, { x: number; y: number }>([
  [1, { x: cx - 30, y: cy }],
  [2, { x: cx, y: cy }],
  [3, { x: cx + 30, y: cy }],
]);

const detector = new ThreeFingerScrubDetector();
// Valid scrub: left -> right -> left within 400ms
assert.equal(detector.record(makeThree(200, 200), 0), false);
assert.equal(detector.record(makeThree(140, 202), 80), false);
assert.equal(detector.record(makeThree(220, 198), 180), false);
assert.equal(detector.record(makeThree(150, 201), 280), true);
// Stays latched until reset
assert.equal(detector.record(makeThree(150, 201), 320), true);

// 3-finger swipe down must NOT trigger scrub clear
detector.reset();
assert.equal(detector.record(makeThree(200, 100), 0), false);
assert.equal(detector.record(makeThree(205, 180), 80), false);
assert.equal(detector.record(makeThree(198, 260), 160), false);

// Single-direction horizontal swipe must NOT trigger scrub clear
detector.reset();
assert.equal(detector.record(makeThree(100, 200), 0), false);
assert.equal(detector.record(makeThree(220, 200), 120), false);
assert.equal(detector.record(makeThree(340, 200), 240), false);

// Timeout (> 1400ms) must NOT trigger
detector.reset();
assert.equal(detector.record(makeThree(200, 200), 0), false);
assert.equal(detector.record(makeThree(140, 200), 600), false);
assert.equal(detector.record(makeThree(220, 200), 1200), false);
assert.equal(detector.record(makeThree(150, 200), 1550), false);
console.log('✓ ThreeFingerScrubDetector & settings passed');

// 4. popupPaletteStore: unified editable wheel + brush labels + archetypes
const brushIds = ['b_gpen', 'b_oil', 'b_pencil', 'b_air', 'b_water', 'b_flat', 'b_extra'];
popupWheelActions.reset();
assert.equal(getPopupWheelConfig(), null);
const defaultSlots = resolvePopupWheelSlots(null, brushIds);
assert.equal(defaultSlots.length, 10);
assert.equal(defaultSlots.filter((s) => s.kind === 'brush').length, 6);

// Edit slot, add slot up to max, move slot, remove down to min
popupWheelActions.setSlot(0, { kind: 'action', actionId: 'reference3d' }, brushIds);
assert.deepEqual(getPopupWheelConfig()?.slots[0], { kind: 'action', actionId: 'reference3d' });
assert.ok(memoryStore.has(POPUP_WHEEL_STORAGE_KEY));

assert.equal(popupWheelActions.moveSlot(0, 1, brushIds), true);
assert.deepEqual(getPopupWheelConfig()?.slots[1], { kind: 'action', actionId: 'reference3d' });

assert.equal(popupWheelActions.addSlot({ kind: 'action', actionId: 'mixPad' }, brushIds), true);
assert.equal(popupWheelActions.addSlot({ kind: 'action', actionId: 'toggleMinimal' }, brushIds), true);
assert.equal(getPopupWheelConfig()?.slots.length, POPUP_WHEEL_MAX_SLOTS);
assert.equal(popupWheelActions.addSlot({ kind: 'action', actionId: 'clearLayer' }, brushIds), false);

while ((getPopupWheelConfig()?.slots.length ?? 0) > POPUP_WHEEL_MIN_SLOTS) {
  assert.equal(popupWheelActions.removeSlot(0, brushIds), true);
}
assert.equal(popupWheelActions.removeSlot(0, brushIds), false);

// Preset groups & deleted brush fallback
popupWheelActions.applyGroup('actions', brushIds);
const actionsGroup = getPopupWheelConfig();
assert.equal(actionsGroup?.activeGroupId, 'actions');
assert.ok(actionsGroup?.slots.some((s) => s.kind === 'action' && s.actionId === 'flipX'));
assert.ok(actionsGroup?.slots.some((s) => s.kind === 'action' && s.actionId === 'ruler'));

const normalized = normalizePopupWheelConfig({ slots: [{ kind: 'brush', presetId: 'deleted_brush' }] }, brushIds);
const resolvedFallback = resolvePopupWheelSlots(normalized, ['b_gpen', 'b_oil']);
assert.ok(resolvedFallback.every((s) => s.kind !== 'brush' || s.presetId === 'b_gpen' || s.presetId === 'b_oil'));
assert.ok(buildPresetGroupSlots('sketch', brushIds).length >= POPUP_WHEEL_MIN_SLOTS);

// Brush short badge labels & visual archetypes
assert.equal(shortBrushBadgeLabel('經典油畫厚塗筆 (Thick Impasto)'), '油畫厚塗');
assert.equal(shortBrushBadgeLabel('G-Pen Ink'), 'G-Pen');
assert.equal(
  classifyBrushArchetype({
    name: 'Soft Airbrush',
    properties: { hardness: 0.1, flow: 0.3, isEraser: false, brushType: 'airbrush' } as any,
  }),
  'airbrush',
);
assert.equal(
  classifyBrushArchetype({
    name: 'Thick Oil',
    properties: { hardness: 0.9, flow: 1, colorMixing: 0.6, isEraser: false } as any,
  }),
  'oil',
);
console.log('✓ popupPaletteStore & brush visual identification passed');

// 5. Uniform wheel slot spacing (6..12 slots, zero overlap, strict mobile fit) + floating sliders + glass opacity
for (let count = POPUP_WHEEL_MIN_SLOTS; count <= POPUP_WHEEL_MAX_SLOTS; count++) {
  const gDesktop = computeWheelGeometry(count, 1280, 800, false);
  const pts = computeRadialSlotPositions(gDesktop.paletteRadius, gDesktop.paletteRadius, gDesktop.slotRadius, count);
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % count];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    assert.ok(chord >= gDesktop.slotSize + 8, `Slot overlap at count=${count}: chord=${chord}, size=${gDesktop.slotSize}`);
  }
  const gMobile = computeWheelGeometry(count, 360, 740, false);
  const scaledDiam = gMobile.paletteRadius * 2 * gMobile.scale;
  assert.ok(scaledDiam <= 360 - 20, `Mobile 360px wheel overflow at count=${count}: ${scaledDiam}`);
  const pos = computePopupPalettePosition(20, 40, gMobile.paletteRadius * gMobile.scale, 360, 740, 14);
  assert.ok(pos.cx - gMobile.paletteRadius * gMobile.scale >= 0);
  assert.ok(pos.cx + gMobile.paletteRadius * gMobile.scale <= 360.5);
}

workspaceModeActions.resetForTests();
assert.equal(getWorkspaceModeState().desktopMinimal.modules.sideSliders, true);
assert.equal(getWorkspaceModeState().floatingSliders.enabled, false);
workspaceModeActions.setFloatingSliders({ enabled: true, pos: { x: 120, y: 180 } });
assert.equal(getWorkspaceModeState().floatingSliders.enabled, true);
assert.deepEqual(getWorkspaceModeState().floatingSliders.pos, { x: 120, y: 180 });

assert.equal(isGlassSurface('liquid-glass'), true);
assert.equal(isGlassSurface('chromatic-glass'), true);
assert.equal(isGlassSurface('frosted-matte'), true);
assert.equal(isGlassSurface('solid'), false);
assert.equal(clampGlassOpacity(0.05), 0.2);
assert.equal(clampGlassOpacity(1.5), 0.95);
assert.equal(clampGlassOpacity(0.42), 0.42);
console.log('✓ wheel geometry, floating sliders & glass opacity checks passed');
console.log('ALL v1.9.0 M1 UNIT CHECKS PASSED');
