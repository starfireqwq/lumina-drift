import assert from 'node:assert/strict';
import test from 'node:test';
import { inBrowser } from './mobile-browser.mts';
import { SmartPalmRejector } from '../src/engine/touchGestures';

test('pen contact and hover block painting independently of gesture admission', () => {
  const palm = new SmartPalmRejector();
  palm.noteStylus({ buttons: 1, timeStamp: 1 }, 'down');
  palm.noteStylus({ buttons: 0, timeStamp: 100 }, 'up');
  palm.noteStylus({ buttons: 0, timeStamp: 120 }, 'move');
  for (const mode of ['smart', 'stylus-only'] as const) {
    for (const width of [38, 42, 48, 55, 64]) {
      const finger = { pointerType: 'touch', width, height: 55, timeStamp: 150 };
      assert.equal(palm.isPalm(finger, mode), false);
      assert.notEqual(palm.decide(finger, mode), 'allow');
    }
    const hand = { pointerType: 'touch', width: 94, height: 81, timeStamp: 4000 };
    assert.equal(palm.isPalm(hand, mode), true);
    assert.notEqual(palm.decide(hand, mode), 'allow');
  }
  assert.equal(palm.decide({ pointerType: 'touch', width: 52, timeStamp: 900 }, 'smart'), 'allow');
});

