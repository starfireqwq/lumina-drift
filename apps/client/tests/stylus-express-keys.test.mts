import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getExpressKeySettings, rememberPenButton, resetExpressKeyBindings, signalFromStylusAction,
} from '../src/engine/input/tabletExpressKeys';
import { inBrowser } from './mobile-browser.mts';

test('pen buttons pair down and up without capturing a release or holding a double tap', () => {
  resetExpressKeyBindings();
  const labels = { primary: 'A', secondary: 'B', tertiary: 'C', tail: 'D', spotlight: 'E', doubleTap: 'twice' };
  const signal = (phase: 'down' | 'up' | 'double_tap') => signalFromStylusAction({ button: 'tertiary', phase, keyCode: 310 }, labels)!;
  const up = signal('up');
  const down = signal('down');
  const twice = signal('double_tap');
  assert.deepEqual([up.id, up.phase, down.id, down.phase], ['pen:tertiary', 'up', 'pen:tertiary', 'down']);
  assert.deepEqual([twice.id, twice.label, twice.phase], ['pen:tertiary:double', 'C · twice', undefined]);
  rememberPenButton(up);
  assert.deepEqual(getExpressKeySettings().bindings, []);
  rememberPenButton(down);
  rememberPenButton(up);
  assert.deepEqual(getExpressKeySettings().bindings, [{ id: 'pen:tertiary', label: 'C', kind: 'key', actionId: '' }]);
});

