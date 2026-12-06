// Run against a built desktop app: node apps/client/scripts/v16-b1-layers-transform-selection-electron-smoke.check.cjs
// v1.6.0 batch 1: multi-select layer highlight (dark / light), free-transform smart guides and the
// numeric bar, selection stroke / smooth / slots, and the transparent PNG system clipboard (Ctrl+C,
// Ctrl+Shift+C) — in an isolated Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir,
// PORT=0, Port 3000 blocked). The system clipboard is captured in the main process, never written.
// Optional: B1_SECTIONS=batch,selection,clipboard; B1_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.B1_SHOTS || '';
const SECTIONS = new Set((process.env.B1_SECTIONS || 'batch,selection,clipboard').split(',').map((s) => s.trim()));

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

async function setView(page, centerX, centerY, zoom) {
  await page.evaluate(({ centerX, centerY, zoom }) => {
    const { app, viewport } = window.__debugPixi;
    viewport.setState({ zoom, rotation: 0 });
    const rect = app.canvas.getBoundingClientRect();
    const host = (document.querySelector('.atelier-canvas-viewport') || app.canvas).getBoundingClientRect();
    const p = viewport.canvasToScreen(centerX, centerY);
    viewport.panBy(host.left + host.width / 2 - (rect.left + p.x), host.top + host.height / 2 - (rect.top + p.y));
    const s = viewport.getState();
    if (typeof s.panX === 'number') viewport.setState({ panX: Math.round(s.panX), panY: Math.round(s.panY) });
  }, { centerX, centerY, zoom });
  await page.waitForTimeout(80);
}

async function toClient(page, x, y) {
  return page.evaluate(({ x, y }) => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    const p = viewport.canvasToScreen(x, y);
    return { x: rect.left + p.x, y: rect.top + p.y };
  }, { x, y });
}

/** Screen pixels (canvas points → device framebuffer), read right after a full render */
function readScreen(page, points) {
  return page.evaluate((points) => {
    const { app, viewport, layerManager } = window.__debugPixi;
    const renderer = app.renderer;
    const gl = renderer.gl;
    layerManager.prepareView(viewport.getState().zoom * renderer.resolution);
    app.render();
    const res = renderer.resolution;
    return points.map(([cx, cy]) => {
      const s = viewport.canvasToScreen(cx, cy);
      const px = new Uint8Array(4);
      gl.readPixels(Math.round(s.x * res), gl.drawingBufferHeight - 1 - Math.round(s.y * res), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Array.from(px);
    });
  }, points);
}

async function paintRect(page, layerId, rect, rgba) {
  await page.evaluate(({ layerId, rect, rgba }) => {
    const lm = window.__debugPixi.layerManager;
    const data = new Uint8Array(rect.w * rect.h * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    lm.writeRegion(layerId, rect.x, rect.y, rect.w, rect.h, data);
    lm.syncPingPong(layerId);
    lm.onStageChange?.();
  }, { layerId, rect, rgba });
}


// ---------------------------------------------------------------- animation setup

const CEL_COLORS = [[230, 30, 30, 255], [20, 160, 40, 255], [30, 60, 230, 255], [240, 160, 0, 255], [150, 30, 220, 255], [0, 190, 200, 255]];
const celRect = (i) => ({ x: 40 + i * 190, y: 360, w: 120, h: 120 });

/** The animation folder and its cels (from the layer models the app synced) */

// ---------------------------------------------------------------- batch 1 sections

const CANVAS_W = 1200;
const CANVAS_H = 900;

async function readLayer(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    return Array.from(px);
  }, { layerId, rect });
}

async function dragCanvas(page, from, to, steps = 12) {
  const a = await toClient(page, from.x, from.y);
  const b = await toClient(page, to.x, to.y);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  return b;
}

