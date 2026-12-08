import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tileToRgba, type CanvasModel, type LayerModel, type VectorStroke } from '@atelier/shared';
import { describeAutoActionStep } from '../src/components/autoActionLabels.ts';
import { createAutoActionHost, type AutoActionHostDeps } from '../src/components/workspace/autoActionHost.ts';
import {
  ActionRecorder,
  AUTO_ACTION_STEP_KINDS,
  AutoActionStepError,
  createAutoAction,
  normalizeAutoActionStep,
  parseAutoActionFile,
  playAutoAction,
  serializeAutoActionFile,
  type AutoActionErrorCode,
  type AutoActionStep,
  type AutoActionStepKind,
} from '../src/engine/ActionRecorder.ts';
import {
  allocateUniqueBatchOutputName,
  detectBatchActionSourceFormat,
  runBatchAutoActionOnFiles,
  runBatchAutoActionOnLayers,
  type BatchFileItemResult,
  type BatchFileSource,
} from '../src/engine/batchAutoActionRunner.ts';
import { readDpiFromPng } from '../src/engine/imageExportMetadata.ts';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine.ts';
import { decodePngToRgba, encodeOraDocument, encodeRgbaToPng } from '../src/engine/oraCodecCore.ts';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';

const newStepCases = [
  ['canvas.flip', { axis: 'horizontal' }, { axis: 'horizontal' }],
  ['canvas.resize', { width: 128, height: 64, offsetX: 3.8, offsetY: -2.8 },
    { width: 128, height: 64, anchor: 'c', offsetX: 3, offsetY: -2 }],
  ['layer.rename', { name: '  Clean\u0000 Inks  ' }, { name: 'Clean Inks' }],
  ['layer.set_palette_color', { color: ' #aBc ' }, { color: '#AABBCC' }],
  ['layer.rasterize', { ignored: true }, {}],
  ['layer.flatten_visible', { ignored: true }, {}],
  ['export.preset', { presetId: '  builtin-transparent-png  ' }, { presetId: 'builtin-transparent-png' }],
] as const;

const legacySteps = [
  { kind: 'layer.new', params: { name: 'Legacy Ink' } },
  { kind: 'layer.duplicate', params: {} },
  { kind: 'layer.merge_down', params: {} },
  { kind: 'layer.delete', params: {} },
  { kind: 'layer.set_blend', params: { blendMode: 'multiply' } },
  { kind: 'layer.set_opacity', params: { opacity: 0.5 } },
  { kind: 'layer.set_clip', params: { clipToBelow: true } },
  { kind: 'filter.apply', params: { filterId: 'gaussian', values: { radius: 4 } } },
  { kind: 'adjustment.create', params: {
    adjustment: { kind: 'hsl', params: { hue: 12, saturation: 10, lightness: 0, colorize: false } },
  } },
  { kind: 'selection.grow', params: { px: 5 } },
  { kind: 'selection.invert', params: {} },
  { kind: 'selection.clear', params: {} },
] as const;

function step(kind: AutoActionStepKind, params: unknown = {}): AutoActionStep {
  const normalized = normalizeAutoActionStep({ kind, params });
  assert.ok(normalized, 'Expected valid fixture for ' + kind);
  return normalized;
}

function portableSteps(steps: readonly AutoActionStep[]) {
  return steps.map(({ kind, params, enabled }) => ({ kind, params, enabled }));
}

test('normalizes the seven new step kinds and rejects out-of-range or invalid parameters', () => {
  for (const [kind, params, expected] of newStepCases) {
    assert.deepEqual(normalizeAutoActionStep({ id: kind, kind, params, enabled: false }),
      { id: kind, kind, params: expected, enabled: false }, kind);
  }
  assert.deepEqual(step('canvas.flip', { axis: 'vertical' }).params, { axis: 'vertical' });
  assert.deepEqual(step('canvas.resize', { width: 1, height: 16384, anchor: 'br' }).params,
    { width: 1, height: 16384, anchor: 'br' });
  assert.deepEqual(step('layer.set_palette_color', { color: null }).params, { color: null });
  assert.deepEqual(step('export.preset').params, { format: 'merged_png' });

  for (const dimension of [0, -1, 16385, 2.5, Infinity, '10']) {
    assert.equal(normalizeAutoActionStep({ kind: 'canvas.resize', params: { width: dimension, height: 10 } }),
      null, 'width ' + dimension);
    assert.equal(normalizeAutoActionStep({ kind: 'canvas.resize', params: { width: 10, height: dimension } }),
      null, 'height ' + dimension);
  }
  const invalid: [AutoActionStepKind, unknown][] = [
    ['canvas.flip', { axis: 'diagonal' }], ['canvas.flip', {}],
    ['canvas.resize', { width: 10, height: 10, anchor: 'center' }],
    ['canvas.resize', { width: 10, height: 10, offsetY: NaN }],
    ['layer.rename', { name: ' \t\u0000 ' }], ['layer.rename', {}],
    ['layer.set_palette_color', { color: '#GG1122' }], ['layer.set_palette_color', {}],
    ['layer.rasterize', []], ['layer.flatten_visible', null],
    ['export.preset', { presetId: '   ' }], ['export.preset', { format: 'gif' }],
  ];
  for (const [kind, params] of invalid) {
    assert.equal(normalizeAutoActionStep({ kind, params }), null, kind + ' ' + JSON.stringify(params));
  }
});

