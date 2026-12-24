import test from 'node:test';
import assert from 'node:assert/strict';
import { StrokePipeline } from '../src/engine/StrokePipeline';

const event = (type: string, x: number, t: number, buttons = 1) => ({
  type, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: x, clientY: 100, pressure: buttons ? 0.5 : 0,
  tiltX: 0, tiltY: 0, twist: 0, width: 1, height: 1, timeStamp: t, shiftKey: false, isTrusted: true, getCoalescedEvents: () => [],
}) as unknown as PointerEvent;

function setup() {
  const drawnOn: string[] = [], sent: Array<string | undefined> = [];
  const props = { color: '#111111', size: 20, minSize: 1, opacity: 1, flow: 1, hardness: 0.9, spacing: 0.08, stabilizerLevel: 0,
    isEraser: false, customBrushUrl: null, pressureCurve: 'linear', brushType: 'normal', antiAlias: 'Crisp', snapToRuler: false };
  const brush = { getProperties: () => props, setMixerTileReader: () => {}, resetStrokeState: () => {}, canBatchStrokeDabs: () => true,
    needsWholeLayer: () => false, stampDabs: (target: { id: string }) => { drawnOn.push(target.id); } };
  const layers = { markInteractive: () => {}, getLayerItem: (id: string) => ({ model: { id, alphaLocked: false } }), drawTarget: (id: string) => ({ id }),
    readStrokeInk: () => Promise.resolve([]), releaseStrokeInk: () => {}, readTileSync: () => null, editedSparseTiles: () => [], revertToPingPong: () => {} };
  const view = { screenToCanvas: (x: number, y: number) => ({ x, y }), getState: () => ({ zoom: 1 }) };
  const pipeline = new StrokePipeline(brush as never, layers as never, view as never, { onCommitStroke: (d) => { sent.push(d.layerId); } });
  pipeline.setActiveLayer('cel-1');
  const stroke = (t: number, during?: () => void) => {
    pipeline.handlePointerDown(event('pointerdown', 100, t));
    pipeline.handlePointerMove(event('pointermove', 140, t + 16)); pipeline.renderFrame();
    during?.();
    pipeline.handlePointerMove(event('pointermove', 200, t + 32)); pipeline.renderFrame();
  };
  return { pipeline, drawnOn, sent, stroke, up: (t: number) => pipeline.handlePointerUp(event('pointerup', 200, t, 0)) };
}

test('a stroke stays on the layer it was started on when another one is selected meanwhile', () => {
  const { pipeline, drawnOn, sent, stroke, up } = setup();
  stroke(1000, () => pipeline.setActiveLayer('cel-2'));
  up(1048);
  assert.deepEqual([...new Set(drawnOn)], ['cel-1']);
  assert.deepEqual(sent, ['cel-1']);
  drawnOn.length = 0;
  stroke(2000);
  up(2048);
  assert.deepEqual([...new Set(drawnOn)], ['cel-2'], 'the next stroke goes to the layer selected since');
  assert.deepEqual(sent, ['cel-1', 'cel-2']);
});

test('a cancelled stroke lets go of its layer, and selecting the same layer again changes nothing', () => {
  const { pipeline, drawnOn, sent, stroke, up } = setup();
  stroke(1000, () => pipeline.setActiveLayer('cel-2'));
  pipeline.cancelStroke();
  drawnOn.length = 0;
  stroke(2000, () => { pipeline.setActiveLayer('cel-3'); pipeline.setActiveLayer('cel-2'); });
  up(2048);
  stroke(3000);
  up(3048);
  assert.deepEqual([...new Set(drawnOn)], ['cel-2']);
  assert.deepEqual(sent, ['cel-2', 'cel-2']);
});
