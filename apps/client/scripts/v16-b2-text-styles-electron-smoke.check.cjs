// Run against a built desktop app: node apps/client/scripts/v16-b2-text-styles-electron-smoke.check.cjs
// v1.6.0 batch 2: text tool double stroke, rotation, underline / strikethrough, background box,
// gradient fill and arc warp — UI controls (not clipped), saved meta, layer pixels and undo — in an
// isolated Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
// Optional: B2_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.B2_SHOTS || '';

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


// ---------------------------------------------------------------- batch 2 sections

const CANVAS_W = 1200;
const CANVAS_H = 900;
const CONTENT = 'Lumina 流光';
const textarea = (page) => page.getByRole('textbox', { name: 'Text layer editor', exact: true });

function readTextLayer(page) {
  return page.evaluate((content) => {
    const item = window.__debugPixi.layerManager.getLayers().find(({ model }) => model.layerType === 'text' && model.meta?.text?.content === content);
    return item ? item.model : null;
  }, CONTENT);
}

async function fillNumber(page, testId, value) {
  const input = page.getByTestId(testId);
  await input.fill(String(value));
  await page.waitForFunction(({ testId, value }) => Number(document.querySelector(`[data-testid="${testId}"]`)?.value) === value, { testId, value });
}

async function openSub(page, panel) {
  await page.getByTestId(`text-editor-${panel}-toggle`).click();
  const pop = page.locator(`[role="dialog"][data-text-editor-sub="${panel}"]`);
  await pop.waitFor({ state: 'visible' });
  await page.waitForTimeout(250);
  return pop;
}

/** Counts pixels of the text layer by kind over the rendered block */
function classifyText(page, layerId) {
  return page.evaluate(async (layerId) => {
    const { layerManager } = window.__debugPixi;
    const rect = { x: 0, y: 0, w: 1200, h: 900 };
    const [px] = await layerManager.readAsync(layerId, [rect]);
    let opaque = 0; let bg = 0; let outline = 0; let minX = 1e9; let maxX = -1; let minY = 1e9; let maxY = -1;
    const hues = new Set();
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
      if (!a) continue;
      opaque++;
      const p = i / 4; const x = p % rect.w; const y = Math.floor(p / rect.w);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      // The background box: white at 85% alpha
      if (a > 200 && a < 235 && Math.min(r, g, b) >= a - 6) bg++; // straight or premultiplied white
      if (a === 255 && r < 30 && g < 30 && b < 30) outline++;
      if (a === 255 && Math.max(r, g, b) - Math.min(r, g, b) > 60) hues.add(`${r >> 4},${g >> 4},${b >> 4}`);
    }
    return { opaque, bg, outline, colours: hues.size, box: { minX, maxX, minY, maxY } };
  }, layerId);
}