test('records and round-trips all seven steps in a .lumina-action file', () => {
  const recorder = new ActionRecorder();
  recorder.start();
  assert.equal(recorder.record({ kind: 'canvas.flip', params: { axis: 'invalid' } }), false);
  for (const [kind, params] of newStepCases) assert.equal(recorder.record({ kind, params }), true, kind);
  const action = createAutoAction('Artwork Prep', recorder.stop().map((entry) =>
    entry.kind === 'layer.flatten_visible' ? { ...entry, enabled: false } : entry));
  const expected = newStepCases.map(([kind, , params]) =>
    ({ kind, params, enabled: kind !== 'layer.flatten_visible' }));
  assert.deepEqual(portableSteps(action.steps), expected);
  const serialized = serializeAutoActionFile([action]);
  const { format, version } = JSON.parse(serialized);
  assert.equal(format, 'lumina-action');
  assert.equal(version, 1);
  const { actions, warnings } = parseAutoActionFile(serialized);
  assert.deepEqual(warnings, []);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, 'Artwork Prep');
  assert.deepEqual(portableSteps(actions[0].steps), expected);
});

test('describes all 19 step kinds with localized wording and substituted values', () => {
  const steps = [
    ...legacySteps.map(({ kind, params }) => step(kind, params)),
    ...newStepCases.map(([kind, params]) => step(kind, params)),
  ];
  assert.equal(steps.length, 19);
  assert.deepEqual(steps.map(({ kind }) => kind).sort(), [...AUTO_ACTION_STEP_KINDS].sort());
  const locales = { 'zh-TW': zhTW, 'zh-CN': zhCN, 'en-US': enUS, 'ja-JP': jaJP } as const;
  for (const language of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    const t = locales[language];
    const { params, steps: titles } = t.autoActions;
    const expected: Record<AutoActionStepKind, string> = {
      ...titles,
      'layer.new': titles['layer.new'] + ' · Legacy Ink',
      'layer.set_blend': params.blend.replace('{value}', t.blendModes.multiply),
      'layer.set_opacity': params.opacity.replace('{value}', '50'),
      'layer.set_clip': params.clippingOn,
      'filter.apply': t.filters.items.gaussian + ' · ' + t.filters.params.radius + ' 4',
      'adjustment.create': titles['adjustment.create'] + ' · ' + t.layers.adjustment.kinds.hsl,
      'selection.grow': params.grow.replace('{value}', '5'),
      'canvas.flip': params.flip.replace('{value}', params.horizontal),
      'canvas.resize': params.resize.replace('{width}', '128').replace('{height}', '64'),
      'layer.rename': params.renameLayer.replace('{value}', 'Clean Inks'),
      'layer.set_palette_color': params.paletteColor.replace('{value}', '#AABBCC'),
      'export.preset': params.exportPreset.replace('{value}', 'Transparent PNG (Alpha)'),
    };
    for (const entry of steps) {
      const actual = describeAutoActionStep(entry, t, language);
      const message = language + ' / ' + entry.kind;
      assert.ok(actual.trim(), message);
      assert.doesNotMatch(actual, /\{\w+\}/, message);
      assert.equal(actual, expected[entry.kind], message);
    }
  }
});

const userId = 'local-user';

function layer(id: string, overrides: Partial<LayerModel> = {}): LayerModel {
  return {
    id, name: 'Layer ' + id, canvasId: 'canvas', parentId: null, ownerId: userId,
    layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
    alphaLocked: false, clipToBelow: false, sortOrder: 0, aclMode: 'owner_only', isPublic: false,
    createdAt: 1, updatedAt: 1, ...overrides,
  };
}

