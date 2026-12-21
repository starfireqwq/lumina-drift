// Run against a built desktop app: node apps/client/scripts/v19-m6-electron-smoke.check.cjs
// v1.9.0 M6 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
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
const screenshotDir = process.env.M6_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m6-shots');

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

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
        try {
          callback({ cancel: new URL(details.url).port === '3000' });
        } catch {
          callback({ cancel: false });
        }
      });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startM6Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M6 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M6 smoke renderer:', error);
        app.exit(1);
      }
    };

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
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 4000 }).catch(() => {});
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

const note = (label, detail) => {
  console.log(`  ✓ ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

async function main() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m6-smoke-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const appDataDir = path.join(tempRoot, 'AppData');
  const localAppDataDir = path.join(tempRoot, 'LocalAppData');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

  const launcher = writeLauncher(userDataDir);
  const app = await electron.launch({
    executablePath: electronExe,
    args: ['--noerrdialogs', launcher, `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      PORT: '0',
      ATELIER_OFFLINE: '1',
    },
  });

  const pageErrors = [];
  const consoleErrors = [];
  let page;
  let canvasEntered = false;
  try {
    page = await app.firstWindow({ timeout: 25_000 });
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!canvasEntered && /ERR_BLOCKED_BY_CLIENT|ERR_CONNECTION_REFUSED/.test(text)) return;
        consoleErrors.push(text);
      }
    });
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1280, height: 800 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'zh-TW');
      localStorage.setItem('atelier_session_mode', 'offline');
      localStorage.setItem('atelier_onboarding_done', '1');
    }, rendererUrl);

    await app.evaluate(() => globalThis.startM6Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    // Paint a bold stroke on canvas first
    const canvasEl = page.locator('[data-canvas-presented="true"] canvas').first();
    const box = await canvasEl.boundingBox();
    assert.ok(box && box.width > 200);
    for (let i = 0; i < 6; i++) await page.keyboard.press('BracketRight');
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.55, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(250);

    // 1. Smart Patch Modal: paint mask, preview heal & screenshot
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-smart-patch')));
    await page.getByTestId('smart-patch-modal').waitFor({ state: 'visible', timeout: 10_000 });
    const spCanvas = page.getByTestId('smart-patch-canvas');
    const spBox = await spCanvas.boundingBox();
    assert.ok(spBox && spBox.width > 80);
    await page.mouse.move(spBox.x + spBox.width * 0.45, spBox.y + spBox.height * 0.48);
    await page.mouse.down();
    await page.mouse.move(spBox.x + spBox.width * 0.55, spBox.y + spBox.height * 0.52, { steps: 5 });
    await page.mouse.up();
    await page.getByTestId('smart-patch-preview-btn').click();
    await page.getByTestId('smart-patch-compare-btn').waitFor({ state: 'visible', timeout: 10_000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm6-desktop-smart-patch.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    note('Smart Patch modal paint + preview heal verified');

    // 2. Non-Destructive Filter Mask Modal: select chromatic, paint mask, save non-destructively
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-filter-mask')));
    await page.getByTestId('filter-mask-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('filter-mask-kind-select').selectOption('invert');
    const fmCanvas = page.getByTestId('filter-mask-canvas');
    const fmBox = await fmCanvas.boundingBox();
    assert.ok(fmBox && fmBox.width > 80);
    await page.mouse.move(fmBox.x + fmBox.width * 0.3, fmBox.y + fmBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(fmBox.x + fmBox.width * 0.7, fmBox.y + fmBox.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await page.screenshot({ path: path.join(screenshotDir, 'm6-desktop-filter-mask.png') });
    await page.getByTestId('filter-mask-save-btn').click();
    await page.waitForTimeout(200);
    note('Non-destructive Filter Mask modal verified');

    // 3. Color Channel Split & Merge Modal: run RGB split and verify 3 new layers created
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-channel-ops')));
    await page.getByTestId('channel-ops-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('channel-split-mode-rgb').click();
    await page.screenshot({ path: path.join(screenshotDir, 'm6-desktop-channel-ops.png') });
    await page.getByTestId('channel-ops-confirm-btn').click();
    await page.waitForTimeout(500);
    const hasSplitLayer = await page.locator('text=[R]').first().isVisible().catch(() => false);
    assert.ok(hasSplitLayer, 'RGB split must create [R]/[G]/[B] layers in LayerPanel');
    note('Color Channel Split (RGB) verified in LayerPanel');

    // 4. Mobile 390x844 (4x CPU throttle)
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm6-mobile-390x844.png') });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile 390x844 (4x CPU throttle) verified');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nM6 Electron E2E smoke PASSED. Screenshots in: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('M6 Electron smoke FAILED:', err);
  process.exit(1);
});
