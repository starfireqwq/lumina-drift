import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { computeStrokeBounds, type LayerModel, type VectorStroke } from '@atelier/shared';
import { LocalMcpServer } from '../electron/mcpServer.ts';
import { assertMcpToolAllowed, MCP_READ_ONLY_TOOLS, MCP_WRITE_TOOLS } from '../src/plugins/pluginV3Policy.ts';
import { executeMcpCanvasTool, type McpCanvasHostExtras } from '../src/plugins/pluginV3Client.ts';
import { SketchCleanupPipeline } from '../src/engine/sketchCleanup.ts';
import { planCleanupBatch, runCleanupBatch, type CleanupRecord } from '../src/engine/sketchCleanupBatch.ts';

function drawHollowBox(buf: Uint8Array, w: number, x0: number, y0: number, bw: number, bh: number, thickness = 2) {
  for (let y = y0; y < y0 + bh; y++) {
    for (let x = x0; x < x0 + bw; x++) {
      const border = x < x0 + thickness || x >= x0 + bw - thickness || y < y0 + thickness || y >= y0 + bh - thickness;
      if (!border) continue;
      const o = (y * w + x) * 4;
      buf[o] = 20; buf[o + 1] = 20; buf[o + 2] = 25; buf[o + 3] = 255;
    }
  }
}

function fillInterior(buf: Uint8Array, w: number, x0: number, y0: number, bw: number, bh: number, rgba: [number, number, number, number]) {
  for (let y = y0; y < y0 + bh; y++) {
    for (let x = x0; x < x0 + bw; x++) {
      const o = (y * w + x) * 4;
      buf[o] = rgba[0]; buf[o + 1] = rgba[1]; buf[o + 2] = rgba[2]; buf[o + 3] = rgba[3];
    }
  }
}

