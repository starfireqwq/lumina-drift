// Run against a built desktop app: node apps/client/scripts/v16-b4-studio-plus-electron-smoke.check.cjs
// v1.6.0 batch 4: APNG / sprite sheet export bytes, opacity fade keyframes, keys-only onion skin,
// time-lapse finishing controls and rolling autosave (5 kept) with the restore window — in an isolated
// Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
// Optional: B4_SHOTS=<folder> saves screenshots.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const clientRoot = path.resolve(__dirname, '..');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { _electron: electron } = requireServer('playwright-core');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');
const SHOTS_DIR = process.env.B4_SHOTS || '';

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});
    app.setPath('downloads', ${JSON.stringify(userDataDir)});

    // Keep the app's hard-coded health probe and renderer away from the host Port 3000 server.
    const get = http.get;
    http.get = function (url, ...args) {
      if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => request;
      process.nextTick(() => request.emit('error', new Error('Offline smoke session')));
      return request;
    };
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: new URL(details.url).port === '3000' });
      });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startBatchRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Batch Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the batch smoke renderer:', error);
        app.exit(1);
      }
    };

    // Capture the system clipboard instead of overwriting the desktop's real one
    globalThis.__clipWrites = [];
    const electronModule = require('electron');
    Object.defineProperty(electronModule.clipboard, 'write', { configurable: true, writable: true, value: async (items) => { globalThis.__clipWrites.push(items); } });
    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `);
  return launcher;
}

async function closeElectron(app, page) {
  const child = app.process();
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 5000 }).catch(() => {});
  let timer;
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => { timer = setTimeout(resolve, 6000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
  if (process.platform === 'win32') {
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

// ---------------------------------------------------------------- helpers

const results = [];
const note = (label, detail) => {
  results.push(label);
  console.log(`  ✓ ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

async function shot(page, name, selector) {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.waitForTimeout(500);
  const target = selector ? page.locator(selector).first() : page;
  await target.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

async function waitFor(page, check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last && last.ok) return last;
    await page.waitForTimeout(80);
  }
  throw new Error(`Timed out: ${label} (last=${JSON.stringify(last).slice(0, 400)})`);
}

const layerRows = (page) => page.locator('[role="listbox"] [data-layer-id]');

async function activeLayerId(page) {
  return page.evaluate(() => document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id') ?? null);
}

async function blurFields(page) {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
}

async function waitForModalsClosed(page) {
  await page.locator('[aria-modal="true"]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(250);
}

/** React-controlled range input: set its value the way a drag would */
async function setRange(locator, value) {
  await locator.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function noHorizontalClip(page, selector, label) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const clipped = [...el.querySelectorAll('button, input, select, span, canvas')].filter((c) => {
      const cr = c.getBoundingClientRect();
      return cr.width > 0 && (cr.left < r.left - 0.5 || cr.right > r.right + 0.5);
    }).length;
    const offscreen = r.left < -0.5 || r.right > innerWidth + 0.5;
    return { scroll: el.scrollWidth, client: el.clientWidth, clipped, offscreen, width: Math.round(r.width) };
  }, selector);
  assert.ok(box, `${label} is on screen`);
  assert.ok(box.scroll <= box.client + 1 && box.clipped === 0 && !box.offscreen, `${label} keeps every control inside (${JSON.stringify(box)})`);
  return box;
}

// ---------------------------------------------------------------- batch 4 sections

const CANVAS_W = 320;
const CANVAS_H = 240;

/** Every a.click() download becomes { name, bytes } instead of a file */
async function captureDownloads(page) {
  await page.evaluate(() => {
    window.__downloads = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        const name = this.download;
        void fetch(this.href).then((r) => r.arrayBuffer()).then((buf) => window.__downloads.push({ name, bytes: Array.from(new Uint8Array(buf)) }));
        return;
      }
      return click.call(this);
    };
  });
}