function liveFixture(models = [layer('ink')], overrides: Partial<AutoActionHostDeps> = {}) {
  const layers = new Map(models.map((model) => [model.id, model]));
  let selected = models[0]?.id ?? '';
  const selections: string[] = [];
  const groups: string[] = [];
  const rollbacks: string[] = [];
  let endCount = 0;
  const undo = new ScopedUndoManager();
  const applyProps: AutoActionHostDeps['updateLayerProps'] = async (id, props) => {
    const model = layers.get(id);
    if (!model) return false;
    const { blendMode, ...other } = props;
    Object.assign(model, other);
    if (blendMode !== undefined) model.blendMode = blendMode as LayerModel['blendMode'];
    return true;
  };
  async function undoOne(groupId?: string) {
    const ops = undo.undoGroup(userId, undefined, groupId);
    for (const op of ops) {
      assert.ok(op.propsBefore);
      await applyProps(op.layerId, op.propsBefore);
    }
    return ops;
  }
  const unsupported = async (): Promise<never> => { throw new Error('Unexpected live action callback'); };
  const host = createAutoActionHost({
    undo: {
      beginGroup: (id) => { groups.push(id); undo.beginGroup(id); },
      endGroup: () => { endCount++; undo.endGroup(); },
      countGroupOps: (id) => undo.countGroupOps(id),
      getLatestUndoGroup: (id) => undo.getLatestUndoGroup(id),
      discardRedoGroup: (id) => undo.discardRedoGroup(id),
      push: (op) => undo.push(op),
    },
    async undoNow(id) { rollbacks.push(id); await undoOne(id); },
    getUserId: () => userId,
    isReadOnly: () => false,
    getActiveLayer: () => layers.get(selected) ?? null,
    canManageLayer: (model) => !model.isLocked,
    canEditPixels: (model) => !model.isLocked,
    resolveLayerName: (key) => key,
    createLayer: unsupported,
    duplicateLayer: unsupported,
    mergeDown: unsupported,
    deleteLayer: unsupported,
    updateLayerProps: applyProps,
    applyFilter: unsupported,
    createAdjustmentLayer: unsupported,
    getSelection: () => null,
    ...overrides,
  });
  const selectLayer = (id: string) => {
    selections.push(id);
    selected = id;
    return layers.has(id);
  };
  return { host, layers, undo, undoOne, selectLayer, selections, groups, rollbacks, endCount: () => endCount };
}

test('imports a legacy v1 file without warnings and plays all twelve original steps in order', async () => {
  const name = 'Legacy Setup';
  const { actions, warnings } = parseAutoActionFile(JSON.stringify({
    format: 'lumina-action', version: 1, exportedAt: 1, actions: [{ name, steps: legacySteps }],
  }));
  assert.deepEqual(warnings, []);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, name);
  assert.deepEqual(portableSteps(actions[0].steps), legacySteps.map((entry) => ({ ...entry, enabled: true })));
  const calls: unknown[][] = [];
  const ok = (kind: string, value?: unknown) => { calls.push([kind, value]); return true; };
  const { host, layers } = liveFixture(undefined, {
    createLayer: async (_layer, props) => ok('create', props.name),
    duplicateLayer: async () => ok('duplicate'),
    mergeDown: async () => ok('merge'),
    deleteLayer: async () => ok('delete'),
    applyFilter: async (_layer, params) => { ok('filter', params); return 'ok'; },
    createAdjustmentLayer: async (_layer, adjustment) => ok('adjustment', adjustment),
    getSelection: () => ({
      hasSelection: () => true,
      grow: (px) => { ok('grow', px); },
      invert: () => { ok('invert'); },
      clear: () => { ok('clear'); },
    }),
  });
  const played: string[] = [];
  const result = await playAutoAction(actions[0], host, {
    onProgress: (_index, _total, entry) => { played.push(entry.kind); },
  });
  assert.ok(result.ok);
  assert.equal(result.executed, 12);
  assert.deepEqual(played, legacySteps.map(({ kind }) => kind));
  assert.deepEqual(calls, [
    ['create', 'Legacy Ink'], ['duplicate', undefined], ['merge', undefined], ['delete', undefined],
    ['filter', legacySteps[7].params], ['adjustment', legacySteps[8].params.adjustment],
    ['grow', 5], ['invert', undefined], ['clear', undefined],
  ]);
  assert.equal(layers.get('ink')?.blendMode, 'multiply');
  assert.equal(layers.get('ink')?.opacity, 0.5);
  assert.equal(layers.get('ink')?.clipToBelow, true);
});

