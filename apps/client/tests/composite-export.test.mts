import test from 'node:test';
import assert from 'node:assert/strict';
import { planCompositeExport, soloClipRoots, trackDrawings, remapKeys, compositeBlend, affineToKey } from '../src/engine/compositeExport/plan.ts';
import { buildCompositeScript } from '../src/engine/compositeExport/script.ts';

const L = (id: string, o: Record<string, unknown> = {}) => ({
  id, parentId: null, name: id, layerType: 'raster', sortOrder: 0, isVisible: true, opacity: 1, blendMode: 'normal',
  clipToBelow: false, meta: null, ...o,
}) as never;

const canvas = { title: '🎨 測試', width: 100, height: 50, bgColor: '#FFFFFF' };

// Animation folder: A (2 frames), B (1), reuse of A (2), blank (1)
const anim = [
  L('anim', { layerType: 'group', sortOrder: 30, meta: { animation: { fps: 24 } } }),
  L('a', { parentId: 'anim', sortOrder: 1, meta: { cel: { hold: 2 } } }),
  L('b', { parentId: 'anim', sortOrder: 2, meta: { cel: { hold: 1 } } }),
  L('a2', { parentId: 'anim', sortOrder: 3, meta: { cel: { hold: 2, ref: 'a' } } }),
  L('gap', { parentId: 'anim', sortOrder: 4, meta: { cel: { hold: 1, ref: '' } } }),
];

test('a track becomes distinct drawings and hold keys', () => {
  const { cels, perFrame } = trackDrawings(anim, 'anim', 8);
  assert.deepEqual(cels, ['a', 'b']);
  assert.deepEqual(perFrame, [1, 1, 2, 1, 1, 0, 0, 0]);
  assert.deepEqual(remapKeys(perFrame), [[0, 1], [2, 2], [3, 1], [5, 0]]);
});

test('solo clip roots use the first non-clipped sibling below them', () => {
  const layers = [
    L('clip', { sortOrder: 3, clipToBelow: true }),
    L('base', { sortOrder: 1 }),
    L('topClip', { sortOrder: 4, clipToBelow: true }),
    L('otherParent', { parentId: 'folder', sortOrder: 2 }),
    L('mask', { sortOrder: 2, layerType: 'mask' }),
  ];
  assert.deepEqual(soloClipRoots(layers, ['clip']), new Set(['clip']));
  assert.deepEqual(soloClipRoots(layers, ['base', 'clip']), new Set());
  assert.deepEqual(soloClipRoots(layers, ['clip', 'topClip']), new Set(['clip', 'topClip']));
  assert.deepEqual(soloClipRoots(layers, ['base', 'topClip']), new Set());
});

test('layers, clipping, folders and blend modes map onto comps', () => {
  const layers = [
    ...anim,
    L('paper', { sortOrder: 10, blendMode: 'multiply', opacity: 0.5 }),
    L('clip', { sortOrder: 11, clipToBelow: true }),
    L('adj', { layerType: 'adjustment', sortOrder: 12 }),
    L('grp', { layerType: 'group', sortOrder: 5, isVisible: false }),
    L('inner', { parentId: 'grp', sortOrder: 1, blendMode: 'marker-color' }),
  ];
  const plan = planCompositeExport(layers, canvas, { scope: 'canvas' });
  assert.equal(plan.doc.fps, 24);
  assert.equal(plan.doc.name, '測試');
  const main = plan.doc.comps.find((c) => c.id === plan.doc.open[0])!;
  assert.equal(main.frames, 6);
  // The adjustment layer cannot be rebuilt: it and everything under it become one picture drawn on
  // the paper (so no paper solid), the hidden see-through folder opened up into it
  assert.deepEqual(main.layers.map((l) => l.name), ['anim', 'adj (merged)']);
  const merged = plan.renders.find((r) => r.unit.key.startsWith('run:'))!;
  assert.deepEqual(merged.unit.show, ['adj', 'paper', 'clip', 'inner']);
  assert.deepEqual(merged.unit.keep, ['grp']);
  assert.equal(merged.unit.paper, true);
  assert.equal(merged.unit.frame, 0);
  assert.deepEqual(plan.notes, [{ kind: 'merged', name: 'adj', cause: 'adjustment', into: 'adj (merged)', count: 4 }]);
  const track = plan.doc.comps.find((c) => c.id === main.layers[0].comp)!.layers[0];
  assert.deepEqual(track.remap, [[0, 1], [2, 2], [3, 1], [5, 0]]);
  // blank + 2 drawings for the track
  assert.equal(plan.renders.filter((r) => r.path.includes('/cel_')).length, 3);

  const noAdj = layers.filter((l: any) => l.id !== 'adj');
  const kept = planCompositeExport(noAdj, canvas, { scope: 'canvas', clipMode: 'matte', flattenFolders: true, fullSequence: true });
  const main2 = kept.doc.comps.find((c) => c.id === kept.doc.open[0])!;
  assert.deepEqual(main2.layers.map((l) => l.name), ['anim', 'clip', 'paper', 'inner', 'Paper']);
  assert.equal(main2.layers[1].clipToBelow, true);
  assert.equal(main2.layers[2].blend, 'MULTIPLY');
  assert.equal(main2.layers[2].opacity, 50);
  assert.equal(main2.layers[3].enabled, false); // its folder is hidden
  assert.equal(kept.renders.filter((r) => r.path.includes('/frame_')).length, 6);
});