async function nextDownload(page, pattern) {
  const got = await waitFor(page, async () => {
    const list = await page.evaluate(() => window.__downloads.map((d) => ({ name: d.name, size: d.bytes.length })));
    const hit = list.find((d) => pattern.test(d.name));
    return { ok: Boolean(hit), hit, list };
  }, 30_000, `download ${pattern}`);
  const bytes = await page.evaluate((name) => window.__downloads.find((d) => d.name === name).bytes, got.hit.name);
  return { name: got.hit.name, bytes: Uint8Array.from(bytes) };
}

function pngChunkTypes(bytes) {
  const types = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 8; o + 8 <= bytes.length;) {
    const len = view.getUint32(o);
    types.push(String.fromCharCode(...bytes.subarray(o + 4, o + 8)));
    o += 12 + len;
  }
  return types;
}

async function activeAnimLayerKeyframes(page) {
  return page.evaluate(() => {
    const id = document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id');
    const item = window.__debugPixi.layerManager.getLayers().find(({ model }) => model.id === id);
    return item?.model?.meta?.keyframes ?? null;
  });
}

async function verifyAnimation(page) {
  await blurFields(page);
  await page.keyboard.press('Control+Shift+KeyA');
  await page.locator('[data-anim-timeline]').waitFor({ state: 'visible', timeout: 10_000 });
  const createBtn = page.locator('[data-anim-timeline] button.atelier-btn--primary').first();
  if (await createBtn.waitFor({ timeout: 1500 }).then(() => true, () => false)) await createBtn.click();
  const addCel = page.locator('[data-anim-timeline] button[title="New Cel"]').first();
  await addCel.waitFor({ state: 'visible' });
  for (let i = 0; i < 2; i++) {
    await addCel.click();
    await page.waitForTimeout(250);
  }
  // Paint the active cel so the export has pixels
  const celId = await activeLayerId(page);
  assert.ok(celId, 'a cel is active');
  await page.evaluate(({ id, w, h }) => {
    const lm = window.__debugPixi.layerManager;
    const data = new Uint8Array(80 * 60 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([220, 40, 60, 255], i);
    lm.writeRegion(id, Math.round(w / 4), Math.round(h / 4), 80, 60, data);
    lm.syncPingPong(id);
    lm.onStageChange?.();
  }, { id: celId, w: CANVAS_W, h: CANVAS_H });
  note('animation folder with cels created');

  // A3: keys-only onion skin switch saves with the onion settings
  await page.getByTestId('timeline-onion-btn').click();
  const keysOnly = page.getByTestId('anim-onion-keys-only');
  await keysOnly.waitFor({ state: 'visible' });
  await keysOnly.click();
  await waitFor(page, async () => {
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_onion_skin') || '{}'));
    return { ok: saved.keysOnly === true, saved };
  }, 5000, 'keysOnly saved');
  await shot(page, 'b4-onion-keys-only', '[data-anim-timeline]');
  await keysOnly.click();
  await page.getByTestId('timeline-onion-btn').click();
  note('A3 onion skin "keys only" switch toggles and persists');

  // A2: fade-in keyframes on the active layer
  await page.locator('[data-anim-timeline] button[title="Keys & Easing"], [data-anim-timeline] button[title="Keyframes & Easing"]').first().click();
  await page.getByTestId('keyframe-fade-in').waitFor({ state: 'visible' });
  await page.getByTestId('keyframe-fade-in').click();
  const kfs = await waitFor(page, async () => {
    const list = await activeAnimLayerKeyframes(page);
    return { ok: Array.isArray(list) && list.length >= 2, list };
  }, 8000, 'fade keyframes');
  const ops = kfs.list.map((k) => k.opacity);
  assert.equal(ops[0], 0, 'fade starts transparent');
  assert.equal(ops[ops.length - 1], 1, 'fade ends opaque');
  note('A2 fade-in adds opacity 0 → 1 keyframes', { frames: kfs.list.map((k) => k.frame) });
  await blurFields(page);
  await page.keyboard.press('Control+KeyZ');
  await waitFor(page, async () => {
    const list = await activeAnimLayerKeyframes(page);
    return { ok: !list || list.length === 0, list };
  }, 8000, 'undo fade');
  note('A2 undo removes the fade keyframes');
  await page.locator('[data-anim-timeline] button[title="Keyframes & Easing"]').first().click();

  // A1: APNG and sprite sheet bytes
  await captureDownloads(page);
  await page.getByTestId('timeline-export-btn').click();
  await page.getByTestId('anim-export-modal').waitFor({ state: 'visible' });
  await page.getByTestId('anim-export-mode-apng').click();
  await noHorizontalClip(page, '[data-testid="anim-export-modal"]', 'export modal (APNG)');
  await page.getByTestId('anim-export-submit').click();
  const apng = await nextDownload(page, /^animation_.*\.png$/);
  assert.deepEqual([...apng.bytes.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  const types = pngChunkTypes(apng.bytes);
  assert.equal(types[0], 'IHDR');
  assert.equal(types[1], 'acTL');
  assert.ok(types.includes('fcTL') && types.includes('IDAT') && types[types.length - 1] === 'IEND', `chunks ${types.join(',')}`);
  note('A1 APNG export: valid animated PNG with acTL/fcTL', { bytes: apng.bytes.length, frames: types.filter((t) => t === 'fcTL').length });

  await page.getByTestId('anim-export-modal').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  await page.getByTestId('timeline-export-btn').click();
  await page.getByTestId('anim-export-mode-spritesheet').click();
  await page.getByTestId('anim-export-sprite-options').waitFor({ state: 'visible' });
  await page.getByTestId('anim-export-sprite-padding').fill('4');
  await noHorizontalClip(page, '[data-testid="anim-export-modal"]', 'export modal (sprite sheet)');
  await shot(page, 'b4-sprite-options', '[data-testid="anim-export-modal"]');
  await page.getByTestId('anim-export-submit').click();
  const zip = await nextDownload(page, /^spritesheet_.*\.zip$/);
  assert.equal(String.fromCharCode(zip.bytes[0], zip.bytes[1]), 'PK');
  const text = Buffer.from(zip.bytes).toString('latin1');
  assert.ok(/spritesheet_[^"]*\.json/.test(text) && /spritesheet_[^"]*\.png/.test(text), 'zip holds the PNG and the JSON atlas');
  note('A1 sprite sheet export: zip with PNG + JSON atlas', { bytes: zip.bytes.length });
  await page.getByTestId('anim-export-modal').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
}

async function verifyAutosave(page, userDataDir) {
  const dir = path.join(userDataDir, 'autosave-test');
  await page.evaluate((dir) => {
    localStorage.setItem('atelier_autosave_settings_v1', JSON.stringify({ enabled: false, intervalMinutes: 5, directory: dir }));
  }, dir);
  const saved = await page.evaluate(async (dir) => {
    const out = [];
    for (let i = 0; i < 7; i++) {
      const res = await window.atelierDesktop.autosave.writeBackup({ directory: dir, fileName: 'Smoke art_abc123.autosave.lumina', data: new Uint8Array([0x50, 0x4b, 3, 4, i]) });
      out.push(res.filePath ?? JSON.stringify(res));
    }
    await window.atelierDesktop.autosave.writeBackup({ directory: dir, fileName: 'Other_zzz999.autosave.lumina', data: new Uint8Array([0x50, 0x4b, 3, 4, 9]) });
    return out;
  }, dir);
  assert.equal(new Set(saved).size, 7, `every backup got its own file ${saved.join(' | ')}`);
  const files = fs.readdirSync(dir).filter((n) => n.startsWith('Smoke art_abc123.autosave-'));
  assert.equal(files.length, 5, `kept 5 (${files.join(', ')})`);
  assert.ok(fs.existsSync(path.join(dir, path.basename(saved[6]))), 'the newest is kept');
  assert.ok(!fs.existsSync(path.join(dir, path.basename(saved[0]))), 'the oldest is pruned');
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('Other_')).length, 1, 'other pictures untouched');
  const listed = await page.evaluate((dir) => window.atelierDesktop.autosave.listVersions({ directory: dir }), dir);
  assert.equal(listed.ok, true);
  assert.equal(listed.versions.length, 6);
  const read = await page.evaluate(({ dir, name }) => window.atelierDesktop.autosave.readVersion({ directory: dir, fileName: name }).then((r) => ({ ok: r.ok, data: Array.from(r.data) })), { dir, name: path.basename(saved[6]) });
  assert.deepEqual(read.data, [0x50, 0x4b, 3, 4, 6]);
  const bad = await page.evaluate((dir) => window.atelierDesktop.autosave.readVersion({ directory: dir, fileName: '../secret.lumina' }), dir);
  assert.equal(bad.ok, false, 'path escape refused');
  note('P1 rolling autosave: 7 writes → newest 5 kept per picture, list + read IPC, path escape refused');

  await page.evaluate(() => window.dispatchEvent(new Event('atelier:open-autosave-restore')));
  await page.getByTestId('autosave-restore-modal').waitFor({ state: 'visible' });
  await waitFor(page, async () => ({ ok: (await page.getByTestId('autosave-restore-btn').count()) === 6 }), 8000, 'restore rows');
  assert.equal(await page.getByTestId('autosave-restore-group').count(), 2);
  await noHorizontalClip(page, '[data-testid="autosave-restore-modal"]', 'restore window');
  await shot(page, 'b4-autosave-restore', '.atelier-modal');
  await page.keyboard.press('Escape');
  await page.getByTestId('autosave-restore-modal').waitFor({ state: 'detached' });
  note('P1 restore window lists 2 pictures / 6 versions without clipping');
}

async function verifyTimeLapse(page) {
  await blurFields(page);
  await page.getByTestId('navbar-file-menu').click();
  await page.getByRole('menuitem', { name: 'Time-Lapse' }).click();
  const finish = page.getByTestId('timelapse-finish');
  await finish.waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByTestId('timelapse-end-hold').selectOption('3');
  await page.getByTestId('timelapse-target').selectOption('30');
  await page.getByTestId('timelapse-crop').selectOption('9:16');
  await page.getByTestId('timelapse-watermark').fill('@smoke');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_timelapse_finish') || '{}'));
  assert.deepEqual(saved, { endHoldSec: 3, targetSec: 30, crop: '9:16', watermark: '@smoke' });
  await noHorizontalClip(page, '[data-testid="timelapse-finish"]', 'time-lapse finishing row');
  await shot(page, 'b4-timelapse-finish', '[data-testid="timelapse-finish"]');
  note('E1 time-lapse end hold / target / crop / signature saved', saved);
  await page.keyboard.press('Escape');
  await finish.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-b4-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;
  try {
    const launcher = writeLauncher(userDataDir);
    const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    args.push(launcher, `--user-data-dir=${userDataDir}`);
    electronApp = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });
    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await electronApp.evaluate(() => globalThis.startBatchRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill(String(CANVAS_W));
    await page.getByRole('spinbutton', { name: /^Height/ }).fill(String(CANVAS_H));
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
    await layerRows(page).first().waitFor({ state: 'visible' });

    await verifyAutosave(page, userDataDir);
    await verifyAnimation(page);
    await verifyTimeLapse(page);
  } catch (err) {
    console.error('[Batch4 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
    throw err;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  assert.equal(consoleErrors.length, 0, `Renderer console errors:\n${consoleErrors.join('\n')}`);
  assert.equal(pageErrors.length, 0, `Uncaught renderer errors:\n${pageErrors.join('\n')}`);
  console.log(`v1.6 batch 4 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