async function verifyBatchHighlight(page) {
  const addRaster = page.getByRole('button', { name: 'New Raster Layer', exact: true });
  await addRaster.click();
  await addRaster.click();
  await waitFor(page, async () => ({ ok: (await layerRows(page).count()) >= 3 }), 8000, 'three layers');
  const ids = await layerRows(page).evaluateAll((rows) => rows.map((r) => r.getAttribute('data-layer-id')));
  const active = await activeLayerId(page);
  const others = ids.filter((id) => id !== active).slice(0, 2);
  for (const id of others) await page.locator(`[role="listbox"] [data-layer-id="${id}"]`).click({ modifiers: ['Control'] });
  await waitFor(page, async () => ({ ok: (await page.locator('[data-layer-batch-mark]').count()) >= 2 }), 4000, 'batch marks');
  const look = await page.evaluate(({ others }) => {
    const row = (id) => document.querySelector(`[role="listbox"] [data-layer-id="${id}"]`);
    const batch = row(others[0]);
    const activeRow = document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]:not(.atelier-layer-batch)');
    const s = getComputedStyle(batch);
    const mark = batch.querySelector('[data-layer-batch-mark]');
    const check = batch.querySelector('.atelier-layer-batch-check');
    const m = mark.getBoundingClientRect();
    return {
      cls: batch.className.includes('atelier-layer-batch'),
      bg: s.backgroundColor,
      shadow: s.boxShadow,
      activeBg: activeRow ? getComputedStyle(activeRow).backgroundColor : null,
      markW: Math.round(m.width), markBg: getComputedStyle(mark).backgroundColor,
      check: Boolean(check && check.getBoundingClientRect().width > 8),
    };
  }, { others });
  assert.ok(look.cls && look.check, 'batch rows carry the class and a visible check badge');
  assert.equal(look.markW, 4);
  assert.equal(look.markBg, 'rgb(34, 211, 238)');
  assert.notEqual(look.bg, look.activeBg, 'batch wash differs from the active row');
  assert.match(look.shadow, /rgba\(34, 211, 238/);
  const light = await page.evaluate(({ id }) => {
    document.documentElement.classList.add('light');
    const r = document.querySelector(`[role="listbox"] [data-layer-id="${id}"]`);
    const out = { bg: getComputedStyle(r).backgroundColor, mark: getComputedStyle(r.querySelector('[data-layer-batch-mark]')).backgroundColor };
    document.documentElement.classList.remove('light');
    return out;
  }, { id: others[0] });
  assert.equal(light.mark, 'rgb(8, 145, 178)');
  assert.notEqual(light.bg, look.bg);
  await shot(page, 'b1-batch-highlight', '[role="listbox"]');
  note('multi-select rows: cyan wash, 4px stripe and check badge, separate light-theme colours', { dark: look.bg, light: light.bg });
  // Back to one active layer
  await page.locator(`[role="listbox"] [data-layer-id="${active}"]`).click();
  await page.waitForTimeout(150);
}

