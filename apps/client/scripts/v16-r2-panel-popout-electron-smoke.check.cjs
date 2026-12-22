// Run against a built desktop app: node apps/client/scripts/v16-r2-panel-popout-electron-smoke.check.cjs
// 獨立視窗: navigator / info / sub view panels pulled out of the app into their own OS windows (panel menu
// and dragging a tab past the edge of the app), live inside the window, resizable, keys reaching the app,
// and back in again (dock-back button, dragging the grip onto a dock, the OS window dropped on a dock,
// closing the window) — in an isolated Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir,
// PORT=0, Port 3000 blocked). Optional: POPOUT_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.POPOUT_SHOTS || '';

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



// ---------------------------------------------------------------- pop-out sections

const CANVAS_W = 1200;
const CANVAS_H = 900;
const popupErrors = [];

function dockIds(page, side) {
  return page.evaluate((side) => [...document.querySelectorAll(`[data-dock-side="${side}"] [data-dock-leader]`)].flatMap((s) => {
    const tabs = [...s.querySelectorAll('[data-dock-tab]')].map((b) => b.getAttribute('data-dock-tab'));
    return tabs.length ? tabs : [s.getAttribute('data-dock-leader')];
  }), side);
}

/** The BrowserWindow of a panel window, read in the main process */
function panelWindowInfo(app, id) {
  return app.evaluate(({ BrowserWindow }, id) => {
    const main = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow());
    const child = BrowserWindow.getAllWindows().find((w) => w.getParentWindow() && w.webContents.getURL() === 'about:blank' && w.getTitle().startsWith(id));
    if (!child) return null;
    return { bounds: child.getBounds(), content: child.getContentBounds(), resizable: child.isResizable(), parentIsMain: child.getParentWindow() === main, title: child.getTitle(), mainContent: main.getContentBounds() };
  }, id);
}

async function waitPopup(app, trigger) {
  const [popup] = await Promise.all([app.waitForEvent('window', { timeout: 15_000 }), trigger()]);
  popup.on('console', (msg) => { if (msg.type() === 'error') popupErrors.push(msg.text()); });
  popup.on('pageerror', (error) => popupErrors.push(error.message));
  return popup;
}

