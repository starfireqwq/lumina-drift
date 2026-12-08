import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_COMMUNITY_PRESETS } from '@atelier/shared';
import { DEFAULT_SHORTCUTS, type ShortcutItem } from '../src/engine/ShortcutManager.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { brushDisplayName, brushGroupLabel } from '../src/services/brushDisplayNames.ts';
import { nextGroupName } from '../src/utils/canvasName.ts';
import { localizeShortcut } from '../src/utils/shortcutLabels.ts';

test('all default shortcuts have names and descriptions in the four locales', () => {
  const locales = { 'zh-TW': zhTW, 'zh-CN': zhCN, 'en-US': enUS, 'ja-JP': jaJP };
  for (const { id } of DEFAULT_SHORTCUTS) {
    for (const [language, t] of Object.entries(locales)) {
      const translation = t.shortcutActions[id];
      assert.ok(translation?.name.trim(), `${language}: shortcut ${id} needs a name`);
      assert.ok(translation?.desc.trim(), `${language}: shortcut ${id} needs a description`);
    }
    assert.doesNotMatch(enUS.shortcutActions[id].name, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, id);
  }
});

test('localizeShortcut uses translated text and falls back for unknown actions', () => {
  const { label, hint } = localizeShortcut(DEFAULT_SHORTCUTS[0], enUS);
  assert.equal(label, enUS.shortcutActions[DEFAULT_SHORTCUTS[0].id].name);
  assert.equal(hint, enUS.shortcutActions[DEFAULT_SHORTCUTS[0].id].desc);

  const plugin: ShortcutItem = {
    id: 'plugin_panel_example',
    category: 'plugins',
    name: '外掛面板（Plugin Panel）',
    description: 'Plugin description',
    defaultCombo: '',
    currentCombo: '',
  };
  const expected = { label: '外掛面板', hint: plugin.description };
  assert.deepEqual(localizeShortcut(plugin, enUS), expected);
  assert.deepEqual(localizeShortcut({ ...plugin, name: '外掛面板 (Plugin Panel)' }, jaJP), expected);
});

test('brushDisplayName localizes current and legacy built-in names and preserves renames', () => {
  for (const brush of DEFAULT_COMMUNITY_PRESETS) {
    assert.ok(enUS.brushPreset.builtinNames[brush.id]?.trim(), brush.id);
    assert.equal(brushDisplayName(brush, enUS), enUS.brushPreset.builtinNames[brush.id]);
  }
  const id = 'preset_csp_gpen';
  assert.equal(brushDisplayName({ id, name: 'My Inking Pen' }, enUS), 'My Inking Pen');
  assert.equal(brushDisplayName({ id, name: '經典 G 筆 (G-Pen)' }, enUS), enUS.brushPreset.builtinNames[id]);
  assert.equal(
    brushDisplayName({ id: 'preset_csp_watercolor', name: '逼真濃淡水彩 (Wet Watercolor)' }, jaJP),
    jaJP.brushPreset.builtinNames.preset_csp_watercolor,
  );
});

test('brushGroupLabel translates built-in groups and preserves custom group names', () => {
  assert.equal(brushGroupLabel('厚塗插畫', enUS), 'Impasto Illustration');
  assert.equal(brushGroupLabel('自訂筆刷', zhCN), '自定义笔刷');
  assert.equal(brushGroupLabel('My Brushes', jaJP), 'My Brushes');
});

test('nextGroupName keeps the default template and skips occupied localized names', () => {
  const layers = [
    { id: 'plain', name: 'Renamed Group', layerType: 'group' },
    { id: 'animation', name: 'Animation', layerType: 'group', meta: { animation: {} } },
    { id: 'cel', name: 'Cel', layerType: 'group', parentId: 'animation' },
    { id: 'traditional', name: '圖層組 2', layerType: 'raster' },
    { id: 'english', name: 'Layer Group 2', layerType: 'raster' },
  ];
  assert.equal(nextGroupName([]), '圖層組 1');
  assert.equal(nextGroupName(layers), '圖層組 3');
  assert.equal(nextGroupName(layers, enUS.layers.defaultGroupName), 'Layer Group 3');
  assert.equal(nextGroupName(layers, jaJP.layers.defaultGroupName), 'レイヤーグループ 2');
});