test('executes all seven new live steps and records both metadata snapshots for undo', async () => {
  const before = { originalAuthor: 'Inker', paletteColor: '#112233' };
  const model = layer('ink', { layerType: 'vector', meta: before });
  const calls: unknown[][] = [];
  const ok = (kind: string, value?: unknown) => { calls.push([kind, value]); return true; };
  const fixture = liveFixture([model], {
    flipCanvas: async (axis) => ok('flip', axis),
    resizeCanvas: async (params) => ok('resize', params),
    rasterizeLayer: async (active) => ok('rasterize', active.id),
    flattenVisibleLayers: async () => ok('flatten'),
    exportWithPreset: async (params) => ok('export', params),
  });
  const action = createAutoAction('Finish Artwork', newStepCases.map(([kind, params]) => step(kind, params)));
  const result = await playAutoAction(action, fixture.host);
  assert.ok(result.ok);
  assert.equal(result.executed, 7);
  assert.deepEqual(calls, [
    ['flip', 'horizontal'], ['resize', { width: 128, height: 64, anchor: 'c', offsetX: 3, offsetY: -2 }],
    ['rasterize', 'ink'], ['flatten', undefined], ['export', { presetId: 'builtin-transparent-png' }],
  ]);
  assert.equal(model.name, 'Clean Inks');
  const after = { originalAuthor: 'Inker', paletteColor: '#AABBCC' };
  assert.deepEqual(model.meta, after);
  const [rename, palette] = fixture.undo.inspect().undo;
  assert.equal(rename.groupId, result.groupId);
  assert.deepEqual(rename.propsBefore, { name: 'Layer ink' });
  assert.deepEqual(rename.propsAfter, { name: 'Clean Inks' });
  assert.equal(palette.opType, 'LAYER_PROPS');
  assert.equal(palette.layerId, 'ink');
  assert.equal(palette.groupId, result.groupId);
  assert.deepEqual(palette.propsBefore, { meta: before });
  assert.deepEqual(palette.propsAfter, { meta: after });
});

test('live host rejects read-only, denied layer operations and unsuccessful callbacks with step errors', async () => {
  async function checkError(host: ReturnType<typeof createAutoActionHost>, entry: AutoActionStep, code: AutoActionErrorCode) {
    await assert.rejects(host.execute(entry, { index: 0 }),
      (error: unknown) => error instanceof AutoActionStepError && error.code === code, entry.kind + ' / ' + code);
  }

  const readOnly = liveFixture(undefined, { isReadOnly: () => true });
  for (const [kind, params] of newStepCases) await checkError(readOnly.host, step(kind, params), 'read_only');
  const denied = liveFixture([layer('locked', { isLocked: true })]);
  await checkError(denied.host, step('layer.rename', { name: 'Denied' }), 'not_editable');
  await checkError(denied.host, step('layer.set_palette_color', { color: '#abc' }), 'not_editable');
  await checkError(denied.host, step('layer.rasterize'), 'not_editable');
  assert.deepEqual(denied.undo.inspect().undo, []);

  const rejectedPalette = liveFixture(undefined, { updateLayerProps: async () => false });
  await checkError(rejectedPalette.host, step('layer.set_palette_color', { color: '#abc' }), 'not_editable');
  assert.equal(rejectedPalette.layers.get('ink')?.meta, undefined);
  assert.deepEqual(rejectedPalette.undo.inspect().undo, []);

  const blocked = liveFixture(undefined, {
    flipCanvas: async () => false,
    resizeCanvas: async () => { throw new Error('size update failed'); },
    rasterizeLayer: async () => false,
    flattenVisibleLayers: async () => false,
    exportWithPreset: async () => false,
  });
  await checkError(blocked.host, step('canvas.flip', { axis: 'vertical' }), 'canvas_flip_failed');
  await checkError(blocked.host, step('canvas.resize', { width: 16, height: 8 }), 'canvas_resize_failed');
  await checkError(blocked.host, step('layer.rasterize'), 'rasterize_blocked');
  await checkError(blocked.host, step('layer.flatten_visible'), 'flatten_blocked');
  await checkError(blocked.host, step('export.preset'), 'export_failed');
});