test('native side keys use spring shortcuts and protect pen contacts before the tool renders', async () => {
  await inBrowser(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { I18nProvider } from './src/context/I18nContext';
    import { zhTW } from './src/locales/zh-TW';
    import { TabletExpressKeysLayer } from './src/components/tablet/TabletExpressKeysLayer';
    import { useCanvasPointer } from './src/components/workspace/tools/useCanvasPointer';
    import { createWorkspaceKeyboardHandlers } from './src/components/workspace/useWorkspaceKeyboardShortcuts';
    import { setSpringToolKeysEnabled } from './src/engine/inputPreferences';
    import { getHeldPenAction, setExpressKeyCaptureActive, upsertExpressKeyBinding } from './src/engine/input/tabletExpressKeys';
  `, async () => {
    const h = React.createElement;
    const root = createRoot(document.getElementById('root')!);
    const ref = <T,>(current: T) => ({ current });
    const noop = () => {};
    const off = () => false;
    const check = (condition: boolean, message: string) => { if (!condition) throw Error(message); };
    const layer = { id: 'cel', layerType: 'raster' };
    const surface = ref<HTMLDivElement | null>(null);
    const currentToolRef = ref('brush');
    const selectTool = (tool: string) => { currentToolRef.current = tool; };
    const ctx = {
      currentTool: 'brush', activeLayer: layer, layers: [layer], brushProps: { size: 3 },
      viewportRef: ref({ screenToCanvas: () => ({ x: 40, y: 50 }) }), strokePipelineRef: ref(null),
      layerManagerRef: ref(null), selectionEngineRef: ref(null), shapeGraphicRef: ref(null),
      canEditPixels: () => true, rejectAdjustmentPixels: off, requestRender: noop, warn: noop,
    };
    let picked = 0;
    let undone = 0;
    const strokes: string[] = [];
    const tools = {
      brush: {
        pendingPick: ref(null),
        pickColor: () => { picked++; },
        start: (_event: PointerEvent, _point: unknown, _layer: unknown, props?: { isEraser?: boolean }) => {
          strokes.push(props?.isEraser ? 'eraser' : 'brush');
        },
        finish: noop, isHolding: off,
      },
      selection: { isQuickMaskActive: off, finishQuickMaskStroke: off, finishSelectBrush: off },
      fill: { isLassoFill: off }, vector: { isVectorDragTool: off, finishDrag: off },
      liquify: { finish: off }, shapes: { finish: off }, transform: { endGroupDrag: noop },
    };
    const deps = {
      containerRef: surface, filterModalOpenRef: ref(false), radialMenuOpenRef: ref(false),
      desktopPopupOpenRef: ref(false), updateBrushCursor: noop, hideBrushCursor: noop,
      setEraserHover: noop, emitCursor: noop, setCurrentTool: selectTool,
    };
    let pointer: ReturnType<typeof useCanvasPointer>;
    function Surface() {
      pointer = useCanvasPointer(ctx, tools, deps);
      return h('div', { ref: surface, onPointerDown: pointer.handlePointerDown, onPointerUp: pointer.handlePointerUp });
    }
    const keys = createWorkspaceKeyboardHandlers({
      ...deps, currentToolRef, renderBlocked: off, webglRecoveryCanvasIdRef: ref(null), canvasId: 'test',
      autoActionBusyRef: ref(false), resizeModalOpenRef: ref(false), transformLayerIdRef: ref(null),
      getActiveFlipKeyCode: () => null, animEngineRef: ref(null), animProKeysRef: ref({ endScrub: noop }),
      shortcutActionsRef: ref({
        getToolSnapshot: () => ({ tool: currentToolRef.current }), hasActivePointer: () => pointer.hasActivePointer(),
        activateCategoryShortcut: selectTool, selectTool, selectionKey: off, vectorKey: off,
        selection: { has: off, canPaste: off }, undo: () => { undone++; },
      }),
    });
    window.addEventListener('keydown', keys.handleKeyDown);
    window.addEventListener('keyup', keys.handleKeyUp);
    window.addEventListener('blur', keys.handleWindowBlur);
    flushSync(() => root.render(h(I18nProvider, { initialLanguage: 'zh-TW', initialTranslations: zhTW },
      h(React.Fragment, null, h(TabletExpressKeysLayer), h(Surface)))));

    const bind = (actionId: string) => upsertExpressKeyBinding({ id: 'pen:primary', kind: 'key', label: 'A', actionId });
    const stylus = (phase: 'down' | 'up' | 'double_tap') => window.dispatchEvent(new CustomEvent('lumina-stylus-action', {
      detail: { button: 'primary', phase, keyCode: 308 },
    }));
    const contact = (type: 'pointerdown' | 'pointerup', buttons = type === 'pointerdown' ? 1 : 0) => {
      surface.current!.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', isPrimary: true,
        button: 0, buttons, pressure: buttons ? 0.7 : 0, clientX: 40, clientY: 50,
      }));
    };
    let now = 100;
    Object.defineProperty(performance, 'now', { value: () => now });
    setSpringToolKeysEnabled(true);
    bind('tool_eraser');
    stylus('down');
    check(currentToolRef.current === 'eraser', 'side-key down did not select the eraser');
    now += 250;
    stylus('up');
    check(currentToolRef.current === 'brush', 'a 250 ms hold did not restore the brush');

    stylus('down');
    contact('pointerdown');
    check(strokes.join() === 'eraser', 'the first contact did not erase while the rendered tool was still the brush');
    contact('pointerup');
    stylus('up');
    check(currentToolRef.current === 'brush', 'using the eraser during a short hold did not restore the brush');

    stylus('down');
    stylus('up');
    check(currentToolRef.current === 'eraser', 'a short tap did not keep the eraser selected');
    selectTool('brush');
    stylus('double_tap');
    check(currentToolRef.current === 'eraser' && !getHeldPenAction(), 'the double tap did not execute as one shot');

    selectTool('brush');
    bind('tool_eyedropper');
    contact('pointerdown', 3);
    contact('pointerup');
    check(picked === 1 && strokes.join() === 'eraser', 'a pen contact before the native down painted instead of sampling');
    stylus('down');
    contact('pointerdown');
    contact('pointerup');
    check(picked === 2 && strokes.join() === 'eraser', 'a held eyedropper without pointer button bits painted instead of sampling');
    bind('action_undo');
    setExpressKeyCaptureActive(true);
    stylus('up');
    check(currentToolRef.current === 'brush' && !getHeldPenAction(), 'release lost its original action after rebinding during capture');
    setExpressKeyCaptureActive(false);

    stylus('down');
    stylus('down');
    contact('pointerdown');
    contact('pointerup');
    check(undone === 1 && strokes.join() === 'eraser', 'undo repeated or caused a brush stroke');
    window.dispatchEvent(new Event('blur'));
    check(!getHeldPenAction(), 'window blur left a side key held');
    bind('tool_eraser');
    stylus('down');
    now += 250;
    flushSync(() => root.unmount());
    check(currentToolRef.current === 'brush' && !getHeldPenAction(), 'unmount left a side key held');
  });
});