function createMemoryTx(width: number, height: number, initial: Record<string, Uint8Array>, selectionMask?: Uint8Array) {
  const layers = new Map<string, Uint8Array>(Object.entries(initial));
  let seq = 1;
  const tx = {
    createRpcHandler: () => async (method: string, params: Record<string, unknown>, buffer?: ArrayBuffer) => {
      if (method === 'layers.getActive') return { result: { id: layers.keys().next().value } };
      if (method === 'layers.create') {
        const id = `created_${seq++}`;
        layers.set(id, new Uint8Array(width * height * 4));
        return { result: { id, name: params.name ?? id } };
      }
      if (method === 'selection.getInfo') return { result: { hasSelection: !!selectionMask } };
      if (method === 'selection.readMask' || method === 'pixels.read') {
        const channels = method === 'selection.readMask' ? 1 : 4;
        const r = params.rect as { x: number; y: number; width: number; height: number };
        const out = new Uint8Array(r.width * r.height * channels);
        if (method === 'selection.readMask' && !selectionMask) throw new Error('Missing selection mask');
        const layer = channels === 1 ? selectionMask : layers.get(String(params.layerId));
        if (!layer) throw new Error(`Missing layer ${String(params.layerId)}`);
        for (let row = 0; row < r.height; row++) {
          const srcOff = ((r.y + row) * width + r.x) * channels;
          out.set(layer.subarray(srcOff, srcOff + r.width * channels), row * r.width * channels);
        }
        return { result: r, buffer: out.buffer };
      }
      if (method === 'pixels.write') {
        const layer = layers.get(String(params.layerId));
        if (!layer) throw new Error(`Missing layer ${String(params.layerId)}`);
        const p = params.patch as { x: number; y: number; width: number; height: number };
        const bytes = new Uint8Array(buffer!);
        for (let row = 0; row < p.height; row++) {
          const dstOff = ((p.y + row) * width + p.x) * 4;
          layer.set(bytes.subarray(row * p.width * 4, (row + 1) * p.width * 4), dstOff);
        }
        return { result: p };
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };
  return { tx: tx as never, layers };
}

function canvasRunner(t: TestContext, width: number, height: number) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { atelierDesktop: { isElectron: true, pluginV3: {} } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window'); });
  return (tx: ReturnType<typeof createMemoryTx>['tx'], toolName: string, args: Record<string, unknown>, hostExtras?: McpCanvasHostExtras) =>
    executeMcpCanvasTool({ tx, toolName, args, hostExtras, canvasInfo: { width, height, dpi: 300, tileSize: 256 },
      allowWrite: true, isCollaborativeRoom: false });
}

function vectorLine(layerId: string, points: number[][], baseWidth = 1): VectorStroke {
  const anchors = points.map(([x, y]) => ({ x, y, width: baseWidth, pressure: 1 }));
  return { id: layerId + '-stroke', layerId, createdAt: 1, color: '#000000', opacity: 1,
    baseWidth, anchors, bounds: computeStrokeBounds(anchors) };
}

test('advanced animation, camera and layer effects tools obey policy and server registry', async () => {
  const newWrite = ['animation.inbetween', 'animation.auto_color', 'animation.create_folder', 'animation.add_cel', 'camera.set', 'layers.set_effects'] as const;
  assert.ok((MCP_READ_ONLY_TOOLS as readonly string[]).includes('camera.get_state'));
  for (const tool of newWrite) {
    assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes(tool));
    assert.throws(() => assertMcpToolAllowed(tool, false), /read-only/);
    assert.doesNotThrow(() => assertMcpToolAllowed(tool, true));
  }
  const srv = new LocalMcpServer(async () => ({}));
  const status = await srv.start({ allowWrite: true });
  try {
    assert.ok((status.toolCount ?? 0) >= 48);
  } finally {
    await srv.stop();
  }
});

test('animation.inbetween draws centered mid-frame pixels between two keyframe layers', async () => {
  const width = 96, height = 64;
  const frameA = new Uint8Array(width * height * 4);
  const frameB = new Uint8Array(width * height * 4);
  drawHollowBox(frameA, width, 12, 16, 24, 24, 2);
  drawHollowBox(frameB, width, 56, 16, 24, 24, 2);
  const { tx, layers } = createMemoryTx(width, height, { keyA: frameA, keyB: frameB });
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const out = await executeMcpCanvasTool({
      tx,
      canvasInfo: { width, height, dpi: 300, tileSize: 256 },
      toolName: 'animation.inbetween',
      args: { fromLayerId: 'keyA', toLayerId: 'keyB', t: 0.5, namePrefix: 'Mid' },
      allowWrite: true,
      isCollaborativeRoom: false,
    });
    assert.equal(out.mutated, true);
    const res = out.result as { createdLayerIds: string[]; targetLayerIds: string[] };
    assert.equal(res.createdLayerIds.length, 1);
    const mid = layers.get(res.targetLayerIds[0])!;
    let sumX = 0, count = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (mid[(y * width + x) * 4 + 3] > 60) { sumX += x; count++; }
      }
    }
    assert.ok(count > 40, `Expected non-empty in-between line pixels, got ${count}`);
    const centroidX = sumX / count;
    assert.ok(centroidX > 36 && centroidX < 56, `Expected mid-frame centroid near ~46, got ${centroidX.toFixed(1)}`);
    const explicitRaster = await executeMcpCanvasTool({
      tx, canvasInfo: { width, height, dpi: 300, tileSize: 256 }, toolName: 'animation.inbetween',
      args: { fromLayerId: 'keyA', toLayerId: 'keyB', outputFormat: 'raster' },
      allowWrite: true, isCollaborativeRoom: false,
    });
    const rasterResult = explicitRaster.result as typeof res;
    assert.deepEqual(Object.keys(rasterResult), Object.keys(res));
    assert.deepEqual(layers.get(rasterResult.targetLayerIds[0]), mid);
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});