test('restores the entire layer metadata and clears redo when a later step fails', async () => {
  const original = { originalAuthor: 'Inker', paletteColor: '#112233' };
  const model = layer('ink', { meta: original });
  const fixture = liveFixture([model], { exportWithPreset: async () => false });
  const result = await playAutoAction(createAutoAction('Tag and export', [
    step('layer.set_palette_color', { color: null }),
    step('export.preset', { format: 'transparent_png' }),
  ]), {
    ...fixture.host,
    async execute(entry, context) {
      if (entry.kind === 'export.preset') {
        assert.deepEqual(model.meta, { ...original, paletteColor: null });
      }
      await fixture.host.execute(entry, context);
    },
  });
  assert.ok(!result.ok);
  assert.equal(result.failedIndex, 1);
  assert.equal(result.code, 'export_failed');
  assert.deepEqual(fixture.groups, [result.groupId]);
  assert.deepEqual(fixture.rollbacks, [result.groupId]);
  assert.equal(fixture.endCount(), 1);
  assert.deepEqual(model.meta, original);
  assert.deepEqual(fixture.undo.inspect(), { undo: [], redo: [] });
});

function layerBatch() {
  const models = ['one', 'two', 'three'].map((id) => layer(id));
  const targets = models.map(({ id, name }) => ({ id, name }));
  const action = createAutoAction('Prepare Layers', [
    step('layer.rename', { name: 'Batch layer' }),
    step('layer.set_opacity', { opacity: 0.25 }),
  ]);
  return { models, targets, action };
}

test('layer batch gives six operations across three layers one group and one undo', async () => {
  const { models, targets, action } = layerBatch();
  const original = structuredClone(models);
  const fixture = liveFixture(models);
  const result = await runBatchAutoActionOnLayers(action, targets, fixture);
  assert.ok(result.groupId);
  assert.deepEqual(fixture.groups, [result.groupId]);
  assert.equal(fixture.endCount(), 1);
  assert.deepEqual(fixture.rollbacks, []);
  assert.deepEqual(fixture.selections, targets.map(({ id }) => id));
  assert.equal(result.aborted, false);
  assert.equal(result.succeeded, 3);
  assert.deepEqual(result.results.map(({ layerId, status, executedSteps }) => [layerId, status, executedSteps]),
    [['one', 'success', 2], ['two', 'success', 2], ['three', 'success', 2]]);
  for (const model of models) {
    assert.equal(model.name, 'Batch layer');
    assert.equal(model.opacity, 0.25);
  }
  assert.equal(fixture.undo.countGroupOps(result.groupId), 6);
  assert.equal(fixture.undo.getUndoCount(userId), 1);
  const ops = await fixture.undoOne();
  assert.equal(ops.length, 6);
  assert.ok(ops.every(({ groupId }) => groupId === result.groupId));
  assert.deepEqual(models, original);
  assert.equal(fixture.undo.canUndo(userId), false);
  assert.equal(fixture.undo.getRedoCount(userId), 1);
});

test('layer batch skips ineligible layers and isolates a denied edit between successful layers', async () => {
  const { models, targets, action } = layerBatch();
  models[1].isLocked = true;
  const ignored = layer('ignored');
  const fixture = liveFixture([...models, ignored]);
  const result = await runBatchAutoActionOnLayers(action,
    [targets[0], { id: ignored.id, name: ignored.name, editable: false }, targets[1], targets[2]], fixture);
  assert.deepEqual(result.results.map(({ layerId, status, executedSteps, errorCode }) =>
    [layerId, status, executedSteps, errorCode]), [
    ['one', 'success', 2, undefined], ['ignored', 'skipped', 0, undefined],
    ['two', 'failed', 0, 'not_editable'], ['three', 'success', 2, undefined],
  ]);
  assert.deepEqual([result.total, result.succeeded, result.skipped, result.failed, result.cancelled, result.aborted],
    [4, 2, 1, 1, 0, false]);
  assert.deepEqual(fixture.selections, ['one', 'two', 'three']);
  assert.deepEqual(models.map(({ name, opacity }) => [name, opacity]),
    [['Batch layer', 0.25], ['Layer two', 1], ['Batch layer', 0.25]]);
  assert.equal(ignored.name, 'Layer ignored');
});