async function verifyTextStyles(page) {
  await setView(page, CANVAS_W / 2, CANVAS_H / 2, 0.6);
  await blurFields(page);
  await page.keyboard.press('KeyT');
  const at = await toClient(page, 380, 360);
  await page.mouse.click(at.x, at.y);
  await textarea(page).waitFor();
  await textarea(page).fill(CONTENT);
  const more = page.getByTestId('text-editor-more');
  await more.click();
  const morePop = page.locator('[role="dialog"][data-text-editor-popover]:not([data-text-editor-sub])');
  await morePop.waitFor({ state: 'visible' });
  await fillNumber(page, 'text-editor-stroke-width', 3);
  await fillNumber(page, 'text-editor-outer-stroke-width', 4);
  await page.getByTestId('text-editor-outer-stroke-color').waitFor({ state: 'visible' });
  await fillNumber(page, 'text-editor-rotation', 15);
  await page.getByTestId('text-editor-underline').click();
  await page.getByTestId('text-editor-strikethrough').click();
  assert.equal(await page.getByTestId('text-editor-underline').getAttribute('aria-pressed'), 'true');
  await noHorizontalClip(page, '[role="dialog"][data-text-editor-popover]:not([data-text-editor-sub])', 'text more popover');
  await shot(page, 'b2-text-more', '[role="dialog"][data-text-editor-popover]:not([data-text-editor-sub])');

  let pop = await openSub(page, 'background');
  await pop.getByTestId('text-editor-background-enabled').check();
  await fillNumber(page, 'text-editor-background-padding', 12);
  await fillNumber(page, 'text-editor-background-radius', 10);
  await noHorizontalClip(page, '[data-text-editor-sub="background"][role="dialog"]', 'background popover');
  pop = await openSub(page, 'gradient');
  await pop.getByTestId('text-editor-gradient-enabled').check();
  await fillNumber(page, 'text-editor-gradient-angle', 0);
  await noHorizontalClip(page, '[data-text-editor-sub="gradient"][role="dialog"]', 'gradient popover');
  pop = await openSub(page, 'warp');
  await pop.getByTestId('text-editor-warp-arc').click();
  await fillNumber(page, 'text-editor-warp-amount', 50);
  assert.equal(await pop.getByTestId('text-editor-warp-arc').getAttribute('aria-checked'), 'true');
  await noHorizontalClip(page, '[data-text-editor-sub="warp"][role="dialog"]', 'warp popover');
  await shot(page, 'b2-text-warp-popover');
  for (const panel of ['shadow', 'background', 'gradient', 'warp']) {
    const active = await page.getByTestId(`text-editor-${panel}-toggle`).getAttribute('data-active');
    assert.equal(active === 'true', panel !== 'shadow', `${panel} toggle marks its state`);
  }
  note('text more popover: outer stroke, rotation, underline / strikethrough, background, gradient and warp controls, none clipped');

  await more.click();
  await textarea(page).press('Control+Enter');
  await textarea(page).waitFor({ state: 'hidden' });
  const layer = await waitFor(page, async () => { const l = await readTextLayer(page); return { ok: Boolean(l), l }; }, 8000, 'text layer created');
  const meta = layer.l.meta.text;
  assert.equal(meta.outerStrokeWidth, 4);
  assert.equal(meta.outerStrokeColor ?? '#000000', '#000000', 'outer stroke defaults to black');
  assert.equal(meta.strokeWidth, 3);
  assert.equal(meta.rotationDeg, 15);
  assert.equal(meta.underline, true);
  assert.equal(meta.strikethrough, true);
  assert.deepEqual(meta.background, { color: '#ffffff', opacity: 0.85, padding: 12, radius: 10 });
  assert.equal(meta.gradientFill.angle, 0);
  assert.deepEqual(meta.warp, { style: 'arc', amount: 50 });
  note('committed text meta keeps every new field', { rotationDeg: meta.rotationDeg, warp: meta.warp });

  const px = await waitFor(page, async () => { const c = await classifyText(page, layer.l.id); return { ok: c.opaque > 2000, ...c }; }, 8000, 'text pixels');
  assert.ok(px.bg > 1500, `background box pixels at 85% white: ${JSON.stringify(px)}`);
  assert.ok(px.outline > 300, `black outer stroke pixels (${px.outline})`);
  assert.ok(px.colours >= 6, `gradient spreads several fill colours (${px.colours})`);
  note('layer pixels: background box, black outer ring and a multi-colour gradient fill', px);
  await shot(page, 'b2-text-canvas');

  // Same text without rotation / warp: the block is shorter, so rotation and warp really change the pixels
  await blurFields(page);
  const centre = await toClient(page, (px.box.minX + px.box.maxX) / 2, (px.box.minY + px.box.maxY) / 2);
  await page.keyboard.press('KeyT');
  await page.mouse.click(centre.x, centre.y);
  await textarea(page).waitFor();
  assert.equal(await textarea(page).inputValue(), CONTENT, 'reopened the same text');
  await more.click();
  assert.equal(Number(await page.getByTestId('text-editor-outer-stroke-width').inputValue()), 4, 'outer stroke reloads');
  await fillNumber(page, 'text-editor-rotation', 0);
  pop = await openSub(page, 'warp');
  await pop.getByTestId('text-editor-warp-none').click();
  await more.click();
  await textarea(page).press('Control+Enter');
  await textarea(page).waitFor({ state: 'hidden' });
  const flat = await waitFor(page, async () => {
    const l = await readTextLayer(page);
    const c = await classifyText(page, layer.l.id);
    return { ok: l?.meta?.text?.rotationDeg === 0 && !l.meta.text.warp && c.box.maxY - c.box.minY < px.box.maxY - px.box.minY, ...c };
  }, 8000, 'flat text re-render');
  note('rotation 0 + no warp re-renders a shorter, level block', { warpedH: px.box.maxY - px.box.minY, flatH: flat.box.maxY - flat.box.minY });
  await blurFields(page);
  await page.keyboard.press('Control+KeyZ');
  await waitFor(page, async () => { const l = await readTextLayer(page); return { ok: l?.meta?.text?.rotationDeg === 15 && l.meta.text.warp?.style === 'arc' }; }, 8000, 'undo restores rotation and warp');
  note('undo brings the rotation and arc warp back');
}
async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-b2-smoke-'));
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

    await verifyTextStyles(page);
  } catch (err) {
    console.error('[Batch2 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 batch 2 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