test('animation.auto_color transfers closed-region colors to next frame with zero background leak', async () => {
  const width = 96, height = 64;
  const refLine = new Uint8Array(width * height * 4);
  const refColor = new Uint8Array(width * height * 4);
  const nextLine = new Uint8Array(width * height * 4);
  // Two closed boxes: left red, right blue, shifted slightly right in next frame
  drawHollowBox(refLine, width, 12, 16, 26, 26, 2);
  drawHollowBox(refLine, width, 52, 16, 26, 26, 2);
  fillInterior(refColor, width, 14, 18, 22, 22, [220, 40, 40, 255]);
  fillInterior(refColor, width, 54, 18, 22, 22, [40, 90, 230, 255]);

  drawHollowBox(nextLine, width, 16, 16, 26, 26, 2);
  drawHollowBox(nextLine, width, 56, 16, 26, 26, 2);

  const { tx, layers } = createMemoryTx(width, height, { refLine, refColor, nextLine });
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const out = await executeMcpCanvasTool({
      tx,
      canvasInfo: { width, height, dpi: 300, tileSize: 256 },
      toolName: 'animation.auto_color',
      args: {
        referenceLineLayerId: 'refLine',
        referenceColorLayerId: 'refColor',
        targetLineLayerIds: ['nextLine'],
      },
      allowWrite: true,
      isCollaborativeRoom: false,
    });
    assert.equal(out.mutated, true);
    const res = out.result as { frames: Array<{ colorLayerId: string; filledRegions: number }> };
    assert.equal(res.frames.length, 1);
    assert.equal(res.frames[0].filledRegions, 2);
    const colored = layers.get(res.frames[0].colorLayerId)!;
    const sample = (x: number, y: number) => Array.from(colored.slice((y * width + x) * 4, (y * width + x + 1) * 4));
    const leftPx = sample(28, 28);
    const rightPx = sample(68, 28);
    const bgPx = sample(2, 2);
    assert.ok(leftPx[0] > 180 && leftPx[2] < 80 && leftPx[3] === 255, `Expected red in left box, got ${leftPx}`);
    assert.ok(rightPx[2] > 180 && rightPx[0] < 80 && rightPx[3] === 255, `Expected blue in right box, got ${rightPx}`);
    assert.deepEqual(bgPx, [0, 0, 0, 0], 'Background must remain completely unpainted (zero leak)');
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});

test('vector in-betweens retain the corner join and report strokes for native and pixel output', async t => {
  const width = 160, height = 120;
  const run = canvasRunner(t, width, height);
  const blank = new Uint8Array(width * height * 4);
  const { tx, layers } = createMemoryTx(width, height, { first: blank, last: blank.slice(), target: blank.slice() });
  const keys: Record<string, VectorStroke[]> = {
    first: [vectorLine('first', [[10, 6], [35, 84], [60, 6]])],
    last: [vectorLine('last', [[26, 6], [51, 84], [76, 6]])],
  };
  const calls: Parameters<NonNullable<McpCanvasHostExtras['createVectorLayer']>>[0][] = [];
  const extras: McpCanvasHostExtras = {
    getVectorStrokes: id => keys[id],
    createVectorLayer: async input => {
      calls.push(input);
      return { layerId: 'mid-vector', name: input.name };
    },
  };
  const args = { fromLayerId: 'first', toLayerId: 'last', outputFormat: 'vector', namePrefix: 'Mid' };
  const native = await run(tx, 'animation.inbetween', args, extras);
  assert.equal(native.mutated, true);
  assert.deepEqual(native.result, {
    createdLayerIds: ['mid-vector'], targetLayerIds: ['mid-vector'], fractions: [0.5],
    matchedRatio: [1, 1], gapsCount: 0, outputFormat: 'vector', strokeCounts: [1],
  });
  assert.equal(calls[0].name, 'Mid');
  assert.equal(calls[0].strokes[0].lineJoin, 'miter');
  assert.ok(calls[0].rgba.some((value, index) => index % 4 === 3 && value > 0));
  const intoTarget = await run(tx, 'animation.inbetween', { ...args, targetLayerId: 'target' }, extras);
  assert.equal(calls.length, 1);
  assert.deepEqual((intoTarget.result as { createdLayerIds: string[] }).createdLayerIds, []);
  assert.ok(layers.get('target')!.some((value, index) => index % 4 === 3 && value > 0));
  const fallback = await run(tx, 'animation.inbetween', args, { getVectorStrokes: extras.getVectorStrokes });
  assert.deepEqual((fallback.result as { strokeCounts: number[] }).strokeCounts, [1]);
  assert.deepEqual(layers.get('created_1'), layers.get('target'));
  await assert.rejects(run(tx, 'animation.inbetween', { ...args, outputFormat: 'svg' }, extras), /outputFormat/);
});

