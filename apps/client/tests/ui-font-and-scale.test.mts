import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import postcss from 'postcss';
import config, { scaleUiFontSize } from '../postcss.config.js';
import { SYNCABLE_PREF_KEYS, isSafePreferenceKey } from '../src/services/cloudSync/settingsBundle.ts';

function mockBrowser(t: TestContext) {
  const storage = new Map<string, string>();
  const properties = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const style = { fontSize: '', setProperty: (key: string, value: string) => properties.set(key, value) };
  const globals = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    document: { documentElement: { style, dataset } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { storage, properties, style, dataset };
}

test('font scale loads before paint and clamps without resizing the root', async (t) => {
  const { storage, properties, style } = mockBrowser(t);
  storage.set('atelier_ui_scale', '0.75');
  storage.set('atelier_ui_font_scale', '1.24');
  const scale = await import('../src/theme/uiScale.ts');
  scale.applyUiScale();
  assert.equal(style.fontSize, '12px');
  assert.equal(properties.get('--ui-font-scale'), '1.24');
  for (const [input, expected] of [[0.2, 0.85], [2, 1.5], [1.126, 1.13], [NaN, 1]] as const) {
    scale.setUiFontScale(input);
    assert.equal(scale.getUiFontScale(), expected);
    assert.equal(storage.get('atelier_ui_font_scale'), String(expected));
    assert.equal(properties.get('--ui-font-scale'), String(expected));
    assert.equal(style.fontSize, '12px');
  }
});

test('all six font presets apply their metadata and invalid preferences fall back to system', async (t) => {
  const { storage, properties, dataset } = mockBrowser(t);
  storage.set('atelier_ui_font_preset', 'invalid');
  const fonts = await import('../src/theme/themes.ts');
  assert.equal(fonts.getUiFontPreset(), 'system');
  assert.equal(fonts.loadUiFontPreset(), 'system');
  assert.equal(fonts.getUiFontPresetMeta('invalid').id, 'system');
  assert.equal(fonts.isUiFontPreset('invalid'), false);
  assert.deepEqual(fonts.UI_FONT_PRESETS.map(({ id }) => id),
    ['system', 'rounded', 'handwriting', 'bold', 'serif', 'mono']);
  for (const preset of fonts.UI_FONT_PRESETS) {
    assert.ok(fonts.isUiFontPreset(preset.id));
    fonts.applyUiFontPreset(preset.id);
    assert.equal(properties.get('--ui-font-family'), preset.family);
    assert.equal(properties.get('--ui-font-letter-spacing'), preset.letterSpacing);
    assert.equal(dataset.fontPreset, preset.id);
  }
  fonts.setUiFontPreset('rounded');
  assert.equal(fonts.loadUiFontPreset(), 'rounded');
  assert.equal(dataset.fontPreset, 'rounded');
});

test('both font preferences are safe to sync', () => {
  for (const key of ['atelier_ui_font_scale', 'atelier_ui_font_preset']) {
    assert.ok(SYNCABLE_PREF_KEYS.includes(key));
    assert.equal(isSafePreferenceKey(key), true);
  }
});

test('only rem font sizes receive the font multiplier after px conversion', async () => {
  const input = 'html { font-size: 16px; } .foo { font-size: 12px; width: 12px; }';
  const standalone = await postcss([scaleUiFontSize()]).process(input, { from: undefined });
  assert.equal(standalone.css, input);
  const result = await postcss(config.plugins).process(input + `
    .bar { font-size: 0.75rem; line-height: 1rem; }
    @media (min-width: 640px) { html, :root { font-size: 1rem; } .small { font-size: 11px; } }
  `, { from: undefined });
  const multiplier = 'calc((0.75rem) * var(--ui-font-scale, 1))';
  assert.ok(result.css.includes('html { font-size: 1rem; }'));
  assert.ok(result.css.includes(`.foo { font-size: ${multiplier}; width: 0.75rem; }`));
  assert.ok(result.css.includes(`.bar { font-size: ${multiplier}; line-height: 1rem; }`));
  assert.ok(result.css.includes('@media (min-width: 640px) { html, :root { font-size: 1rem; }'));
  assert.ok(result.css.includes('.small { font-size: calc((0.6875rem) * var(--ui-font-scale, 1)); }'));
  const repeated = await postcss([scaleUiFontSize()]).process(result.css, { from: undefined });
  assert.equal(repeated.css, result.css);
});