test('only what the comp app draws the same way stays apart', () => {
  const plan = (ls: unknown[], o = {}) => {
    const p = planCompositeExport(ls as never, canvas, { scope: 'canvas', ...o });
    return { p, main: p.doc.comps.find((c) => c.id === p.doc.open[0])!, comp: (id?: string) => p.doc.comps.find((c) => c.id === id)! };
  };
  // A normal layer at half opacity carries what is clipped onto it, drawn with its own opacity
  let r = plan([L('base', { sortOrder: 1, opacity: 0.5 }), L('c', { sortOrder: 2, clipToBelow: true }), L('m', { sortOrder: 3, blendMode: 'multiply' })]);
  assert.deepEqual(r.main.layers.map((l) => [l.name, l.blend, l.opacity]), [['m', 'MULTIPLY', 100], ['base', 'NORMAL', 100], ['Paper', 'NORMAL', 100]]);
  assert.deepEqual(r.p.renders.find((j) => j.unit.show[0] === 'base')!.unit.neutral, []);
  // A multiply layer under the clip: they cannot be one picture
  r = plan([L('base', { sortOrder: 1, blendMode: 'multiply' }), L('c', { sortOrder: 2, clipToBelow: true }), L('top', { sortOrder: 3 })]);
  assert.deepEqual(r.main.layers.map((l) => l.name), ['top', 'base (merged)']);
  assert.equal(r.p.notes[0].kind === 'merged' && r.p.notes[0].cause, 'clip');
  // Soft light differs between the programs: merged, layers above it stay
  r = plan([L('bg', { sortOrder: 1 }), L('soft', { sortOrder: 2, blendMode: 'soft_light' }), L('ink', { sortOrder: 3, blendMode: 'linear_burn' })]);
  assert.deepEqual(r.main.layers.map((l) => [l.name, l.blend]), [['ink', 'LINEAR_BURN'], ['soft (merged)', 'NORMAL']]);
  // See-through folder with a multiply layer: opened up so it still blends with what is below the folder
  r = plan([L('bg', { sortOrder: 1 }), L('f', { layerType: 'group', sortOrder: 2, opacity: 1 }), L('mul', { parentId: 'f', sortOrder: 1, blendMode: 'multiply' })]);
  assert.deepEqual(r.main.layers.map((l) => l.name), ['mul', 'bg', 'Paper']);
  // ...and a half-opacity one too (its opacity goes onto each layer, as Lumina does)
  r = plan([L('f', { layerType: 'group', sortOrder: 2, opacity: 0.5 }), L('x', { parentId: 'f', sortOrder: 1 }), L('y', { parentId: 'f', sortOrder: 2 })]);
  assert.deepEqual(r.main.layers.map((l) => [l.name, l.opacity]), [['y', 50], ['x', 50], ['Paper', 100]]);
  // A fully opaque see-through folder of normal layers, and a screen folder, stay precomps
  r = plan([L('f', { layerType: 'group', sortOrder: 2 }), L('x', { parentId: 'f', sortOrder: 1 }),
    L('s', { layerType: 'group', sortOrder: 3, blendMode: 'screen' }), L('mul', { parentId: 's', sortOrder: 1, blendMode: 'multiply' })]);
  assert.deepEqual(r.main.layers.map((l) => [l.name, l.blend, Boolean(l.comp)]), [['s', 'SCREEN', true], ['f', 'NORMAL', true], ['Paper', 'NORMAL', false]]);
  assert.deepEqual(r.comp(r.main.layers[0].comp).layers.map((l) => l.blend), ['MULTIPLY']);
  // Merging inside a precomp stays inside it (no paper) and follows the drawings frame by frame
  r = plan([...anim.map((l: any) => (l.id === 'anim' ? { ...l, parentId: 's', sortOrder: 1 } : l)),
    L('s', { layerType: 'group', sortOrder: 3, blendMode: 'screen' }), L('hue', { parentId: 's', sortOrder: 2, blendMode: 'hue' })]);
  const inner = r.comp(r.main.layers[0].comp);
  assert.deepEqual(inner.layers.map((l) => l.name), ['hue (merged)']);
  const frames = r.p.renders.filter((j) => j.unit.key.startsWith('run:'));
  assert.equal(frames.length, 6);
  assert.deepEqual(frames.map((j) => j.unit.frame), [0, 1, 2, 3, 4, 5]);
  assert.equal(frames[0].unit.paper, false);
  // A see-through folder's mask cuts each layer (opened up); a drawn-alone folder's mask cuts it whole
  const masked = (blendMode: string) => plan([L('f', { layerType: 'group', sortOrder: 2, blendMode }), L('x', { parentId: 'f', sortOrder: 1 }),
    L('y', { parentId: 'f', sortOrder: 2 }), L('mk', { parentId: 'f', layerType: 'mask', sortOrder: 9 })]);
  assert.deepEqual(masked('normal').p.renders.map((j) => j.unit.show), [['y'], ['x']]);
  r = masked('multiply');
  assert.deepEqual(r.p.renders.map((j) => [j.unit.show, j.unit.neutral]), [[['f'], ['f']]]);
  assert.equal(r.main.layers[0].blend, 'MULTIPLY');
});

