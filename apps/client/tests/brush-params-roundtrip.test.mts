import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as Storage;

const { BrushPackageManager, DEFAULT_COMMUNITY_PRESETS } = await import('@atelier/shared');
const { brushPresetFromProps, brushPropsFromPreset } = await import('../src/utils/brushPresetSnapshot.ts');
const { BRUSH_TOOL_DEFAULTS, loadBrushTool, saveBrushTool } = await import('../src/engine/brushToolSettings.ts');
type Props = import('../src/engine/BrushRenderer.ts').BrushProperties;

const TIP = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const GRAIN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

/** Every setting the brush detail dialog can change, each away from its default */
const tuned: Props = {
  ...(BRUSH_TOOL_DEFAULTS.brush as Props),
  size: 77, minSize: 11, color: '#123456', secondaryColor: '#abcdef', opacity: 0.61, flow: 0.42, hardness: 0.33,
  strokeBlendMode: 'overlay', antiAlias: 'strong', spacing: 0.09, isEraser: false, stabilizerLevel: 7, scatter: 0.21,
  customBrushUrl: TIP, brushType: 'airbrush',
  pressureCurve: { type: 'custom', points: [{ x: 0, y: 0 }, { x: 0.4, y: 0.7 }, { x: 1, y: 1 }] } as Props['pressureCurve'],
  colorMixing: 0.3, paintAmount: 0.55, snapToRuler: true,
  textureDensity: 0.4, textureScale: 2.5, textureInvert: true, textureBlendMode: 'overlay', customTextureUrl: GRAIN,
  dualBrush: true, dualSize: 0.6, dualSpacing: 0.5, dualScatter: 1.2, dualTipShape: 'square' as Props['dualTipShape'], dualTipUrl: TIP, dualBlendMode: 'screen' as Props['dualBlendMode'],
  tipUrls: [TIP, GRAIN], tipPlayMode: 'random' as Props['tipPlayMode'],
  colorDynamics: { scope: 'perStroke', hueJitter: 0.2, fgBgJitter: 0.3 },
  hueJitter: 0.1, satJitter: 0.2, valJitter: 0.3, fgBgMix: 0.4,
  airbrushBuildUp: 0.7, textureSoft: true, textureDepthMin: 0.3, textureDepthResponse: 2, textureMovement: 0.6, dabCount: 5, scatterBoth: true, flipX: true, flipY: true,
  angleMode: 'fixed', tipAngle: 30, roundness: 0.5, tiltSize: 0.4, colorStretch: 0.6, mixMode: 'smudge',
  wetEdges: true, wetEdgeStrength: 0.7, wetEdgeWidth: 0.4, wetEdgeDarkness: 0.6,
  pigmentBlendMode: 'oklab' as Props['pigmentBlendMode'], pigmentStrength: 0.5, chargeDepletion: 0.3,
  dynamics: {
    size: { pressure: true, tilt: false, velocity: true, velocityInvert: true, random: 0.1, min: 0.2, pressureCurve: [0, 0, 0.5, 0.8, 1, 1] },
    opacity: { pressure: false, tilt: true, velocity: false, random: 0, min: 0.3 },
    flow: { pressure: true, tilt: false, velocity: false, random: 0.2, min: 0.1 },
    angle: { random: 0.5 },
    scatter: { pressure: true, random: 0.3 },
    roundness: { pressure: true, tilt: true, random: 0.4, min: 0.3 },
    count: { pressure: true, random: 0.5 },
    colorMix: { velocity: true, random: 0.1 },
    velocityResponse: { fullSpeed: 3, smoothing: 0.5 },
  },
  strokeTaper: { enabled: true, taperStartPx: 30, taperEndPx: 60, taperMinSizeRatio: 0.1, taperOpacity: true },
  postCorrection: 4,
};

/** Settings that belong to the painter, not to the brush */
const NOT_STORED = new Set(['color', 'secondaryColor']);

function diff(expected: Props, actual: Partial<Props>) {
  const lost: string[] = [];
  for (const key of Object.keys(expected) as (keyof Props)[]) {
    if (NOT_STORED.has(key)) continue;
    try {
      assert.deepEqual(actual[key], expected[key]);
    } catch {
      lost.push(`${key}: ${JSON.stringify(expected[key])} → ${JSON.stringify(actual[key])}`);
    }
  }
  return lost;
}

const painter = { color: '#ff0000', secondaryColor: '#00ff00' };
const base = { id: 'brush_roundtrip', name: '01', createdAt: 1 };

test('存回 then picking the brush again restores every detail setting', () => {
  const preset = brushPresetFromProps(tuned, base);
  assert.deepEqual(diff(tuned, brushPropsFromPreset(preset, painter)), []);
});

test('a brush exported as .asbrush and imported again keeps every detail setting', () => {
  const preset = brushPresetFromProps(tuned, base);
  const [imported] = BrushPackageManager.brushesFromJson(JSON.parse(BrushPackageManager.exportPresetToJson(preset)))!;
  assert.deepEqual(diff(tuned, brushPropsFromPreset(imported, painter)), []);
});

test('a brush exported in an .asbrushpack (shared images) and imported again keeps every detail setting', () => {
  const preset = brushPresetFromProps(tuned, base);
  const twin = brushPresetFromProps(tuned, { ...base, id: 'brush_twin' });
  const json = BrushPackageManager.exportPackToJson({ name: 'pack', author: 'me', version: '1', createdAt: 1, brushes: [preset, twin] });
  const brushes = BrushPackageManager.brushesFromJson(JSON.parse(json))!;
  assert.equal(brushes.length, 2);
  for (const brush of brushes) assert.deepEqual(diff(tuned, brushPropsFromPreset(brush, painter)), []);
});

test('the tool settings saved for the next launch keep every detail setting', () => {
  store.clear();
  saveBrushTool('brush', tuned);
  assert.deepEqual(diff(tuned, loadBrushTool('brush')), []);
});

test('picking a brush that stores less never keeps the previous brush settings', () => {
  // A built-in brush without the newer settings must fall back to the defaults, not inherit them
  const plain = DEFAULT_COMMUNITY_PRESETS.find((brush) => brush.id === 'preset_rough_pastel')!;
  const props = brushPropsFromPreset(plain, painter);
  for (const key of ['strokeTaper', 'postCorrection', 'dynamics', 'dualBrush', 'textureDensity', 'wetEdges', 'tipUrls', 'strokeBlendMode'] as const) {
    assert.deepEqual(props[key], BRUSH_TOOL_DEFAULTS.brush[key], key);
  }
});