test('sketch cleanup retraces editable vector lines and reports gap markers', async t => {
  const width = 160, height = 120;
  const run = canvasRunner(t, width, height);
  const blank = new Uint8Array(width * height * 4);
  const { tx, layers } = createMemoryTx(width, height, { source: blank });
  const source = vectorLine('source', [[10, 6], [35, 84], [60, 6]], 4);
  const calls: Parameters<NonNullable<McpCanvasHostExtras['createCleanedLayer']>>[0][] = [];
  const result = await run(tx, 'layers.sketch_cleanup', {
    name: 'Ink', mode: 'retrace', outputFormat: 'vector', lineWidth: 0.5,
    followOriginalWidth: false, gapCloseRadius: 0, colorMode: 'foreground',
  }, {
    getVectorStrokes: id => { assert.equal(id, 'source'); return [source]; },
    getForegroundColor: () => '#1265af',
    createCleanedLayer: async input => {
      calls.push(input);
      return { layerId: 'ink', name: input.name, layerType: input.outputFormat };
    },
  });
  assert.equal(result.mutated, true);
  assert.equal(calls[0].strokes[0].lineJoin, 'miter');
  assert.equal(calls[0].strokes[0].baseWidth, 0.5);
  assert.equal(calls[0].strokes[0].color, '#1265af');
  const { gapMarkers, ...metadata } = result.result as {
    layerId: string; name: string; layerType: string; strokeCount: number; openGapCount: number;
    gapMarkers: { x: number; y: number; candidate?: { x: number; y: number } }[];
  };
  assert.deepEqual(metadata, { layerId: 'ink', name: 'Ink', layerType: 'vector', strokeCount: 1, openGapCount: gapMarkers.length });
  assert.ok(gapMarkers.length > 0);
  for (const marker of gapMarkers) {
    for (const point of [marker, marker.candidate].filter(p => p !== undefined)) {
      assert.equal(point.x, Math.round(point.x * 100) / 100);
      assert.equal(point.y, Math.round(point.y * 100) / 100);
    }
  }
  assert.equal(layers.size, 1);
  await assert.rejects(run(tx, 'layers.sketch_cleanup', { lineWidth: 0.49 }), /lineWidth/);
  await assert.rejects(run(tx, 'layers.sketch_cleanup', { customColor: 'orange' }), /customColor/);
});

test('sketch cleanup preserves raster ink, clips selections, and handles auxiliary colors', async t => {
  const width = 160, height = 120;
  const run = canvasRunner(t, width, height);
  const paper = new Uint8Array(width * height * 4).fill(255);
  const alphaAt = (rgba: Uint8Array, x: number, y: number) => rgba[(y * width + x) * 4 + 3];
  for (let x = 20; x < 140; x++) {
    paper.set([0, 0, 0, 255], (width * 40 + x) * 4);
    paper.set([255, 0, 0, 255], (width * 60 + x) * 4);
  }
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) mask.fill(255, y * width + 40, y * width + 100);
  const { tx, layers } = createMemoryTx(width, height, { paper }, mask);
  const { tx: noSelection } = createMemoryTx(width, height, { paper });
  const args = { mode: 'preserve', outputFormat: 'vector', scope: 'selection' };
  await assert.rejects(run(noSelection, 'layers.sketch_cleanup', args), /Selection scope requires an active selection/);
  const fallback = await run(tx, 'layers.sketch_cleanup', { ...args, auxColorMode: 'remove' });
  assert.equal((fallback.result as { layerType: string }).layerType, 'raster');
  const cleaned = layers.get('created_1')!;
  assert.deepEqual([alphaAt(cleaned, 70, 40), alphaAt(cleaned, 25, 40), alphaAt(cleaned, 70, 60)], [255, 0, 0]);
  const separated = await run(tx, 'layers.sketch_cleanup', { ...args, auxColorMode: 'separate' }, {
    createCleanedLayer: async ({ outputFormat, strokes, rgba, selectionMask, auxiliaryRgba }) => {
      assert.equal(outputFormat, 'raster');
      assert.deepEqual(strokes, []);
      assert.deepEqual(selectionMask, mask);
      assert.deepEqual([alphaAt(rgba, 70, 40), alphaAt(auxiliaryRgba!, 70, 60), alphaAt(auxiliaryRgba!, 25, 60)], [255, 255, 0]);
      return { layerId: 'cleaned', name: 'Cleaned', layerType: outputFormat, auxiliaryLayerId: 'guides' };
    },
  });
  assert.equal((separated.result as { auxiliaryLayerId: string }).auxiliaryLayerId, 'guides');

  const strokes = [vectorLine('a', [[20, 80], [140, 80]]), vectorLine('b', [[20, 81], [140, 81]])];
  const extras: McpCanvasHostExtras = { getVectorStrokes: () => strokes };
  const plain = await run(tx, 'layers.sketch_cleanup', { gapCloseRadius: 0 }, extras);
  const merged = await run(tx, 'layers.sketch_cleanup', { gapCloseRadius: 0, multiStrokeCleanup: 'conservative', mergeRadius: 2 }, extras);
  assert.equal((plain.result as { strokeCount: number }).strokeCount, 2);
  assert.equal((merged.result as { strokeCount: number }).strokeCount, 1);
});

