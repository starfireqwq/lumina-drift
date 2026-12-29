import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectLanguage, LANGUAGE_STORAGE_KEY, loadLanguagePreference, resolveSystemLanguage,
} from '../src/locales/index.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import {
  DEFAULT_CUSTOM_THEME, detectSystemThemeBase, loadThemeSettings, resolveTheme, THEME_PRESETS,
} from '../src/theme/themes.ts';
import { buildSettingsBundlePayload, parseSettingsBundleBytes } from '../src/services/cloudSync/settingsBundle.ts';
import { createSettingsSearchIndex, searchSettingsSections } from '../src/components/workspace/settingsSections.ts';

test('system language respects script, region and preferred language order', () => {
  for (const tag of ['zh-Hans', 'zh-Hans-CN', 'zh-Hans-SG', 'zh-Hans-HK', 'zh-SG', 'zh-CN', 'ZH_hAnS']) {
    assert.equal(resolveSystemLanguage([tag]), 'zh-CN', tag);
  }
  for (const tag of ['zh', 'zh-Hant', 'zh-Hant-HK', 'zh-Hant-MO', 'zh-Hant-TW', 'zh-Hant-CN', 'zh-HK', 'zh-MO', 'zh-TW']) {
    assert.equal(resolveSystemLanguage([tag]), 'zh-TW', tag);
  }
  assert.equal(resolveSystemLanguage('ja_JP'), 'ja-JP');
  assert.equal(resolveSystemLanguage(['fr-FR', 'ja-JP']), 'ja-JP');
  assert.equal(resolveSystemLanguage(['ko-KR', 'zh-Hans-CN']), 'zh-CN');
  assert.equal(resolveSystemLanguage(['de-DE']), 'en-US');
  assert.equal(resolveSystemLanguage(['en-GB']), 'en-US');
  assert.equal(resolveSystemLanguage(['en-AU', 'ja']), 'en-US');
  assert.equal(resolveSystemLanguage(null), 'en-US');
  assert.equal(resolveSystemLanguage([]), 'en-US');
});

test('stored preferences distinguish automatic detection from manual choices', (t) => {
  const values = new Map<string, string>();
  const nav = { languages: ['fr', 'zh-Hans'], language: 'ja' };
  for (const [key, value] of Object.entries({
    navigator: nav, localStorage: { getItem: (name: string) => values.get(name) ?? null },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  assert.equal(loadThemeSettings().id, 'dark');
  values.set('atelier_theme', 'system');
  assert.equal(loadThemeSettings().id, 'system');
  assert.equal(loadLanguagePreference(), 'auto');
  assert.equal(detectLanguage(), 'zh-CN');
  values.set(LANGUAGE_STORAGE_KEY, 'auto');
  nav.languages = ['fr'];
  assert.equal(loadLanguagePreference(), 'auto');
  assert.equal(detectLanguage(), 'ja-JP');
  for (const lang of ['zh-TW', 'zh-CN', 'ja-JP', 'en-US']) {
    values.set(LANGUAGE_STORAGE_KEY, lang);
    assert.equal(loadLanguagePreference(), lang);
    assert.equal(detectLanguage(), lang);
  }
  values.set(LANGUAGE_STORAGE_KEY, 'invalid');
  assert.equal(loadLanguagePreference(), 'auto');
  assert.equal(detectLanguage(), 'ja-JP');
});

test('system palette matches the corresponding preset and leaves manual themes unchanged', () => {
  assert.equal(detectSystemThemeBase(q => ({ matches: q === '(prefers-color-scheme: light)' })), 'light');
  assert.equal(detectSystemThemeBase(() => ({ matches: false })), 'dark');
  assert.equal(detectSystemThemeBase(() => null), 'dark');
  assert.equal(detectSystemThemeBase(() => { throw new Error('unavailable'); }), 'dark');
  const custom = { ...DEFAULT_CUSTOM_THEME, accent: '#123456' };
  for (const base of ['dark', 'light'] as const) {
    assert.deepEqual(resolveTheme('system', custom, base), resolveTheme(base, custom));
    for (const id of [...THEME_PRESETS.map(p => p.id), 'custom'] as const) {
      assert.deepEqual(resolveTheme(id, custom, base), resolveTheme(id, custom));
    }
  }
});

test('settings bundles preserve preferences without resolving them on the sending device', () => {
  for (const atelier_language of ['auto', 'zh-TW', 'zh-CN', 'ja-JP', 'en-US']) {
    const storage = { atelier_language, atelier_theme: 'system' };
    const payload = buildSettingsBundlePayload({ deviceId: 'test', brushes: [], storage });
    assert.deepEqual(payload.prefs, storage);
    assert.deepEqual(parseSettingsBundleBytes(new TextEncoder().encode(JSON.stringify(payload))).prefs, storage);
  }
});

test('all four dictionaries expose automatic settings and searchable tutorials', () => {
  for (const t of [zhTW, zhCN, enUS, jaJP]) {
    assert.ok(t.themes.system);
    assert.ok(t.settings.languageAuto);
    assert.match(t.settings.languageAutoCurrent, /\{lang\}/);
    const index = createSettingsSearchIndex(t);
    for (const query of ['骨骼', '攝影機', '透視尺規', '3D透視', '摄影机', '透视尺规', '3D透视',
      'skeleton', '2D camera', 'perspective ruler', '3D perspective', 'ボーン', 'カメラ', 'パース定規', '3D パース']) {
      assert.equal(searchSettingsSections(index, query)[0]?.id, 'onboarding-guide', query);
    }
    for (const query of ['跟隨系統', '跟随系统', 'Follow System', 'システムに従う', '自動偵測', '自动检测', 'auto detect']) {
      const results = searchSettingsSections(index, query).map(section => section.id);
      assert.ok(results.includes('theme') && results.includes('language'), query);
    }
  }
});