test('shots become comps and the film strings them together', () => {
  const layers = [
    L('s1', { layerType: 'group', sortOrder: 100, meta: { shot: { number: 'C1' } } }),
    ...anim.map((l: any) => (l.id === 'anim' ? { ...l, parentId: 's1' } : l)),
    L('s2', { layerType: 'group', sortOrder: 50, meta: { shot: {} } }),
    L('x', { parentId: 's2', sortOrder: 1 }),
    L('bg', { sortOrder: 1 }),
  ];
  const film = planCompositeExport(layers, canvas, { scope: 'film' });
  const top = film.doc.comps.find((c) => c.id === film.doc.open[0])!;
  assert.equal(top.frames, 7);
  assert.deepEqual(top.layers.map((l) => [l.name, l.start]), [['2 s2', 6], ['C1 s1', 0]]);
  const shot1 = film.doc.comps.find((c) => c.name === 'C1 s1')!;
  assert.deepEqual(shot1.layers.map((l) => l.name), ['anim', 'bg', 'Paper']);
  const each = planCompositeExport(layers, canvas, { scope: 'each' });
  assert.equal(each.doc.open.length, 2);
  const cur = planCompositeExport(layers, canvas, { scope: 'current', currentShotId: 's2' });
  assert.deepEqual(cur.doc.comps.find((c) => c.id === cur.doc.open[0])!.layers.map((l) => l.name), ['x', 'bg', 'Paper']);
});

test('blend names and matrices', () => {
  assert.equal(compositeBlend('color_dodge'), 'COLOR_DODGE');
  assert.equal(compositeBlend('marker-color'), null);
  const k = affineToKey({ a: 0, b: 2, c: -2, d: 0, tx: 5, ty: 6, isIdentity: false }, 3, 0.5);
  assert.deepEqual(k, { frame: 3, px: 5, py: 6, sx: 200, sy: 200, rot: 90, opacity: 50 });
});

