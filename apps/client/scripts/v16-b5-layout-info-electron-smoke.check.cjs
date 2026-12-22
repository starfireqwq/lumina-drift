// Run against a built desktop app: node apps/client/scripts/v16-b5-layout-info-electron-smoke.check.cjs
// v1.6.0 batch 5: Clip Studio style default panels (tool rail, sub tools / tool properties and colour on
// the left; navigator + info tab and layers on the right), the info panel's live figures, and saving /
// exporting / importing a named layout — in an isolated Electron profile (own APPDATA / LOCALAPPDATA /
// --user-data-dir, PORT=0, Port 3000 blocked). Optional: B5_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.B5_SHOTS || '';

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


// ---------------------------------------------------------------- batch 5 sections

const CANVAS_W = 1200;
const CANVAS_H = 900;

function dockPanels(page, side) {
  return page.evaluate((side) => [...document.querySelectorAll(`[data-dock-side="${side}"] [data-dock-leader]`)].map((s) => ({
    leader: s.getAttribute('data-dock-leader'),
    tabs: [...s.querySelectorAll('[data-dock-tab]')].map((b) => b.getAttribute('data-dock-tab')),
  })), side);
}

async function verifyDefaultLayout(page) {
  const left = await dockPanels(page, 'left');
  const right = await dockPanels(page, 'right');
  const leftIds = left.flatMap((s) => (s.tabs.length ? s.tabs : [s.leader]));
  const rightIds = right.flatMap((s) => (s.tabs.length ? s.tabs : [s.leader]));
  assert.deepEqual(leftIds, ['brushToolset', 'toolProps', 'color'], `left dock ${JSON.stringify(left)}`);
  assert.deepEqual(rightIds, ['navigator', 'info', 'layerProps', 'layers'], `right dock ${JSON.stringify(right)}`);
  const rail = await page.evaluate(() => {
    const railEl = document.querySelector('[data-tool-rail], [aria-label="Tools"], nav[aria-label*="ool"]');
    const leftDock = document.querySelector('[data-dock-side="left"]');
    if (!railEl || !leftDock) return null;
    return { rail: Math.round(railEl.getBoundingClientRect().left), dock: Math.round(leftDock.getBoundingClientRect().left) };
  });
  if (rail) assert.ok(rail.rail < rail.dock, `tool rail sits left of the left dock (${JSON.stringify(rail)})`);
  note('default layout: left = sub tools / tool properties tabs + colour; right = navigator / info tabs + layers', { left: left.length, right: right.length, rail });
  await shot(page, 'b5-default-layout');
}