test('layer batch aborts after the first layer and rolls back the single undo group', async () => {
  const { models, targets, action } = layerBatch();
  const original = structuredClone(models);
  const fixture = liveFixture(models);
  const controller = new AbortController();
  const result = await runBatchAutoActionOnLayers(action, targets, fixture, {
    signal: controller.signal,
    onProgress: ({ completed }) => {
      if (completed === 1) controller.abort();
    },
  });
  assert.ok(result.groupId);
  assert.deepEqual(result.results.map(({ status, executedSteps }) => [status, executedSteps]),
    [['success', 2], ['cancelled', 0], ['cancelled', 0]]);
  assert.deepEqual([result.aborted, result.succeeded, result.cancelled], [true, 1, 2]);
  assert.deepEqual(fixture.selections, ['one']);
  assert.deepEqual(fixture.groups, [result.groupId]);
  assert.equal(fixture.endCount(), 1);
  assert.deepEqual(fixture.rollbacks, [result.groupId]);
  assert.deepEqual(fixture.undo.inspect(), { undo: [], redo: [] });
  assert.deepEqual(models, original);
});

const clear = [0, 0, 0, 0];
const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255];
const halfBlue = [0, 0, 255, 128];
const yellow = [255, 255, 0, 255];
const projectSize = 64;

function rgba(...pixels: number[][]): Uint8Array {
  return Uint8Array.from(pixels.flat());
}

function projectRgba(...pixels: [x: number, y: number, color: number[]][]): Uint8Array {
  const buffer = new Uint8Array(projectSize * projectSize * 4);
  for (const [x, y, color] of pixels) {
    buffer.set(color, (y * projectSize + x) * 4);
  }
  return buffer;
}

function outputBytes(result: BatchFileItemResult): Uint8Array {
  assert.equal(result.status, 'success', result.errorMessage ?? result.sourceName);
  assert.ok(result.outputBytes, result.sourceName);
  return result.outputBytes;
}

test('file batch flips an RGBA PNG on each axis and places pixels at the bottom-right resize anchor', async () => {
  const source = { name: 'swatches.PNG', bytes: await encodeRgbaToPng(rgba(red, green, halfBlue, yellow), 2, 2) };
  const cases = [
    {
      transform: step('canvas.flip', { axis: 'horizontal' }),
      width: 2, height: 2, pixels: rgba(green, red, yellow, halfBlue),
    },
    {
      transform: step('canvas.flip', { axis: 'vertical' }),
      width: 2, height: 2, pixels: rgba(halfBlue, yellow, red, green),
    },
    {
      transform: step('canvas.resize', { width: 4, height: 3, anchor: 'br' }),
      width: 4, height: 3,
      pixels: rgba(clear, clear, clear, clear, clear, clear, red, green, clear, clear, halfBlue, yellow),
    },
  ];
  for (const { transform, width, height, pixels } of cases) {
    const action = createAutoAction('Transform swatches', [
      transform, step('export.preset', { format: 'transparent_png' }),
    ]);
    const { results } = await runBatchAutoActionOnFiles(action, [source]);
    assert.equal(results[0].sourceFormat, 'png');
    assert.equal(results[0].outputName, 'swatches.png');
    assert.equal(results[0].outputFormat, 'transparent_png');
    assert.equal(results[0].executedSteps, 2);
    assert.deepEqual(await decodePngToRgba(outputBytes(results[0])), { width, height, rgba: pixels }, transform.kind);
  }
});

async function layeredOra() {
  const properties = { kind: 'paint', locked: false, blendMode: 'normal', opacity: 1 } as const;
  return encodeOraDocument({
    width: projectSize, height: projectSize, dpi: 144,
    roots: [
      { ...properties, name: 'Hidden green', visible: false, rgba: projectRgba([0, 0, green], [2, 0, green]) },
      { ...properties, name: 'Top blue', visible: true, rgba: projectRgba([0, 0, halfBlue]) },
      { ...properties, name: 'Base', visible: true, rgba: projectRgba([0, 0, red], [1, 0, yellow]) },
    ],
  });
}