test('the script runs against a stand-in of the compositing app', () => {
  const layers = [
    ...anim,
    L('paper', { sortOrder: 10, keyframes: undefined, meta: { keyframes: [
      { frame: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 0, pivotY: 0, easing: 'linear' },
      { frame: 2, x: 10, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 0, pivotY: 0, easing: 'linear', opacity: 0.5 },
    ] } }),
    L('clip', { sortOrder: 11, clipToBelow: true }),
    L('topClip', { sortOrder: 12, clipToBelow: true }),
  ];
  const plan = planCompositeExport(layers, canvas, { scope: 'canvas', clipMode: 'matte' });
  const main = plan.doc.comps.find((c) => c.id === plan.doc.open[0])!;
  assert.deepEqual(main.layers.filter((l) => l.clipToBelow).map((l) => l.name), ['topClip', 'clip']);
  const script = buildCompositeScript(plan.doc, { noProject: 'n', missing: 'm', undo: 'u', precomps: 'p', footage: 'f', done: 'd' });
  assert.ok(script.includes('below.enabled = wasEnabled;'));
  assert.ok(/^[\x00-\x7f]*$/.test(script), 'ASCII only');
  const log: string[] = [];
  const madeLayers: any[] = [];
  // Keys like the real thing: setting a value at a time adds (or replaces) a key there, and once the
  // last time-remap key is removed the property is switched off and refuses key edits
  const prop = (name: string, layer?: any): any => {
    const keys: Array<{ t: number; v: unknown }> = [];
    const live = () => {
      if (name === 'ADBE Time Remapping' && layer && !layer.timeRemapEnabled) throw new Error(`hidden ${name}`);
    };
    const p: any = {
      get numKeys() { return keys.length; },
      keyTime: (i: number) => keys[i - 1].t,
      setValue: (v: unknown) => log.push(`${name}=${JSON.stringify(v)}`),
      setValuesAtTimes: (t: number[], v: unknown[]) => log.push(`${name}@${t.length}`),
      removeKey: (i: number) => {
        live();
        keys.splice(i - 1, 1);
        if (name === 'ADBE Time Remapping' && !keys.length) layer.timeRemapEnabled = false;
      },
      setInterpolationTypeAtKey: () => live(),
      addKey: (t: number) => {
        live();
        if (!keys.some((k) => k.t === t)) { keys.push({ t, v: t }); keys.sort((x, y) => x.t - y.t); }
        return keys.findIndex((k) => k.t === t) + 1;
      },
      setValueAtKey: (i: number, v: unknown) => { live(); keys[i - 1].v = v; },
      setValueAtTime: (t: number, v: any) => {
        live();
        const at = keys.findIndex((k) => k.t === t);
        if (at >= 0) keys[at].v = v; else { keys.push({ t, v }); keys.sort((a, b) => a.t - b.t); }
        log.push(`${name}:${t}:${v?.text ?? v}`);
      },
      property: (n: string) => prop(n, layer),
      _keys: keys,
    };
    return p;
  };
  const mkLayer = (src: any) => {
    const layer: any = { src, name: '', enabled: true, setTrackMatte: (m: any) => {
      m.enabled = false;
      log.push(`matte:${layer.name}:${m.name}`);
    } };
    const props = new Map<string, any>();
    let remap = false;
    Object.defineProperty(layer, 'timeRemapEnabled', {
      get: () => remap,
      set: (v: boolean) => {
        const was = remap;
        remap = v;
        // Switching it on adds a key at the start and one at the end of the source
        if (v && !was) { const p = layer.property('ADBE Time Remapping'); p._keys.push({ t: 0, v: 0 }, { t: 9, v: 9 }); }
      },
    });
    layer.property = (n: string) => { if (!props.has(n)) props.set(n, prop(n, layer)); return props.get(n); };
    return layer;
  };
  const mkComp = (name: string) => {
    const comp: any = { name, layers: [] as any[], markerProperty: prop('marker'), openInViewer: () => log.push(`open:${name}`) };
    comp.layers.add = (src: any) => { const l = mkLayer(src); comp.layers.push(l); madeLayers.push(l); log.push(`add:${name}`); return l; };
    comp.layers.addSolid = () => { const l = mkLayer(null); comp.layers.push(l); return l; };
    return comp;
  };
  const project = {
    items: { addFolder: (n: string) => ({ name: n }), addComp: (n: string) => mkComp(n) },
    importFile: (io: any) => ({ io, mainSource: {} }),
  };
  const sandbox = {
    app: { project, beginUndoGroup: () => {}, endUndoGroup: () => {} },
    alert: (m: string) => log.push(`alert:${m}`),
    File: function (p: string) { return { fsName: p, exists: true, parent: { fsName: '/pkg' } }; },
    $: { fileName: '/pkg/build.jsx' },
    ImportOptions: function (this: any, f: any) { this.file = f; },
    AlphaMode: { STRAIGHT: 1 }, KeyframeInterpolationType: { HOLD: 1 }, TrackMatteType: { ALPHA: 1 },
    BlendingMode: { NORMAL: 0, MULTIPLY: 1 }, MarkerValue: function (this: any, t: string) { this.text = t; },
  };
  new Function(...Object.keys(sandbox), script)(...Object.values(sandbox));
  assert.equal(log[log.length - 1], 'alert:d');
  assert.deepEqual(log.filter((l) => l.startsWith('matte:')), ['matte:topClip:paper', 'matte:clip:paper']);
  assert.equal(madeLayers.find((l) => l.name === 'paper')?.enabled, true);
  assert.ok(log.some((l) => l.startsWith('ADBE Position@3')), 'per-frame moves');
  assert.ok(log.some((l) => l.startsWith('open:')));
  // The track layer's remap keys are exactly ours (the two added on switching it on are gone)
  const track = madeLayers.find((l) => l.timeRemapEnabled);
  assert.deepEqual(track.property('ADBE Time Remapping')._keys.map((k: any) => [k.t * 24, k.v * 24]), [[0, 1], [2, 2], [3, 1], [5, 0]]);
});