async function verifyMenuPopOut(app, page) {
  await page.locator('[data-dock-side="right"] [data-dock-tab="navigator"]').click();
  const menuBtn = page.locator('[data-dock-group="navigator"] button[title="Dock or float"]');
  await menuBtn.click();
  const item = page.locator('[data-panel-popout-open="navigator"]');
  await item.waitFor({ state: 'visible' });
  const popup = await waitPopup(app, () => item.click());
  await popup.locator('[data-panel-popout="navigator"]').waitFor({ state: 'visible', timeout: 10_000 });
  const right = await dockIds(page, 'right');
  assert.ok(!right.includes('navigator') && right.includes('info') && right.includes('layers'), `navigator left the dock (${right})`);
  const win = await panelWindowInfo(app, 'Navigator');
  assert.ok(win, 'a separate OS window exists');
  assert.equal(win.resizable, true, 'the window can be resized');
  assert.equal(win.parentIsMain, true, 'it stays above the app window');
  const anim = await popup.evaluate(() => ({
    motion: document.documentElement.dataset.motion,
    sweep: getComputedStyle(document.querySelector('.atelier-popout'), '::before').animationName,
    body: getComputedStyle(document.querySelector('.atelier-popout-body')).animationName,
    styled: getComputedStyle(document.querySelector('.atelier-popout')).display,
  }));
  assert.equal(anim.styled, 'flex', 'the app stylesheet applies in the window');
  if (anim.motion === 'on') assert.deepEqual([anim.sweep, anim.body], ['atelierLightSweep', 'atelierRowIn'], 'opens with the streak of light');
  // The preview is drawn inside the window and follows its size
  const preview = async () => popup.evaluate(() => {
    const c = [...document.querySelectorAll('[data-panel-popout] canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), bw: c.width, bh: c.height };
  });
  const before = await waitFor(popup, async () => { const p = await preview(); return { ok: Boolean(p && p.w > 40), p }; }, 8000, 'navigator preview in the window');
  await app.evaluate(({ BrowserWindow }) => {
    const child = BrowserWindow.getAllWindows().find((w) => w.getParentWindow() && w.getTitle().startsWith('Navigator'));
    const b = child.getBounds();
    child.setBounds({ ...b, width: b.width + 160, height: b.height + 120 });
  });
  const after = await waitFor(popup, async () => { const p = await preview(); return { ok: Boolean(p && p.w > before.p.w + 60), p }; }, 8000, 'preview grows with the window');
  // Dragging in the window's navigator pans the canvas in the app
  const viewBefore = await page.evaluate(() => { const s = window.__debugPixi.viewport.getState(); return { x: s.panX, y: s.panY }; });
  const box = await popup.locator('[data-panel-popout] canvas').first().boundingBox();
  await popup.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await popup.mouse.down();
  await popup.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3, { steps: 6 });
  await popup.mouse.up();
  const panned = await waitFor(page, async () => {
    const s = await page.evaluate(() => { const v = window.__debugPixi.viewport.getState(); return { x: v.panX, y: v.panY }; });
    return { ok: Math.hypot(s.x - viewBefore.x, s.y - viewBefore.y) > 5, s };
  }, 5000, 'navigator in the window pans the app canvas');
  // Shortcuts pressed in the window reach the app
  await page.evaluate(() => { window.__keys = []; window.addEventListener('keydown', (e) => window.__keys.push(e.key)); });
  await popup.locator('[data-panel-popout] canvas').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  await popup.keyboard.press('x');
  await waitFor(page, async () => { const keys = await page.evaluate(() => window.__keys); return { ok: keys.includes('x'), keys }; }, 3000, 'key forwarded to the app');
  note('panel menu → navigator in its own OS window: styled, animated, resizable, previews and pans the canvas, keys reach the app',
    { win: win.bounds, preview: [before.p.w, after.p.w], panned: panned.s, anim });
  await shot(popup, 'popout-navigator');
  // Dock-back button
  const closed = popup.waitForEvent('close', { timeout: 8000 });
  await popup.locator('[data-popout-dock="navigator"]').click();
  await closed;
  await waitFor(page, async () => { const r = await dockIds(page, 'right'); return { ok: r.join() === 'navigator,info,layerProps,layers', r }; }, 5000, 'navigator back in its tab strip');
  note('dock-back button closed the window and put the navigator back beside info');
}

async function verifyDragOutAndBack(app, page) {
  // Drag the info tab past the left edge of the app and let go
  const tab = page.locator('[data-dock-side="right"] [data-dock-tab="info"]');
  const tb = await tab.boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x - 40, tb.y + 60, { steps: 4 });
  await page.mouse.move(-30, 300, { steps: 6 });
  const chip = await page.locator('.atelier-drag-chip').getAttribute('data-drag-target').catch(() => null);
  const popup = await waitPopup(app, () => page.mouse.up());
  await popup.locator('[data-panel-popout="info"]').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(chip, 'window', 'the drop preview says it becomes its own window');
  await popup.getByTestId('info-size').waitFor();
  const size = await popup.getByTestId('info-size').textContent();
  assert.ok(size.startsWith(`${CANVAS_W} × ${CANVAS_H} px`), `info lives on in the window (${size})`);
  const right = await dockIds(page, 'right');
  assert.deepEqual(right, ['navigator', 'layerProps', 'layers']);
  note('dragging the info tab out of the app opened it as its own window', { chip, size: size.slice(0, 20) });

  // Drag the window's grip back onto the left dock: the panel docks there
  const info = await panelWindowInfo(app, 'Info');
  const leftDock = await page.locator('[data-dock-side="left"]').boundingBox();
  const target = { x: leftDock.x + leftDock.width / 2, y: leftDock.y + leftDock.height * 0.92 };
  await page.mouse.move(target.x, target.y); // the app learns its screen origin from real pointer events
  const grip = await popup.locator('[data-popout-grip="info"]').boundingBox();
  const gx = grip.x + 40;
  const gy = grip.y + grip.height / 2;
  const sx = info.mainContent.x + target.x - info.content.x;
  const sy = info.mainContent.y + target.y - info.content.y;
  await popup.mouse.move(gx, gy);
  await popup.mouse.down();
  await popup.mouse.move(gx + 12, gy + 4, { steps: 2 });
  await popup.mouse.move(sx, sy, { steps: 8 });
  const lit = await page.evaluate(() => document.querySelector('.atelier-drag-chip')?.textContent ?? '');
  const closed = popup.waitForEvent('close', { timeout: 8000 });
  await popup.mouse.up();
  await closed;
  const left = await waitFor(page, async () => { const l = await dockIds(page, 'left'); return { ok: l.includes('info'), l }; }, 5000, 'info docked on the left');
  note('dragging the window grip back over the app lit the left dock and docked info there', { hint: lit, left: left.l });
}