test('file batch flattens visible ORA pixels, preserves hidden pixels and applies a real export preset', async () => {
  const source = { name: 'multilayer.ora', bytes: await layeredOra() };
  const presetId = 'builtin-transparent-png';
  const action = createAutoAction('Flatten and export', [
    step('layer.flatten_visible'), step('export.preset', { presetId }),
  ]);
  let encoded = 0;
  const expected = projectRgba([0, 0, [127, 0, 128, 255]], [1, 0, yellow]);
  const { results } = await runBatchAutoActionOnFiles(action, [source], {
    encodeOutput(doc, output) {
      encoded++;
      assert.equal(doc.width, 64);
      assert.equal(doc.height, 64);
      assert.equal(doc.dpi, 144);
      assert.equal(output.presetId, presetId);
      assert.equal(output.preset?.imageOpts?.dpi, 300);
      assert.equal(output.format, 'transparent_png');
      const visible = doc.layers.filter(({ layer }) => layer.isVisible);
      assert.equal(visible.length, 1);
      assert.equal(visible[0].layer.layerType, 'raster');
      assert.deepEqual(Uint8Array.from(visible[0].rgba), expected);
      const hidden = doc.layers.filter(({ layer }) => !layer.isVisible);
      assert.deepEqual(hidden.map(({ layer }) => layer.name), ['Hidden green']);
      assert.deepEqual(Uint8Array.from(hidden[0].rgba), projectRgba([0, 0, green], [2, 0, green]));
      return undefined;
    },
  });
  assert.equal(encoded, 1);
  assert.equal(results[0].sourceFormat, 'ora');
  assert.equal(results[0].outputName, 'multilayer.png');
  assert.equal(results[0].executedSteps, 2);
  const bytes = outputBytes(results[0]);
  assert.equal(readDpiFromPng(bytes), 300);
  assert.deepEqual(await decodePngToRgba(bytes), { width: 64, height: 64, rgba: expected });
});

async function vectorLumina(): Promise<Uint8Array> {
  const model = layer('vector', { name: 'Blue dot', layerType: 'vector' });
  const canvas: CanvasModel = {
    id: model.canvasId, width: projectSize, height: projectSize,
    title: 'Test vector', bgColor: '#FFFFFF', dpi: 300, unit: 'px',
    ownerId: userId, accessMode: 'invite', inviteCode: null, roomPassHash: null, latestSeq: 0,
    createdAt: 1, updatedAt: 1,
  };
  const dot: VectorStroke = {
    id: 'blue-dot', layerId: model.id, color: '#0000FF', opacity: 1, baseWidth: 1,
    anchors: [{ x: 0.5, y: 0.5, pressure: 1, width: 1 }],
    bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 }, createdAt: 1,
  };
  const { uint8 } = await LuminaProjectEngine.packProject(canvas, [model], async () => [], undefined, {
    readLayerTiles: async () => [],
    readVectorStrokes: () => [dot],
  }, undefined, null);
  return uint8;
}

test('file batch renames, tags and rasterizes a Lumina vector layer with durable pixels', async () => {
  const source = { name: 'dot.lumina', bytes: await vectorLumina() };
  const action = createAutoAction('Bake the dot', [
    step('layer.rename', { name: 'Baked blue dot' }),
    step('layer.set_palette_color', { color: '#08f' }),
    step('layer.rasterize'),
    step('export.preset', { format: 'lumina' }),
  ]);
  const { results } = await runBatchAutoActionOnFiles(action, [source]);
  assert.equal(results[0].sourceFormat, 'lumina');
  assert.equal(results[0].outputFormat, 'lumina');
  assert.equal(results[0].executedSteps, 4);
  const project = await LuminaProjectEngine.unpackProject(outputBytes(results[0]));
  assert.equal(project.meta.canvas.width, 64);
  assert.equal(project.meta.canvas.height, 64);
  assert.equal(project.layers.length, 1);
  const baked = project.layers[0];
  assert.equal(baked.name, 'Baked blue dot');
  assert.equal(baked.meta?.paletteColor, '#0088FF');
  assert.equal(baked.layerType, 'raster');
  assert.deepEqual(project.vectorStrokes, {});
  const tiles = await project.layerTileProviders?.[baked.id]?.();
  assert.ok(tiles);
  assert.equal(tiles.length, 1);
  const [tile] = tiles;
  assert.deepEqual([tile.col, tile.row, tile.width, tile.height], [0, 0, 64, 64]);
  assert.deepEqual(tileToRgba(tile), projectRgba([0, 0, blue]));
});