test('folder sketch cleanup forwards batch controls and remaps reused drawings', async t => {
  const width = 160, height = 120;
  const run = canvasRunner(t, width, height);
  const { tx } = createMemoryTx(width, height, {});
  const makeLayer = (id: string, sortOrder: number, parentId: string | null, layerType: LayerModel['layerType'], meta: LayerModel['meta']): LayerModel => ({
    id, sortOrder, parentId, layerType, meta, name: id, ownerId: 'owner', canvasId: 'canvas',
    opacity: 1, blendMode: 'normal', isVisible: true, isLocked: false,
  } as LayerModel);
  const folder = makeLayer('Track', 0, null, 'group', { animation: { fps: 12, length: 5, holdLast: true } });
  const source = [
    folder, makeLayer('a', 1, folder.id, 'vector', { cel: { hold: 2 } }),
    makeLayer('b', 2, folder.id, 'vector', { cel: { hold: 1 } }),
    makeLayer('reuse', 3, folder.id, 'group', { cel: { ref: 'a', hold: 2 } }),
  ];
  const stabilizing: boolean[] = [];
  const computed: string[] = [];
  const extras: McpCanvasHostExtras = {
    sketchCleanupFolder: async ({ folderId, params, startFrame, endFrame, celIds, suffix }) => {
      assert.equal(folderId, folder.id);
      assert.deepEqual([startFrame, endFrame, celIds], [0, 4, ['a', 'b', 'reuse']]);
      assert.equal(params.scope, 'layer');
      assert.equal(params.outputFormat, 'vector');
      assert.equal(params.lineWidth, 0.5);
      stabilizing.push(params.temporalStabilize);
      const plan = planCleanupBatch(source, folder, new Set(celIds));
      let previous: SketchCleanupPipeline['contours'] = [];
      let created: CleanupRecord[] = [];
      let seq = 0;
      await runCleanupBatch(plan, suffix!, {
        signal: new AbortController().signal, valid: () => true, progress: () => {},
        transaction: commit => commit(),
        compute: async (layer, reset) => {
          computed.push(layer.id);
          const y = layer.id === 'a' ? 40 : 41;
          const pipe = new SketchCleanupPipeline(reset || !params.temporalStabilize ? [] : previous);
          const output = pipe.run({ width, height, sourceFingerprint: layer.id,
            strokes: [vectorLine(layer.id, [[10, y], [140, y]])] }, params);
          assert.ok(output.strokes.length > 0);
          previous = pipe.contours;
          return { strokes: output.strokes };
        },
        create: async spec => ({ ...makeLayer(`new-${seq++}`, seq, spec.parentId, spec.layerType, spec.meta), name: spec.name }),
        write: async () => ({ tiles: [] }),
        remove: async () => assert.fail('unexpected rollback'),
        publish: records => { created = records; },
      });
      assert.equal(created[3].model.meta?.cel?.ref, created[1].model.id);
      assert.deepEqual(created.slice(1).map(record => record.model.meta?.cel?.hold), [2, 1, 2]);
      return {
        folderId: created[0].model.id, name: created[0].model.name, computedDrawings: plan.originals.length,
        referencedCels: plan.references, totalSlots: plan.slots.length, outputFormat: params.outputFormat,
        celIds: created.slice(1).map(record => record.model.id),
      };
    },
  };
  const args = { folderId: 'Track', lineWidth: 0.5, startFrame: 0, endFrame: 4, celIds: ['a', 'b', 'reuse'], suffix: 'Ink' };
  const result = await run(tx, 'animation.sketch_cleanup_folder', args, extras);
  assert.deepEqual(result, {
    result: { folderId: 'new-0', name: 'Track (Ink)', computedDrawings: 2, referencedCels: 1,
      totalSlots: 3, outputFormat: 'vector', celIds: ['new-1', 'new-2', 'new-3'] },
    mutated: true,
  });
  await run(tx, 'animation.sketch_cleanup_folder', { ...args, temporalStabilize: false }, extras);
  assert.deepEqual(stabilizing, [true, false]);
  assert.deepEqual(computed, ['a', 'b', 'a', 'b']);
  await assert.rejects(run(tx, 'animation.sketch_cleanup_folder', { ...args, startFrame: 5 }, extras), /endFrame/);
});

