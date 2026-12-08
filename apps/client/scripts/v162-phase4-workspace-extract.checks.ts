import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteRender } from '../src/components/workspace/renderProbe';
import { createCursorSelectorSnapshot, type CursorTelemetrySnapshot } from '../src/components/workspace/workspaceRuntimeStore';

interface RenderProbe {
  enabled: boolean;
  counts?: Record<string, number>;
}

export function runV162Phase4WorkspaceExtractChecks() {
  const cursor: CursorTelemetrySnapshot = { x: 10.1, y: 20.2, pressure: 0.2, pointerType: 'pen', visible: true };
  const selectObject = createCursorSelectorSnapshot(({ x }) => ({ x }));
  assert.strictEqual(selectObject(cursor), selectObject(cursor));

  const selectPosition = createCursorSelectorSnapshot(({ x, y }) => `X ${Math.round(x)}  Y ${Math.round(y)}`);
  const position = selectPosition(cursor);
  assert.strictEqual(selectPosition({ ...cursor, pressure: 0.8 }), position);
  assert.strictEqual(selectPosition({ ...cursor, x: 10.3 }), position);
  assert.notStrictEqual(selectPosition({ ...cursor, x: 11 }), position);

  const globals = globalThis as typeof globalThis & { __atelierRenderProbe?: RenderProbe };
  const original = globals.__atelierRenderProbe;

  try {
    const disabled: RenderProbe = { enabled: false };
    globals.__atelierRenderProbe = disabled;
    noteRender('CanvasWorkspace');
    assert.equal(disabled.counts, undefined);

    const counts = { CanvasWorkspace: 4 };
    disabled.counts = counts;
    noteRender('CanvasWorkspace');
    noteRender('LayerPanel');
    assert.equal(disabled.counts, counts);
    assert.deepEqual(counts, { CanvasWorkspace: 4 });

    const enabled: RenderProbe = { enabled: true };
    globals.__atelierRenderProbe = enabled;
    noteRender('CanvasWorkspace');
    noteRender('CanvasWorkspace');
    noteRender('LayerPanel');
    assert.equal(enabled.counts?.CanvasWorkspace, 2);
    assert.equal(enabled.counts?.LayerPanel, 1);
  } finally {
    if (original === undefined) delete globals.__atelierRenderProbe;
    else globals.__atelierRenderProbe = original;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runV162Phase4WorkspaceExtractChecks();
  console.log('ok');
}
