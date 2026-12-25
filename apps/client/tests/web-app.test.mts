import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { isBackupDue, type BackupState } from '../src/services/backupReminder.ts';
import { safeCanvasPixels, saferCanvasSize, TOUCH_SAFE_PIXELS } from '../src/utils/canvasDeviceLimit.ts';
import { isAppleTouchDevice, isFixedWebApp, pickable } from '../src/utils/webApp.ts';
import { buildWorker, isNeededOffline } from '../web/plugin.ts';

const HOME = 'https://painter.github.io/lumina-drift/';
const HOUR = 3_600_000;

test('only the fixed address is the web app, never a shared one', () => {
  assert.equal(isFixedWebApp(HOME, HOME), true);
  assert.equal(isFixedWebApp(`${HOME}?server=https://a.example&room=1`, HOME), true);
  for (const other of ['https://abc.trycloudflare.com/', 'http://192.168.1.5:3000/', 'https://painter.github.io/other/', 'https://painter.github.io.evil.example/lumina-drift/', 'http://painter.github.io/lumina-drift/', 'file:///C:/app/index.html']) {
    assert.equal(isFixedWebApp(other, HOME), false, other);
  }
  // Desktop, Android and self-hosted builds carry no fixed address at all
  assert.equal(isFixedWebApp(HOME, ''), false);
});

test('iPads that call themselves a Mac are recognised, real Macs are not', () => {
  assert.equal(isAppleTouchDevice({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 } as Navigator), true);
  assert.equal(isAppleTouchDevice({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 } as Navigator), false);
  assert.equal(isAppleTouchDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', platform: 'iPhone', maxTouchPoints: 5 } as Navigator), true);
  assert.equal(pickable('.lumina', true), undefined);
  assert.equal(pickable('.lumina', false), '.lumina');
});

test('the backup reminder waits for enough work or enough time', () => {
  const now = 1_000 * HOUR;
  const state = (edits: number, hours: number, more: Partial<BackupState> = {}): BackupState => ({ at: null, since: now - hours * HOUR, edits, ...more });
  assert.equal(isBackupDue(undefined, 'normal', now), false);
  assert.equal(isBackupDue({ at: now, since: null, edits: 0 }, 'often', now), false);
  assert.equal(isBackupDue(state(3, 900), 'often', now), false, 'a few strokes are not worth asking');
  assert.equal(isBackupDue(state(200, 0.1), 'normal', now), false, 'not in the first minutes');
  assert.equal(isBackupDue(state(200, 2), 'normal', now), true);
  assert.equal(isBackupDue(state(20, 25), 'normal', now), true);
  assert.equal(isBackupDue(state(200, 2), 'rare', now), false);
  assert.equal(isBackupDue(state(9999, 999), 'off', now), false);
  assert.equal(isBackupDue(state(200, 2, { laterAt: now - 60_000 }), 'normal', now), false, '"later" is respected');
  assert.equal(isBackupDue(state(200, 5, { laterAt: now - 2 * HOUR }), 'normal', now), true);
});

test('only a browser on a phone or tablet has a size limit, and the offered size fits it', () => {
  assert.equal(safeCanvasPixels(false, true), null);
  assert.equal(safeCanvasPixels(true, false), null, 'the Android app and shared addresses stay as they were');
  assert.equal(safeCanvasPixels(true, true), TOUCH_SAFE_PIXELS);
  assert.equal(saferCanvasSize(8600, 6000, null), null);
  assert.equal(saferCanvasSize(4096, 4096, TOUCH_SAFE_PIXELS), null);
  for (const [w, h] of [[8600, 6000], [4097, 4096], [16384, 16384], [16384, 1100]] as const) {
    const s = saferCanvasSize(w, h, TOUCH_SAFE_PIXELS)!;
    assert.ok(s.width * s.height <= TOUCH_SAFE_PIXELS, `${w}×${h}`);
    assert.ok(Math.abs(s.width / s.height / (w / h) - 1) < 0.02, `${w}×${h} keeps its shape`);
  }
});

const SOURCE = fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
function build(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-webapp-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  const worker = buildWorker(SOURCE, dir, '1.2.3');
  fs.rmSync(dir, { recursive: true, force: true });
  return worker;
}

test('the worker lists every file, and its name changes with any of them', () => {
  assert.equal(isNeededOffline('index.html'), true);
  assert.equal(isNeededOffline('assets/index-abc.js'), true);
  for (const later of ['figures/car.glb', 'cc0-scenes/room.glb', 'assets/ja-JP-x.js', 'icon-512.png']) assert.equal(isNeededOffline(later), false, later);
  const files = { 'index.html': '<html>', 'assets/a.js': 'let a = "$&";', 'assets/a.js.map': '{}', 'figures/car.glb': 'x' };
  const one = build(files);
  new vm.Script(one);
  assert.ok(!/__(?:APP_VERSION|BUILD|FILES)__/.test(one));
  assert.ok(one.includes('"assets/a.js"') && one.includes('"figures/car.glb"') && !one.includes('a.js.map'));
  assert.equal(build(files), one, 'same files, same worker: nobody is asked to update');
  assert.notEqual(build({ ...files, 'assets/a.js': 'let a = 2;' }), one);
});