async function verifyTransformGuides(page) {
  const layerId = await activeLayerId(page);
  await paintRect(page, layerId, { x: 100, y: 100, w: 200, h: 150 }, [200, 40, 40, 255]);
  await setView(page, CANVAS_W / 2, CANVAS_H / 2, 0.6);
  await blurFields(page);
  await page.keyboard.press('Control+KeyT');
  await page.locator('[data-transform-numeric]').waitFor({ state: 'visible', timeout: 8000 });
  const num = (k) => page.getByTestId(`transform-num-${k}`).inputValue().then(Number);
  assert.deepEqual([await num('x'), await num('y'), await num('w'), await num('h')], [100, 100, 200, 150]);
  // Drag the box centre (200, 175) to 3px off the canvas centre: it snaps and the magenta line shows
  // (grab off-centre: the centre holds the pivot handle)
  await dragCanvas(page, { x: 150, y: 140 }, { x: 150 + CANVAS_W / 2 + 3 - 200, y: 140 + CANVAS_H / 2 - 2 - 175 });
  const guides = await page.locator('[data-transform-guides] line').count();
  const stroke = await page.locator('[data-transform-guides] line').first().getAttribute('stroke');
  await page.mouse.up();
  assert.ok(guides >= 2, `guides drawn while snapped (${guides})`);
  assert.equal(stroke, '#ff2bd6');
  assert.equal(await page.locator('[data-transform-guides]').count(), 0, 'guides clear on release');
  assert.deepEqual([await num('x'), await num('y')], [CANVAS_W / 2 - 100, CANVAS_H / 2 - 75]);
  note('free transform snaps to the canvas centre with magenta guides', { guides });
  // Numeric bar: W with the ratio lock keeps 4:3, angle, flips keep the frame
  await page.locator('[data-transform-numeric] button[aria-pressed]').first().click();
  const w = page.getByTestId('transform-num-w');
  await w.click();
  await w.fill('100');
  await w.press('Enter');
  await waitFor(page, async () => ({ ok: (await num('h')) === 75, h: await num('h') }), 3000, 'locked H follows W');
  const angle = page.getByTestId('transform-num-angle');
  await angle.click();
  await angle.fill('30');
  await angle.press('Enter');
  await waitFor(page, async () => ({ ok: (await num('angle')) === 30 }), 3000, 'angle typed');
  const before = [await num('x'), await num('y'), await num('w'), await num('h')];
  await page.getByTestId('transform-flip-h').click();
  await page.getByTestId('transform-flip-v').click();
  assert.deepEqual([await num('x'), await num('y'), await num('w'), await num('h')], before, 'flips keep the frame');
  await noHorizontalClip(page, '[data-transform-numeric]', 'numeric bar');
  await shot(page, 'b1-transform-numeric');
  note('numeric bar: W→H ratio lock, angle, horizontal / vertical flip', { box: before });
  await page.keyboard.press('Escape');
  await page.locator('[data-transform-numeric]').waitFor({ state: 'detached', timeout: 5000 });
  return layerId;
}

async function verifySelectionAdvanced(page, layerId) {
  await blurFields(page);
  await page.keyboard.press('Shift+KeyM');
  await page.waitForTimeout(150);
  await dragCanvas(page, { x: 80, y: 80 }, { x: 320, y: 270 });
  await page.mouse.up();
  await waitFor(page, async () => ({ ok: await page.evaluate(() => window.__debugPixi.selectionEngine.hasSelection()) }), 4000, 'rect selection');
  await page.getByTestId('selection-advanced').click();
  const pop = page.locator('[data-selection-advanced]');
  await pop.waitFor({ state: 'visible' });
  await noHorizontalClip(page, '[data-selection-advanced]', 'selection extras popover');
  await pop.getByRole('radio', { name: 'Outside' }).click();
  await setRange(pop.locator('input[type="number"]'), 4);
  await setRange(page.getByTestId('selection-stroke-color'), '#00ff00');
  const bounds = await page.evaluate(() => window.__debugPixi.selectionEngine.getMaskData().bounds);
  await page.getByTestId('selection-stroke-apply').click();
  const outX = bounds.minX - 2;
  await waitFor(page, async () => {
    const px = await readLayer(page, layerId, { x: outX, y: 180, w: 1, h: 1 });
    return { ok: px[1] === 255 && px[3] === 255 && px[0] === 0, px };
  }, 6000, 'outside stroke pixel');
  const insideEmpty = await readLayer(page, layerId, { x: bounds.minX + 2, y: 180, w: 1, h: 1 });
  assert.equal(insideEmpty[3], 0, 'outside stroke leaves the inside untouched');
  const far = await readLayer(page, layerId, { x: bounds.minX - 8, y: 180, w: 1, h: 1 });
  assert.equal(far[3], 0, 'stroke stays 4px wide');
  note('selection stroke (outside, 4px, colour) paints the band on the layer', { bounds });
  // Smooth keeps a selection; save it to a slot, clear, load it back
  await page.getByTestId('selection-smooth-apply').click();
  assert.equal(await page.evaluate(() => window.__debugPixi.selectionEngine.hasSelection()), true);
  const smoothed = await page.evaluate(() => window.__debugPixi.selectionEngine.getMaskData().bounds);
  await pop.getByRole('textbox', { name: 'Name' }).fill('B1 slot');
  await page.getByTestId('selection-slot-save').click();
  await pop.locator('[data-selection-slots] li').first().waitFor({ state: 'visible' });
  await shot(page, 'b1-selection-advanced', '[data-selection-advanced]');
  await page.keyboard.press('Escape');
  await blurFields(page);
  await page.evaluate(() => window.__debugPixi.selectionEngine.clearSelection());
  await page.keyboard.press('Control+KeyD');
  await page.waitForTimeout(200);
  // Make a different selection, then load the slot back over it
  await dragCanvas(page, { x: 600, y: 600 }, { x: 700, y: 700 });
  await page.mouse.up();
  await page.getByTestId('selection-advanced').click();
  await pop.locator('[data-selection-slots] li button').first().click();
  const loaded = await page.evaluate(() => window.__debugPixi.selectionEngine.getMaskData().bounds);
  assert.deepEqual(loaded, smoothed);
  note('selection smooth + slot save / load round-trip', { loaded });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
}

