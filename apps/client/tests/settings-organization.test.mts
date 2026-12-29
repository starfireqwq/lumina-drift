import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createSettingsSearchIndex,
  resolveInitialSettingsTab,
  searchSettingsSections,
  SETTINGS_TAB_IDS,
  SETTINGS_TAB_LABELS,
} from '../src/components/workspace/settingsSections.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';

const expectedSections = {
  general: ['ui-scale', 'theme', 'motion', 'language'],
  workspace: ['panels', 'canvas-cursor', 'desktop-popup-palette', 'workspace-tool-popover'],
  drawing: ['quickshape', 'wheel-rotation', 'color-wheel', 'colordrop'],
  pressure: ['tablet-input', 'simulated-pressure', 'pressure-test'],
  touch: ['touch-gestures', 'tool-popover', 'touch-tool-strip'],
  shortcuts: ['shortcuts', 'spring-tool-keys', 'tourbox', 'tablet-express-keys', 'gamepad'],
  backup: ['autosave', 'software-updates'],
  performance: ['resource-monitor', 'undo-memory', 'performance-status-bar', 'navigation-preview', 'selection-ants', 'diagnostics'],
  server: ['server-url', 'web-portal', 'turn'],
  onboarding: ['onboarding-guide'],
  'cloud-sync': ['cloud-sync'],
};

test('the settings tabs have unique, localized search destinations', () => {
  assert.deepEqual(SETTINGS_TAB_IDS, Object.keys(expectedSections));
  const modal = readFileSync(new URL('../src/components/SettingsModal.tsx', import.meta.url), 'utf8');
  const anchors = Array.from(modal.matchAll(/data-settings-section="([a-z0-9-]+)"/g), ([, id]) => id);
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const sections = createSettingsSearchIndex(locale);
    const ids = sections.map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual([...anchors].sort(), [...ids].sort());
    for (const tab of SETTINGS_TAB_IDS) {
      assert(locale.settings[SETTINGS_TAB_LABELS[tab]].trim());
      assert.deepEqual(sections.filter((section) => section.tab === tab).map(({ id }) => id), expectedSections[tab]);
    }
    for (const { title, description, keywords } of sections) {
      assert(title.trim() && description.trim() && keywords.length > 0);
    }
  }
});

test('global search ranks the intended setting first for Chinese and English queries', () => {
  const cases = [
    ['ColorDrop', 'drawing', 'colordrop'],
    ['滑鼠', 'pressure', 'simulated-pressure'],
    ['防誤觸', 'touch', 'touch-gestures'],
    ['QuickShape', 'drawing', 'quickshape'],
    ['自動存檔', 'backup', 'autosave'],
    ['更新', 'backup', 'software-updates'],
    ['快捷鍵', 'shortcuts', 'shortcuts'],
    ['VRAM', 'performance', 'resource-monitor'],
    ['TURN', 'server', 'turn'],
    ['WebDAV', 'cloud-sync', 'cloud-sync'],
    ['  ＣＯＬＯＲＤＲＯＰ　gap  ', 'drawing', 'colordrop'],
  ] as const;
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const sections = createSettingsSearchIndex(locale);
    for (const [query, tab, id] of cases) {
      const [match] = searchSettingsSections(sections, query);
      assert.deepEqual([match?.tab, match?.id], [tab, id], query);
    }
    assert.deepEqual(searchSettingsSections(sections, '　'), []);
    assert.deepEqual(searchSettingsSections(sections, 'ColorDrop unrelatedterm'), []);
  }
});

test('initial tab accepts all settings tab IDs and sends unknown and legacy values to general', () => {
  for (const tab of SETTINGS_TAB_IDS) assert.equal(resolveInitialSettingsTab(tab), tab);
  for (const tab of [undefined, null, '', 'guide', 'unknown', 'constructor', '__proto__']) {
    assert.equal(resolveInitialSettingsTab(tab), 'general');
  }
});