test('detects supported file formats and allocates case-insensitive, safe output names', () => {
  const formats = [
    ['page.LUMINA', 'lumina'], ['page.ora', 'ora'], ['  page.PNG ', 'png'],
    ['page.JPEG', 'jpg'], ['page.jpg', 'jpg'], ['page.webp', 'webp'],
    ['page.PSD', 'psd'], ['page.kra', 'kra'], ['page.txt', null], ['page.png.bak', null],
  ] as const;
  for (const [name, format] of formats) assert.equal(detectBatchActionSourceFormat(name), format, name);

  const reserved = new Set(['panel.png']);
  assert.equal(allocateUniqueBatchOutputName('dir/Panel.ora', '.PNG', reserved), 'Panel (2).png');
  assert.equal(allocateUniqueBatchOutputName('PANEL.lumina', 'png', reserved), 'PANEL (3).png');
  assert.equal(allocateUniqueBatchOutputName('C:\\input\\CON.ora', '.png', reserved), '_CON.png');
  assert.equal(allocateUniqueBatchOutputName('illegal:name.ora', 'png', reserved), 'illegal_name.png');
  assert.equal(allocateUniqueBatchOutputName('.ora', 'png', reserved), 'output.png');
  assert.throws(() => allocateUniqueBatchOutputName('page.ora', '../png', reserved), /Invalid batch output extension/);
  assert.deepEqual([...reserved], ['panel.png', 'panel (2).png', 'panel (3).png', '_con.png', 'illegal_name.png', 'output.png']);
});

test('file batch isolates malformed PNG and unsupported entries while writing both valid outputs', async () => {
  const png = await encodeRgbaToPng(rgba(green), 1, 1);
  const written = new Map<string, Uint8Array>();
  let unsupportedReads = 0;
  const sources: BatchFileSource[] = [
    { name: 'panel.png', bytes: png },
    { name: 'bad.png', bytes: Uint8Array.of(1, 2, 3, 4) },
    { name: 'notes.txt', async arrayBuffer() { unsupportedReads++; return new ArrayBuffer(0); } },
    { name: 'Panel.ora', bytes: await layeredOra() },
  ];
  const result = await runBatchAutoActionOnFiles(createAutoAction('Export', [
    step('export.preset', { format: 'transparent_png' }),
  ]), sources, {
    writeOutput(name, bytes) { written.set(name, bytes); },
  });
  assert.deepEqual(result.results.map(({ sourceName, status, failedStage, outputName, executedSteps }) =>
    [sourceName, status, failedStage, outputName, executedSteps]), [
    ['panel.png', 'success', undefined, 'panel.png', 1],
    ['bad.png', 'failed', 'decode', undefined, 0],
    ['notes.txt', 'skipped', undefined, undefined, 0],
    ['Panel.ora', 'success', undefined, 'Panel (2).png', 1],
  ]);
  assert.deepEqual([result.total, result.succeeded, result.failed, result.skipped, result.cancelled, result.aborted],
    [4, 2, 1, 1, 0, false]);
  assert.equal(unsupportedReads, 0);
  assert.deepEqual([...written.keys()], ['panel.png', 'Panel (2).png']);
  const [first, last] = [...written.values()];
  assert.deepEqual(await decodePngToRgba(first), { width: 1, height: 1, rgba: rgba(green) });
  assert.deepEqual(await decodePngToRgba(last), {
    width: 64, height: 64,
    rgba: projectRgba([0, 0, [127, 0, 128, 255]], [1, 0, yellow]),
  });
});

test('file batch stops after the first completed file without reading any later sources', async () => {
  const controller = new AbortController();
  const png = await encodeRgbaToPng(rgba(red), 1, 1);
  const reads: string[] = [];
  const sources = ['first.png', 'second.png', 'third.png'].map((name): BatchFileSource => ({
    name,
    async arrayBuffer() {
      reads.push(name);
      return new Uint8Array(png).buffer;
    },
  }));
  const result = await runBatchAutoActionOnFiles(createAutoAction('Export', [
    step('export.preset', { format: 'transparent_png' }),
  ]), sources, {
    signal: controller.signal,
    onProgress: ({ completed, stage }) => {
      if (completed === 1 && stage === 'done') controller.abort();
    },
  });
  assert.deepEqual(reads, ['first.png']);
  assert.deepEqual(result.results.map(({ status, executedSteps, outputName }) => [status, executedSteps, outputName]),
    [['success', 1, 'first.png'], ['cancelled', 0, undefined], ['cancelled', 0, undefined]]);
  assert.deepEqual([result.total, result.succeeded, result.cancelled, result.aborted], [3, 1, 2, true]);
  assert.deepEqual(await decodePngToRgba(outputBytes(result.results[0])), { width: 1, height: 1, rgba: rgba(red) });
});
