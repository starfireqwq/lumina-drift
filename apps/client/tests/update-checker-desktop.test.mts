import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReleaseBody } from '../../../scripts/release-body.mjs';
import {
  detectPlatformTarget,
  extractReleaseHighlights,
  parseLocalizedReleaseNotes,
  pickRecommendedReleaseAsset,
  shouldRecheckForUpdate,
  UPDATE_CACHE_TTL_MS,
} from '../src/services/updateChecker.ts';

test('desktop package metadata takes precedence over user-agent inference', () => {
  assert.equal(detectPlatformTarget('Windows NT 10.0', 'Win32', true, {
    platform: 'win32', portable: true,
  }), 'windows-portable');
  assert.equal(detectPlatformTarget('Windows NT 10.0', 'Win32', true, {
    platform: 'win32', portable: false,
  }), 'windows-setup');
  assert.equal(detectPlatformTarget('Macintosh ARM64', 'MacIntel', true, {
    platform: 'darwin', arch: 'x64',
  }), 'macos-x64');
  assert.equal(detectPlatformTarget('Macintosh; Intel Mac OS X', 'MacIntel', true, {
    platform: 'darwin', arch: 'arm64',
  }), 'macos-arm64');
  assert.equal(detectPlatformTarget('X11; Linux x86_64', 'Linux x86_64', true, {
    platform: 'linux', linuxPackage: 'appimage',
  }), 'linux-appimage');
  assert.equal(detectPlatformTarget('X11; Linux x86_64', 'Linux x86_64', true, {
    platform: 'linux', linuxPackage: 'deb',
  }), 'linux-deb');
});

test('platform inference keeps the previous user-agent fallback without package metadata', () => {
  assert.equal(detectPlatformTarget('Windows NT 10.0; Electron/34', 'Win32', true), 'windows-setup');
  assert.equal(detectPlatformTarget('Macintosh; Intel Mac OS X', 'MacIntel', true, {
    platform: 'darwin',
  }), 'macos-x64');
  assert.equal(detectPlatformTarget('X11; Linux x86_64', 'Linux x86_64', true, {}), 'web-zip');
  assert.equal(detectPlatformTarget('Linux; Android 14', 'Linux armv8l', false), 'android-apk');
});

test('Linux downloads select the matching release asset or fall back to release notes', () => {
  const appImage = { name: 'Lumina-Drift-1.6.2.AppImage', downloadUrl: 'https://example.com/lumina.AppImage', size: 100 };
  const deb = { name: 'lumina-drift_1.6.2_amd64.deb', downloadUrl: 'https://example.com/lumina.deb', size: 100 };
  const assets = [deb, appImage];

  assert.equal(pickRecommendedReleaseAsset(assets, 'linux-appimage'), appImage);
  assert.equal(pickRecommendedReleaseAsset(assets, 'linux-deb'), deb);
  assert.equal(pickRecommendedReleaseAsset([deb], 'linux-appimage'), null);
  assert.equal(pickRecommendedReleaseAsset([appImage], 'linux-deb'), null);
});

test('automatic rechecks wait until the last check is older than the cache TTL', () => {
  const lastCheckedAt = 1_000;
  const sixHours = 6 * 60 * 60 * 1_000;
  assert.equal(shouldRecheckForUpdate(null, lastCheckedAt), true);
  assert.equal(shouldRecheckForUpdate(lastCheckedAt, lastCheckedAt + sixHours), false);
  assert.equal(shouldRecheckForUpdate(lastCheckedAt, lastCheckedAt + UPDATE_CACHE_TTL_MS), false);
  assert.equal(shouldRecheckForUpdate(lastCheckedAt, lastCheckedAt + UPDATE_CACHE_TTL_MS + 1), true);
  assert.equal(shouldRecheckForUpdate(lastCheckedAt, lastCheckedAt + 2, 1), true);
});

test('the release body gives the update notice its text in every interface language', () => {
  const body = buildReleaseBody('1.8.7');
  const notes = parseLocalizedReleaseNotes(body);
  assert.deepEqual(Object.keys(notes ?? {}), ['zh-TW', 'zh-CN', 'en-US', 'ja-JP']);
  assert.match(notes!['en-US'].highlights[0], /^Foil layers: /);
  assert.match(notes!['ja-JP'].url, /\/blob\/main\/docs\/RELEASE-NOTES-v1\.8\.7\.full\.ja\.md$/);
  // The language row, pictures and the comment never show up as highlights
  assert.deepEqual(extractReleaseHighlights(body, 3), notes!['zh-TW'].highlights);
  assert.doesNotMatch(body, /\]\((?!https:)/);
});

test('missing, broken or foreign update notes fall back to the plain highlights', () => {
  assert.equal(parseLocalizedReleaseNotes('- Plain notes only'), undefined);
  assert.equal(parseLocalizedReleaseNotes('<!-- lumina-update-notes {broken} -->'), undefined);
  assert.deepEqual(
    parseLocalizedReleaseNotes('<!-- lumina-update-notes {"en-US":{"url":"https://example.com/","highlights":["x"]}} -->'),
    {},
  );
});