test('mounted pointer hook, camera frame, native gesture guards, pinch and interruption recovery', async () => {
  const result = await inBrowser(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { I18nProvider } from './src/context/I18nContext';
    import { zhTW } from './src/locales/zh-TW';
    import { useCanvasPointer } from './src/components/workspace/tools/useCanvasPointer';
    import { CameraFrameOverlay } from './src/components/CameraFrameOverlay';
    import { ArcTrackerOverlay } from './src/components/ArcTrackerOverlay';
    import { CanvasViewport } from './src/engine/Viewport';
    import { updateTouchGestureSettings } from './src/engine/touchGestures';
    import { setPressureTouchAsStylus } from './src/engine/inputPreferences';
  `, async () => {
    const h = React.createElement;
    const root = createRoot(document.getElementById('root'));
    const viewport = new CanvasViewport(800, 600);
    const layer = { id: 'cel', layerType: 'raster' };
    const ref = current => ({ current });
    const surface = ref(null), overlay = ref(false);
    const noop = () => {};
    let handler, prepare, drawing = false, held = false;
    const actions = [], marks = [];
    const ctx = {
      currentTool: 'brush', activeLayer: layer, activeLayerRef: ref(layer), layers: [layer], brushProps: { size: 3 },
      canEditPixels: () => true, rejectAdjustmentPixels: () => false, warn: noop, requestRender: noop,
      viewportRef: ref(viewport), layerManagerRef: ref(null), blockCanvasPaintForOverlayRef: overlay,
      shapeGraphicRef: ref(null), selectionEngineRef: ref(null),
      strokePipelineRef: ref({ getIsDrawing: () => drawing, setActiveLayer: noop }),
    };
    const tools = {
      brush: {
        pendingPick: ref(null),
        start: () => { drawing = true; actions.push('start'); },
        finish: () => { drawing = false; actions.push('finish'); },
        interrupt: () => { drawing = false; }, isHolding: () => held,
        cancel: () => { actions.push('cancel'); drawing = false; },
      },
      transform: { endGroupDrag: noop, moveGroupDrag: noop },
      selection: { cancelMarquee: noop, cancelSelectionMove: noop, isQuickMaskActive: noop,
        finishQuickMaskStroke: noop, finishSelectBrush: noop },
      fill: { cancelPaintUnfilled: noop, isLassoFill: noop },
      vector: { isVectorDragTool: noop, finishDrag: noop, cancelDrag: noop },
      liquify: { finish: noop, isActive: noop, move: noop, cancel: noop }, shapes: { finish: noop, cancel: noop },
    };
    const deps = {
      containerRef: surface, filterModalOpenRef: ref(false), radialMenuOpenRef: ref(false), desktopPopupOpenRef: ref(false),
      updateBrushCursor: noop, hideBrushCursor: noop, setEraserHover: noop, emitCursor: noop,
      prepareAnimationStroke: () => prepare, undo: () => actions.push('undo'), redo: () => actions.push('redo'),
      onToggleFullscreen: () => actions.push('four'),
    };
    function Surface() {
      handler = useCanvasPointer(ctx, tools, deps);
      return h('div', { ref: surface, style: { touchAction: 'none' }, onPointerDown: handler.handlePointerDown,
        onPointerMove: handler.handlePointerMove, onPointerUp: handler.handlePointerUp,
        onPointerCancel: handler.handlePointerUp, onLostPointerCapture: handler.handleLostPointerCapture },
        h('div', { id: 'arc' }, h(ArcTrackerOverlay, { width: 800, height: 600, currentFrame: 0, marking: true,
          tracks: [{ id: 'arc', name: 'path', visible: true, points: [], color: '#abcdef' }],
          onPointChange: (id, point) => marks.push(point) })),
        h(CameraFrameOverlay, { interactive: true, cameraMeta: { width: 640, height: 480 }, currentFrame: 0,
          canvasWidth: 800, canvasHeight: 600, compactViewport: true, onCommitKeyframes: noop,
          canvasToScreen: (x, y) => ({ x, y }), screenToCanvas: (x, y) => ({ x, y }) }));
    }
    flushSync(() => root.render(h(I18nProvider, { initialLanguage: 'zh-TW', initialTranslations: zhTW }, h(Surface))));
    const node = surface.current;
    const frame = node.querySelector('[data-testid="camera-frame-drag-body"]');
    let target = frame;
    if (!frame) throw Error('Missing editable camera frame');
    const check = (condition, message) => { if (!condition) throw Error(message + ' ' + JSON.stringify(actions)); };
    const native = kind => {
      const e = new Event(kind, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'touches', { value: [{}, {}] });
      node.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const kinds = ['gesturestart', 'gesturechange', 'gestureend', 'touchstart', 'touchmove'];
    check(kinds.every(native), 'native gesture not prevented');
    const send = (type, id, x, y = 100, pointerType = 'touch', width = id % 2 ? 42 : 55) => {
      const buttons = type === 'pointerdown' || type === 'pointermove' ? 1 : 0;
      (pointerType === 'pen' ? node : target).dispatchEvent(new PointerEvent(type, { pointerType, pointerId: id, isPrimary: true, bubbles: true,
        cancelable: true, clientX: x, clientY: y, width, height: width, buttons, button: 0, pressure: buttons ? 0.7 : 0 }));
    };
    const down = id => send('pointerdown', id, id * 100);
    const up = id => send('pointerup', id, id * 100);
    const tap = (count, action) => {
      const before = actions.length;
      for (let id = 1; id <= count; id++) down(id);
      for (let id = count; id > 0; id--) up(id);
      check(actions.length === before + 1 && actions.at(-1) === action && !handler.hasActivePointer(), action);
    };
    const pinch = () => {
      const before = actions.length;
      viewport.setState({ zoom: 1, rotation: 0 });
      down(1); down(2);
      send('pointermove', 2, 290, 180);
      check(viewport.getState().zoom > 1.5 && viewport.getState().rotation > 0.2, 'pinch and twist');
      send('pointermove', 2, 164);
      check(viewport.getState().zoom < 0.8, 'pinch inward');
      up(2); up(1);
      check(before === actions.length && !handler.hasActivePointer(), 'pinch fired tap');
    };
    const pen = type => send(type, 90, 123, 100, 'pen', 1);
    setPressureTouchAsStylus(true);
    pen('pointerdown'); pen('pointerup');
    check(actions.join() === 'start,finish', 'pen stroke');
    send('pointerdown', 9, 130, 120, 'touch', 95);
    down(1); up(1); up(9);
    check(actions.length === 2, 'resting palm');
    for (const palmRejectionMode of ['smart', 'stylus-only']) {
      for (const singleFingerMode of ['draw', 'pan']) {
        updateTouchGestureSettings({ palmRejectionMode, singleFingerMode, quickPinchToFit: false });
        pinch(); tap(2, 'undo'); tap(3, 'redo'); tap(4, 'four');
      }
    }
    target = node.querySelector('#arc svg');
    tap(2, 'undo'); pinch();
    check(marks.length === 0, 'gesture unexpectedly marked a point');
    down(1); up(1);
    check(marks.length === 1, 'single finger marking');
    target = frame;
    overlay.current = true;
    const z = viewport.getState().zoom;
    down(1); send('pointermove', 1, 112);
    await new Promise(resolve => setTimeout(resolve, 175));
    down(2); send('pointermove', 2, 192); up(1); send('pointermove', 2, 212); up(2);
    check(actions.at(-1) === 'undo' && viewport.getState().zoom === z, 'tap wobble');
    pinch(); overlay.current = false;
    for (const cause of ['pointercancel', 'lostpointercapture', 'blur', 'visibilitychange', 'touchend']) {
      const before = actions.length;
      down(1); down(2);
      if (cause === 'blur') window.dispatchEvent(new Event(cause));
      else if (cause === 'visibilitychange') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event(cause));
        delete document.hidden;
      } else if (cause === 'touchend') {
        node.dispatchEvent(new TouchEvent(cause));
        await new Promise(resolve => setTimeout(resolve, 5));
      } else send(cause, 1, 100);
      up(2);
      check(actions.length === before && !handler.hasActivePointer(), cause);
      pinch(); tap(2, 'undo');
    }
    down(1); down(2); pen('pointerdown'); pen('pointerup'); up(2); up(1);
    check(actions.at(-1) === 'undo', 'interleaved pen');
    pen('pointerdown'); down(1); pen('lostpointercapture'); down(2); up(2); up(1);
    check(actions.at(-1) === 'undo', 'lost pen');
    pen('pointerdown'); pen('pointercancel'); pinch(); tap(2, 'undo');
    pen('pointerdown');
    node.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 90, pointerType: 'pen', buttons: 0 }));
    check(!handler.hasActivePointer(), 'hover left a stuck pen');
    down(1); tap(2, 'undo');
    viewport.pinchAt(5, 5, NaN);
    check(Number.isFinite(viewport.getState().zoom), 'invalid pinch factor');
    held = true; pinch(); tap(2, 'undo'); held = false;
    let ready;
    prepare = new Promise(resolve => { ready = resolve; });
    pen('pointerdown'); pen('pointerup');
    const pending = actions.length;
    down(1); down(2); up(1); up(2);
    check(actions.length === pending, 'undo beat queued stroke');
    ready(layer); await prepare;
    check(actions.slice(-3).join() === 'start,finish,undo', 'late stroke');
    root.unmount();
    check(kinds.every(kind => !native(kind)), 'listeners survived unmount');
    return actions;
  });
  assert.ok(!result.includes('cancel'));
  assert.equal(result.filter(a => a === 'redo').length, 4);
  assert.equal(result.filter(a => a === 'four').length, 4);
});
