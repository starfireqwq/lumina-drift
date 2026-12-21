/**
 * v1.9.0 M8 Unit Verification Suite
 * Covers:
 *  1. Text-in-Shape (horizontal & vertical contour-fitted reflow, resize reflow, comic balloon reflow)
 *  2. Symmetry & Kaleidoscope 2..32 axes + angleDeg rotation math
 *  3. GLSL Fragment Shader sandbox validation, pure-shader plugin manifest parsing,
 *     and Community Asset Pack SHA-256 verification + install / clean uninstall lifecycle
 */
import assert from 'node:assert/strict';
import {
  buildTextShapeOutlinePoints,
  computeSymmetryPoints,
  normalizeTextMeta,
  shapeSafeChordAt,
  SYMMETRY_MAX_AXES,
  type LayerTextMeta,
} from '@atelier/shared';
import { layoutText, type TextMeasurer } from '../src/engine/textLayer';
import { layoutBalloonText } from '../src/utils/comicBubbleGeometry';
import { parsePlugin } from '../src/plugins/pluginApi';
import { buildPluginFragmentShader, validatePluginGlsl } from '../src/plugins/pluginShaderRunner';
import {
  fetchAndVerifyMarketplaceAssetPack,
  fetchAndVerifyMarketplacePlugin,
  getBuiltinMarketplaceEntries,
} from '../src/plugins/pluginMarketplace';
import {
  getInstalledAssetPacks,
  getPackPaperTextures,
  installAssetPack,
  uninstallAssetPack,
} from '../src/plugins/assetPackStore';
import { colorHistoryStore } from '../src/services/colorHistoryStore';

// Minimal deterministic localStorage shim for Node execution
const memStorage = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { memStorage.set(k, String(v)); },
      removeItem: (k: string) => { memStorage.delete(k); },
      clear: () => { memStorage.clear(); },
      get length() { return memStorage.size; },
      key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
    },
    configurable: true,
  });
}

const monoMeasurer: TextMeasurer = {
  measure(text, font) {
    return Array.from(text).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? font.size : font.size * 0.58), 0);
  },
};