async function verifyClipboard(page, electronApp, layerId) {
  // Selection 80..320 over a 100..300 rect: the copied PNG has transparent margins
  await blurFields(page);
  await page.evaluate(() => { window.__debugPixi.selectionEngine.clearSelection(); });
  await page.keyboard.press('Shift+KeyM');
  await dragCanvas(page, { x: 80, y: 80 }, { x: 320, y: 270 });
  await page.mouse.up();
  await electronApp.evaluate(() => { globalThis.__clipWrites.length = 0; });
  await blurFields(page);
  await page.keyboard.press('Control+KeyC');
  const decode = () => electronApp.evaluate(async ({ nativeImage }) => {
    const items = globalThis.__clipWrites.at(-1);
    if (!items) return null;
    const blob = await items[0].getType('image/png');
    const img = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
    const { width, height } = img.getSize();
    const bmp = img.toBitmap();
    const alpha = (x, y) => bmp[(y * width + x) * 4 + 3];
    return { width, height, types: items[0].types, corner: alpha(1, 1), middle: alpha(Math.floor(width / 2), Math.floor(height / 2)), count: globalThis.__clipWrites.length };
  });
  const sel = await waitFor(page, async () => { const d = await decode(); return { ok: Boolean(d), ...d }; }, 6000, 'PNG on the system clipboard');
  assert.deepEqual(sel.types, ['image/png']);
  assert.equal(sel.corner, 0, 'transparent margin keeps alpha 0');
  assert.equal(sel.middle, 255);
  note('Ctrl+C puts a transparent PNG on the system clipboard (nativeImage path)', sel);
  await electronApp.evaluate(() => { globalThis.__clipWrites.length = 0; });
  await page.keyboard.press('Control+Shift+KeyC');
  const merged = await waitFor(page, async () => { const d = await decode(); return { ok: Boolean(d), ...d }; }, 6000, 'merged PNG');
  assert.equal(merged.width, sel.width);
  assert.equal(merged.height, sel.height);
  note('Ctrl+Shift+C copies the merged canvas (clipped to the selection) as PNG', { width: merged.width, height: merged.height });
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-b1-smoke-'));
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

    if (SECTIONS.has('batch')) await verifyBatchHighlight(page);
    const layerId = await verifyTransformGuides(page);
    if (SECTIONS.has('selection')) await verifySelectionAdvanced(page, layerId);
    if (SECTIONS.has('clipboard')) await verifyClipboard(page, electronApp, layerId);
  } catch (err) {
    console.error('[Batch1 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 batch 1 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