async function verifyInfoPanel(page) {
  await page.locator('[data-dock-side="right"] [data-dock-tab="info"]').click();
  await page.getByTestId('info-panel').waitFor({ state: 'visible' });
  // Opening the tab plays the streak of light along the top and the rows rise in one after another
  const motion = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="info-panel"]');
    const rows = [...panel.querySelectorAll('.atelier-info-row')];
    return {
      motion: document.documentElement.dataset.motion,
      sweep: getComputedStyle(panel, '::before').animationName,
      row: getComputedStyle(rows[0]).animationName,
      lastDelay: getComputedStyle(rows[rows.length - 1]).animationDelay,
    };
  });
  if (motion.motion === 'on') {
    assert.equal(motion.sweep, 'atelierLightSweep', 'info panel streak of light');
    assert.equal(motion.row, 'atelierRowIn', 'info rows rise in');
    assert.ok(parseFloat(motion.lastDelay) > 0, `rows are staggered (${motion.lastDelay})`);
  }
  note('info panel open animation', motion);
  const size = await page.getByTestId('info-size').textContent();
  assert.ok(size.startsWith(`${CANVAS_W} × ${CANVAS_H} px`), `canvas size shown (${size})`);
  await page.waitForFunction(() => /MB|GB/.test(document.querySelector('[data-testid="info-memory"]')?.textContent ?? ''), null, { timeout: 5000 });
  await page.waitForFunction(() => /MB|GB/.test(document.querySelector('[data-testid="info-gpu"]')?.textContent ?? ''), null, { timeout: 5000 });
  await setView(page, CANVAS_W / 2, CANVAS_H / 2, 0.5);
  const at = await toClient(page, 300, 200);
  await page.mouse.move(at.x, at.y);
  await page.mouse.move(at.x + 1, at.y + 1);
  const cursor = await waitFor(page, async () => {
    const text = await page.getByTestId('info-cursor').textContent();
    const m = /X (\d+)\s+Y (\d+)/.exec(text);
    return { ok: Boolean(m) && Math.abs(Number(m[1]) - 301) <= 3 && Math.abs(Number(m[2]) - 201) <= 3, text };
  }, 5000, 'cursor X / Y');
  // Drawing time grows after a stroke
  const before = await page.getByTestId('info-time').textContent();
  await page.mouse.down();
  for (let i = 0; i < 12; i++) await page.mouse.move(at.x + i * 12, at.y + i * 4, { steps: 2 });
  await page.mouse.up();
  // Drawing time is the gap between strokes (whole seconds shown), so keep the two strokes over a second apart
  await page.waitForTimeout(1300);
  await page.mouse.move(at.x, at.y + 60);
  await page.mouse.down();
  for (let i = 0; i < 12; i++) await page.mouse.move(at.x + i * 12, at.y + 60 + i * 4, { steps: 2 });
  await page.mouse.up();
  const time = await waitFor(page, async () => {
    const text = await page.getByTestId('info-time').textContent();
    return { ok: text !== before, text };
  }, 6000, 'drawing time updates');
  const box = await noHorizontalClip(page, '[data-testid="info-panel"]', 'info panel');
  const cut = await page.evaluate(() => [...document.querySelectorAll('[data-testid="info-panel"] dd')]
    .filter((dd) => dd.scrollWidth > dd.clientWidth + 1).map((dd) => dd.textContent));
  assert.deepEqual(cut, [], 'no info value is cut off');
  note('info panel: canvas size, memory, GPU, cursor X / Y and drawing time update live', { size, cursor: cursor.text, time: time.text, width: box.width });
  await shot(page, 'b5-info-panel', '[data-dock-side="right"]');
}

async function verifyLayoutPresets(page, userDataDir) {
  // Register the current (default) arrangement under a name
  await blurFields(page);
  await page.getByRole('button', { name: /^Window/ }).click();
  await page.getByTestId('window-workspace-manage').click();
  await page.getByTestId('workspace-presets').waitFor({ state: 'visible' });
  await page.getByTestId('workspace-save-name').fill('Smoke layout');
  await page.getByTestId('workspace-save').click();
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Smoke layout"]').waitFor();
  note('current layout saved under a name');

  await captureDownloads(page);
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Smoke layout"] [data-testid="workspace-custom-export"]').click();
  const file = await nextDownload(page, /\.lumina-workspace\.json$/);
  const json = JSON.parse(Buffer.from(file.bytes).toString('utf8'));
  assert.equal(json.format, 'lumina-workspace');
  assert.equal(json.name, 'Smoke layout');
  assert.equal(json.layout.panels.info.group, json.layout.panels.navigator.group, 'exported file carries the info tab');
  note('layout exported as a .lumina-workspace.json file', { name: file.name, bytes: file.bytes.length });

  // Someone else's file: rename it and import it
  json.name = 'Shared layout';
  const importPath = path.join(userDataDir, 'shared.lumina-workspace.json');
  fs.writeFileSync(importPath, JSON.stringify(json));
  await page.getByTestId('workspace-restore-default').click();
  await page.getByTestId('workspace-import-input').setInputFiles(importPath);
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Shared layout"]').waitFor({ timeout: 8000 });
  const status = await page.getByTestId('workspace-status').getAttribute('data-tone');
  assert.equal(status, 'ok');
  await noHorizontalClip(page, '[data-testid="workspace-presets"]', 'workspace presets window');
  await shot(page, 'b5-workspace-presets', '.atelier-modal');
  note('a layout file imports as a preset');
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-presets').waitFor({ state: 'detached' });
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-b5-smoke-'));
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

    await verifyDefaultLayout(page);
    await verifyInfoPanel(page);
    await verifyLayoutPresets(page, userDataDir);
  } catch (err) {
    console.error('[Batch5 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 batch 5 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