test('cel workflow tools validate and forward conversion, assignment, and rename options', async t => {
  const run = canvasRunner(t, 8, 8);
  const { tx } = createMemoryTx(8, 8, {});
  const calls: unknown[] = [];
  const extras: McpCanvasHostExtras = {
    convertLayersToFolder: async input => {
      calls.push(input);
      return { folderId: input.destinationFolderId ?? 'folder', celIds: input.layerIds, count: input.layerIds.length };
    },
    assignCel: async input => {
      calls.push(input);
      return { ...input, ...(input.action === 'duplicate' ? { createdLayerId: 'copy' } : {}),
        ...(input.action === 'unassign' ? { unassigned: true } : {}) };
    },
    batchRenameCels: async input => {
      calls.push(input);
      return { orderedIds: ['b', 'a'], renames: [{ id: 'b', oldName: 'B', newName: 'Ink01' }], skippedOthers: 0, reordered: true };
    },
    convertCelType: async input => {
      calls.push(input);
      const converted = input.targetType !== 'single';
      return { previousLayerId: input.layerId, layerId: converted ? 'group' : input.layerId,
        layerType: converted ? 'group' : 'vector', remappedRefCount: Number(converted), converted };
    },
  };
  const converted = await run(tx, 'animation.convert_layers_to_folder', { layerIds: [' a ', 'b'] }, extras);
  assert.deepEqual(converted, { result: { folderId: 'folder', celIds: ['a', 'b'], count: 2 }, mutated: true });
  assert.deepEqual(calls[0], {
    layerIds: ['a', 'b'], order: 'bottomToTop', hold: 1, renameMode: 'keep', prefix: undefined,
    suffix: undefined, start: undefined, step: undefined, padDigits: undefined, copyInsteadOfMove: false,
    folderName: undefined, destinationFolderId: undefined, startFrame: 0,
  });
  const transfer = { layerIds: ['a'], order: 'nameDesc', hold: 7, renameMode: 'sequential', prefix: 'C', suffix: '-ink',
    start: 4, step: 2, padDigits: 2, copyInsteadOfMove: true, folderName: 'Ink', destinationFolderId: 'track', startFrame: 8 };
  await run(tx, 'animation.convert_layers_to_folder', transfer, extras);
  assert.deepEqual(calls[1], transfer);
  const assign = await run(tx, 'animation.assign_cel', { folderId: 'folder', celId: 'a', frame: 0, hold: 2 }, extras);
  assert.deepEqual(assign, { result: { folderId: 'folder', action: 'assign', celId: 'a', frame: 0, hold: 2 }, mutated: true });
  const duplicate = await run(tx, 'animation.assign_cel', { folderId: 'folder', celId: 'a', action: 'duplicate', frame: 2 }, extras);
  assert.equal((duplicate.result as { createdLayerId: string }).createdLayerId, 'copy');
  const unassign = await run(tx, 'animation.assign_cel', { folderId: 'folder', celId: 'a', entryId: 'reuse', action: 'unassign' }, extras);
  assert.deepEqual(unassign, { result: { folderId: 'folder', action: 'unassign', celId: 'reuse',
    frame: undefined, hold: undefined, unassigned: true }, mutated: true });
  const renamed = await run(tx, 'animation.batch_rename_cels', { folderId: 'folder', celIds: ['a', 'b'], orderBasis: 'reverse', prefix: 'Ink', padDigits: 2 }, extras);
  assert.deepEqual(calls[5], {
    folderId: 'folder', celIds: ['a', 'b'], orderBasis: 'reverse', applyOrderToStack: true, renameMode: 'sequential',
    prefix: 'Ink', suffix: undefined, start: undefined, step: undefined, padDigits: 2, find: undefined, replace: undefined,
  });
  assert.deepEqual(renamed, { result: { orderedIds: ['b', 'a'],
    renames: [{ id: 'b', oldName: 'B', newName: 'Ink01' }], skippedOthers: 0, reordered: true }, mutated: true });
  const group = await run(tx, 'animation.convert_cel_type', { layerId: 'a' }, extras);
  assert.deepEqual(group, { result: { previousLayerId: 'a', layerId: 'group', layerType: 'group', remappedRefCount: 1,
    converted: true }, mutated: true });
  const single = await run(tx, 'animation.convert_cel_type', { layerId: 'a', targetType: 'single' }, extras);
  assert.equal(single.mutated, false);
  await assert.rejects(run(tx, 'animation.assign_cel', { folderId: 'folder', celId: 'a' }, extras), /frame is required/);
  await assert.rejects(run(tx, 'animation.convert_layers_to_folder', { layerIds: [], hold: 241 }, extras), /layerIds/);
  await assert.rejects(run(tx, 'animation.batch_rename_cels', { applyOrderToStack: 'true' }, extras), /applyOrderToStack/);
  await assert.rejects(run(tx, 'animation.convert_cel_type', { layerId: 'a', targetType: 'raster' }, extras), /targetType/);
  assert.equal(calls.length, 8);
  for (const [tool, args] of [
    ['animation.sketch_cleanup_folder', { folderId: 'folder' }],
    ['animation.convert_layers_to_folder', { layerIds: ['a'] }],
    ['animation.assign_cel', { folderId: 'folder', celId: 'a', frame: 0 }],
    ['animation.batch_rename_cels', { celIds: ['a'] }],
    ['animation.convert_cel_type', { layerId: 'a' }],
  ] as const) {
    await assert.rejects(run(tx, tool, args), /unavailable in this environment/);
  }
});