async function run() {
  // ---------------- 1. Text-in-Shape ----------------
  const midEllipse = shapeSafeChordAt('ellipse', 320, 220, 16, 100, 20, false);
  const topEllipse = shapeSafeChordAt('ellipse', 320, 220, 16, 22, 20, false);
  assert.ok(midEllipse.span > topEllipse.span * 1.4, `Expected middle ellipse chord (${midEllipse.span}) > top chord (${topEllipse.span})`);

  const midSpiky = shapeSafeChordAt('spiky', 320, 220, 16, 100, 20, false);
  assert.ok(midSpiky.span < midEllipse.span, 'Spiky inner valley chord must be narrower than smooth ellipse');

  const speechOutline = buildTextShapeOutlinePoints('speech', 300, 200);
  assert.ok(speechOutline.length >= 40, 'Speech outline must have smooth contour points');

  const baseMeta: LayerTextMeta = {
    content: '這是一段測試漫畫對話框形狀內自動排版的長句內容，縮放形狀時每行寬度必須跟著曲線重新換行。',
    x: 40,
    y: 40,
    vertical: false,
    fontFamily: 'sans-serif',
    fontSize: 18,
    color: '#111827',
    strokeColor: '#ffffff',
    strokeWidth: 0,
    lineHeight: 1.3,
    align: 'center',
    box: { width: 280, height: 200 },
    shapeBox: { shape: 'ellipse', padding: 20, showOutline: true },
  };
  const normalized = normalizeTextMeta(baseMeta)!;
  assert.equal(normalized.shapeBox?.shape, 'ellipse');
  assert.equal(normalized.shapeBox?.padding, 20);

  const hLayout = layoutText(baseMeta, monoMeasurer);
  assert.ok(hLayout.lines.length >= 3, `Expected multi-line horizontal shape layout, got ${hLayout.lines.length}`);
  for (const line of hLayout.lines) {
    assert.ok(line.x >= 0 && line.x + line.w <= 281, `Horizontal line out of box bounds: x=${line.x}, w=${line.w}`);
  }
  const widerLayout = layoutText({ ...baseMeta, box: { width: 420, height: 220 } }, monoMeasurer);
  assert.ok(widerLayout.lines.length < hLayout.lines.length, 'Resizing shape wider must reflow into fewer lines');

  // Vertical Text-in-Shape
  const vLayout = layoutText({ ...baseMeta, vertical: true, box: { width: 240, height: 280 } }, monoMeasurer);
  assert.ok(vLayout.lines.length >= 2, `Expected multi-column vertical shape layout, got ${vLayout.lines.length}`);
  for (const col of vLayout.lines) {
    assert.ok(col.y >= 0 && col.y + col.h <= 282, `Vertical column out of box bounds: y=${col.y}, h=${col.h}`);
  }

  // Comic Balloon contour-fitted layout (horizontal & vertical)
  const balloonH = layoutBalloonText({
    x: 0, y: 0, width: 260, height: 180, shape: 'oval',
    text: '台詞自動依橢圓對話框曲線計算每行安全寬度並即時重排！',
    fontSize: 16, fontFamily: 'sans-serif', orientation: 'horizontal', lineHeight: 1.25,
  });
  assert.ok(balloonH.items.length >= 2, 'Oval comic balloon should wrap into multiple horizontal lines');
  const balloonHSmall = layoutBalloonText({
    x: 0, y: 0, width: 170, height: 180, shape: 'oval',
    text: '台詞自動依橢圓對話框曲線計算每行安全寬度並即時重排！',
    fontSize: 16, fontFamily: 'sans-serif', orientation: 'horizontal', lineHeight: 1.25,
  });
  assert.ok(balloonHSmall.items.length > balloonH.items.length, 'Shrinking comic balloon width must reflow into more lines');
  const balloonV = layoutBalloonText({
    x: 0, y: 0, width: 220, height: 240, shape: 'thought',
    text: '直排思考雲朵對話框自動貼合輪廓排版測試文字',
    fontSize: 16, fontFamily: 'sans-serif', orientation: 'vertical', lineHeight: 1.25,
  });
  assert.ok(balloonV.items.length > 0, 'Vertical thought balloon must produce positioned glyphs');

  // ---------------- 2. Symmetry & Kaleidoscope 2..32 + angleDeg ----------------
  assert.equal(SYMMETRY_MAX_AXES, 32);
  const radial32 = computeSymmetryPoints(
    { x: 600, y: 500 },
    { mode: 'radial', axesCount: 32, centerX: 500, centerY: 500, angleDeg: 0, kaleidoscope: false },
  );
  assert.equal(radial32.length, 32, `Expected 32 radial symmetry points, got ${radial32.length}`);

  const kaleido32 = computeSymmetryPoints(
    { x: 600, y: 517 },
    { mode: 'radial', axesCount: 32, centerX: 500, centerY: 500, angleDeg: 0, kaleidoscope: true },
  );
  assert.equal(kaleido32.length, 64, `Expected 64 kaleidoscope points for 32 petals, got ${kaleido32.length}`);

  const k0 = computeSymmetryPoints(
    { x: 600, y: 530 },
    { mode: 'radial', axesCount: 6, centerX: 500, centerY: 500, angleDeg: 0, kaleidoscope: true },
  );
  const k25 = computeSymmetryPoints(
    { x: 600, y: 530 },
    { mode: 'radial', axesCount: 6, centerX: 500, centerY: 500, angleDeg: 25, kaleidoscope: true },
  );
  assert.equal(k0.length, 12);
  assert.equal(k25.length, 12);
  assert.notDeepEqual(k0, k25, 'Rotating kaleidoscope axis angleDeg must rotate mirror planes');

  const twoAxisRotated = computeSymmetryPoints(
    { x: 600, y: 520 },
    { mode: '2-axis', axesCount: 2, centerX: 500, centerY: 500, angleDeg: 35 },
  );
  assert.equal(twoAxisRotated.length, 4);
  for (const p of twoAxisRotated) {
    const r = Math.hypot(p.x - 500, p.y - 500);
    assert.ok(Math.abs(r - Math.hypot(100, 20)) < 0.2, 'Rotated 2-axis reflections must preserve radius from center');
  }

  // ---------------- 3. GLSL Shader Sandbox & Community Asset Packs ----------------
  assert.throws(() => validatePluginGlsl('#extension GL_OES_standard_derivatives : enable\nvoid main(){}'), /#extension/);
  assert.throws(() => validatePluginGlsl('void main(){ while(true){} }'), /while/);
  assert.throws(() => validatePluginGlsl('void main(){ for(;;){} }'), /for\(;;\)/);
  assert.throws(() => validatePluginGlsl('float helper(float x){ return x; }'), /luminaFilter/);

  const validGlsl = 'vec4 luminaFilter(vec2 uv, vec4 color) { return vec4(color.rgb * u_gain, color.a); }';
  const builtShader = buildPluginFragmentShader(validGlsl, [
    { key: 'gain', kind: 'range', label: 'Gain', initial: 1, min: 0, max: 2 },
    { key: 'tint', kind: 'color', label: 'Tint', initial: '#ff0088' },
  ]);
  assert.ok(builtShader.includes('uniform float u_gain;'));
  assert.ok(builtShader.includes('uniform vec4 u_tint;'));
  assert.ok(builtShader.includes('void main()'));

  // Pure JSON + GLSL manifest without JS script must parse cleanly
  const pureShaderManifest = parsePlugin({
    apiVersion: 2,
    id: 'test-pure-glsl',
    name: 'Pure GLSL Test',
    version: '1.0.0',
    author: 'Test',
    permissions: ['filters'],
    commands: [],
    panels: [],
    filters: [
      {
        id: 'gain-shader',
        label: 'Gain Shader',
        group: 'effect',
        engine: 'glsl',
        tilePadding: 0,
        params: [{ key: 'gain', kind: 'range', label: 'Gain', initial: 1, min: 0, max: 3 }],
        fragmentShader: validGlsl,
      },
    ],
    script: '',
  });
  assert.equal(pureShaderManifest.apiVersion, 2);
  assert.equal(pureShaderManifest.filters[0].engine, 'glsl');

  // Built-in marketplace entries: verify GLSL shaders & Asset Packs + SHA-256 tamper protection
  const entries = await getBuiltinMarketplaceEntries();
  const glslEntries = entries.filter((e) => e.isGlslShader);
  const packEntries = entries.filter((e) => e.entryKind === 'asset-pack');
  assert.ok(glslEntries.length >= 2, `Expected >=2 built-in GLSL shader plugins, found ${glslEntries.length}`);
  assert.ok(packEntries.length >= 2, `Expected >=2 built-in Community Asset Packs, found ${packEntries.length}`);

  const verifiedShader = await fetchAndVerifyMarketplacePlugin(glslEntries[0]);
  assert.equal(verifiedShader.manifest.apiVersion, 2);
  assert.equal(verifiedShader.manifest.filters[0].engine, 'glsl');

  await assert.rejects(
    () => fetchAndVerifyMarketplacePlugin({ ...glslEntries[0], sha256: '0'.repeat(64) }),
    /SHA-256 integrity mismatch/,
  );

  // Community Asset Pack: SHA-256 verify -> install -> verify artifacts -> clean uninstall -> verify zero leftovers
  const targetPackEntry = packEntries[0];
  const { pack, verifiedSha256 } = await fetchAndVerifyMarketplaceAssetPack(targetPackEntry);
  assert.equal(pack.id, targetPackEntry.id);
  await assert.rejects(
    () => fetchAndVerifyMarketplaceAssetPack({ ...targetPackEntry, sha256: 'f'.repeat(64) }),
    /SHA-256 integrity mismatch/,
  );

  const palettesBefore = colorHistoryStore.getState().pinnedSets.length;
  const record = await installAssetPack(pack, verifiedSha256);
  assert.equal(getInstalledAssetPacks().some((r) => r.manifest.id === pack.id), true);
  assert.equal(colorHistoryStore.getState().pinnedSets.length, palettesBefore + pack.palettes.length);
  assert.equal(record.installedGradientIds.length, pack.gradients.length);
  assert.equal(getPackPaperTextures().filter((t) => t.packId === pack.id).length, pack.paperTextures.length);

  const removed = await uninstallAssetPack(pack.id);
  assert.equal(removed, true);
  assert.equal(getInstalledAssetPacks().some((r) => r.manifest.id === pack.id), false);
  assert.equal(colorHistoryStore.getState().pinnedSets.length, palettesBefore);
  assert.equal(getPackPaperTextures().filter((t) => t.packId === pack.id).length, 0);

  console.log('PASS v19-m8-unit.check.ts (Text-in-Shape, Symmetry/Kaleidoscope 32-axis + angle, GLSL Shader sandbox & Asset Pack install/uninstall)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