async function verifySubViewPopOut(app, page) {
  // 子視圖 (reference images) is hidden by default: open it from the Window menu, then pull it out
  await page.locator('header button[title="Window"]').first().click();
  await page.getByRole('menuitemcheckbox', { name: 'Sub View' }).or(page.getByRole('menuitem', { name: 'Sub View' })).first().click();
  const section = page.locator('[data-dock-leader]:has([data-dock-tab="subView"]), [data-dock-leader="subView"]').first();
  await section.waitFor({ state: 'visible' });
  await section.locator('button[title="Dock or float"]').first().click();
  const popup = await waitPopup(app, () => page.locator('[data-panel-popout-open="subView"]').click());
  await popup.locator('[data-panel-popout="subView"]').waitFor({ state: 'visible' });
  const size = () => popup.evaluate(() => {
    const c = [...document.querySelectorAll('[data-panel-popout="subView"] canvas')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
    return c ? { css: Math.round(c.getBoundingClientRect().width), px: c.width } : null;
  });
  const first = await waitFor(popup, async () => { const v = await size(); return { ok: Boolean(v && v.css > 40 && v.px > 40), v }; }, 8000, 'sub view canvas sized in its window');
  await app.evaluate(({ BrowserWindow }) => {
    const child = BrowserWindow.getAllWindows().find((w) => w.getParentWindow() && w.getTitle().startsWith('Sub View'));
    const b = child.getBounds();
    child.setBounds({ ...b, width: b.width + 200 });
  });
  const grown = await waitFor(popup, async () => { const v = await size(); return { ok: Boolean(v && v.css > first.v.css + 100 && v.px > first.v.px + 100), v }; }, 8000, 'sub view follows the window size');
  await shot(popup, 'popout-subview');
  const closed = popup.waitForEvent('close', { timeout: 8000 });
  await popup.locator('[data-popout-dock="subView"]').click();
  await closed;
  await section.waitFor({ state: 'visible' });
  note('sub view (reference images) pops out, its canvas follows the window size, and docks back', { first: first.v, grown: grown.v });
}

async function verifyOsMoveAndClose(app, page) {
  // Pop the navigator out again, then drop the OS window itself onto the right dock
  await page.locator('[data-dock-side="right"] [data-dock-tab="navigator"], [data-dock-side="right"] [data-dock-leader="navigator"]').first().click().catch(() => {});
  await page.locator('[data-dock-group="navigator"] button[title="Dock or float"]').first().click();
  const popup = await waitPopup(app, () => page.locator('[data-panel-popout-open="navigator"]').click());
  await popup.locator('[data-panel-popout="navigator"]').waitFor({ state: 'visible' });
  const layers = await page.locator('[data-dock-side="right"] [data-dock-leader="layers"]').boundingBox();
  await page.mouse.move(layers.x + 20, layers.y + 20);
  const closed = popup.waitForEvent('close', { timeout: 8000 });
  await app.evaluate(({ BrowserWindow }, p) => {
    const main = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow());
    const child = BrowserWindow.getAllWindows().find((w) => w.getParentWindow() && w.getTitle().startsWith('Navigator'));
    const c = main.getContentBounds();
    const b = child.getBounds();
    child.setBounds({ x: Math.round(c.x + p.x - b.width / 2), y: Math.round(c.y + p.y - 16), width: b.width, height: b.height });
    child.emit('moved');
  }, { x: layers.x + layers.width / 2, y: layers.y + layers.height / 2 });
  await closed;
  const right = await waitFor(page, async () => { const r = await dockIds(page, 'right'); return { ok: r.includes('navigator'), r }; }, 5000, 'navigator back after the OS window was dropped on the dock');
  note('the OS window released over the right dock put the navigator back', { right: right.r });

  // Closing the window from its title bar returns the panel too
  // Dropped on the middle of the layers panel, the navigator joined it as a tab: open its menu from there
  await page.locator('[data-dock-tab="navigator"]').click();
  await page.locator('[data-dock-leader]:has([data-dock-tab="navigator"]) button[title="Dock or float"]').click();
  const again = await waitPopup(app, () => page.locator('[data-panel-popout-open="navigator"]').click());
  await again.locator('[data-panel-popout="navigator"]').waitFor({ state: 'visible' });
  assert.ok(!(await dockIds(page, 'right')).includes('navigator'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow() && w.getTitle().startsWith('Navigator')).close());
  await waitFor(page, async () => { const r = await dockIds(page, 'right'); return { ok: r.includes('navigator'), r }; }, 5000, 'navigator back after closing its window');
  const left = await page.evaluate(() => [...document.querySelectorAll('[data-panel-popout]')].length);
  assert.equal(left, 0, 'no panel left in a window');
  const remaining = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  assert.equal(remaining, 1, 'only the app window is open');
  note('closing the window from its title bar returned the navigator; no stray windows');
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-popout-smoke-'));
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

    await verifyMenuPopOut(electronApp, page);
    await verifyDragOutAndBack(electronApp, page);
    await verifyOsMoveAndClose(electronApp, page);
    await verifySubViewPopOut(electronApp, page);
  } catch (err) {
    console.error('[Popout Smoke Diagnostics]', { consoleErrors, pageErrors, popupErrors, passed: results });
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
  assert.equal(popupErrors.length, 0, `Panel window errors:\n${popupErrors.join('\n')}`);
  console.log(`panel pop-out passed: ${results.length} checks (0 console errors, 0 page errors, 0 window errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