test('hostExtras bridges animation folder, cel, 2D camera and 2D foil layer effects', async () => {
  const { tx } = createMemoryTx(32, 32, {});
  let savedCam: Record<string, unknown> = { enabled: false };
  let savedEffects: unknown = null;
  const hostExtras: McpCanvasHostExtras = {
    createAnimationFolder: async ({ name, celCount }) => ({ folderId: 'af_1', celIds: Array.from({ length: celCount ?? 1 }, (_, i) => `cel_${i + 1}`) }),
    addAnimationCel: async ({ folderId, frame }) => ({ layerId: 'cel_new', folderId, frame: frame ?? 0 }),
    getCameraState: () => savedCam,
    setCameraState: async (input) => { savedCam = { ...savedCam, ...input, enabled: true }; return savedCam; },
    setLayerEffects: async (layerId, effects) => { savedEffects = effects; return { layerId, effects }; },
  };
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const folder = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'animation.create_folder', args: { name: 'Walk', celCount: 3 }, allowWrite: true, isCollaborativeRoom: false,
    });
    assert.deepEqual((folder.result as { celIds: string[] }).celIds, ['cel_1', 'cel_2', 'cel_3']);

    await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'camera.set', args: { width: 1920, height: 1080, scale: 1.25 }, allowWrite: true, isCollaborativeRoom: false,
    });
    const cam = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'camera.get_state', args: {}, allowWrite: false, isCollaborativeRoom: false,
    });
    assert.equal((cam.result as { scale: number }).scale, 1.25);

    const fx = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'layers.set_effects',
      args: { layerId: 'L1', enabled: true, effects: { foil: { enabled: true, color: '#f5c542', opacity: 0.9 } } },
      allowWrite: true, isCollaborativeRoom: false,
    });
    assert.equal(fx.mutated, true);
    assert.ok(savedEffects && (savedEffects as { enabled: boolean; foil?: { enabled: boolean } }).enabled === true);
    assert.equal((savedEffects as { foil?: { enabled: boolean } }).foil?.enabled, true);
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});
