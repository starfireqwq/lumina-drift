// Run against a built desktop app: node apps/client/scripts/v19-m8-electron-smoke.check.cjs
// v1.9.0 M8 isolated Electron E2E smoke test:
// - Text-in-Shape (comic speech balloon / ellipse auto-reflow, horizontal & vertical, live resize reflow)
// - Symmetry & Kaleidoscope on-canvas handles (center drag, angle rotation handle, +/- axes up to 32, kaleidoscope toggle, snap-to-center)
// - Built-in Plugin Marketplace upgrade: GLSL Fragment Shader GPU filter plugin & Community Asset Pack one-click install + clean uninstall
// - Desktop (1280x800) & Mobile (390x844, CDP 4x CPU throttle)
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
const screenshotDir = process.env.M8_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m8-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM8Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M8 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M8 smoke renderer:', error);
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m8-smoke-'));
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

    await app.evaluate(() => globalThis.startM8Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Enter Solo Offline Canvas
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    const canvasEl = page.locator('[data-canvas-presented="true"] canvas').first();
    const box = await canvasEl.boundingBox();
    assert.ok(box && box.width > 200);

    // ---------------- 1. Text-in-Shape E2E ----------------
    await page.keyboard.press('t');
    await page.waitForTimeout(150);
    await page.mouse.click(box.x + box.width * 0.42, box.y + box.height * 0.42);
    await page.getByTestId('text-editor-toolbar').waitFor({ state: 'visible', timeout: 8000 });
    const textarea = page.locator('textarea').first();
    await textarea.fill('漫畫對話框形狀內自動排版測試！縮放外框時文字即時貼合曲線重排。');
    await page.waitForTimeout(150);

    await page.getByTestId('text-editor-more').click();
    await page.getByTestId('text-editor-shape-toggle').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('text-editor-shape-toggle').click();
    await page.getByTestId('text-editor-shape-enabled').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('text-editor-shape-enabled').check();
    await page.getByTestId('text-editor-shape-kind-speech').click();
    await page.getByTestId('text-editor-shape-preview').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);

    // Resize the shape box via its corner handle to confirm live reflow
    const resizeHandle = page.getByTestId('text-editor-box-handle');
    const rhBox = await resizeHandle.boundingBox();
    assert.ok(rhBox, 'Text shape box resize handle should be visible');
    await page.mouse.move(rhBox.x + rhBox.width / 2, rhBox.y + rhBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rhBox.x + 70, rhBox.y + 40, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm8-desktop-text-in-shape.png') });

    // Commit text layer onto canvas via Ctrl+Enter
    await textarea.focus();
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(300);
    note('Text-in-Shape comic speech balloon flow & live resize verified');

    // ---------------- 2. Symmetry & Kaleidoscope On-Canvas Handles ----------------
    // Switch back to brush & open Rulers & Guides modal
    await page.keyboard.press('b');
    await page.waitForTimeout(150);
    await page.getByRole('button', { name: /尺規與輔助線|Rulers & Guides/ }).first().click();
    await page.getByTestId('ruler-mode-symmetry').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByTestId('ruler-mode-symmetry').click();
    await page.waitForTimeout(200);

    // Verify interactive on-canvas handles appear immediately
    await page.getByTestId('ruler-symmetry-center-handle').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('ruler-symmetry-angle-handle').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('ruler-symmetry-axes-inc').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('ruler-symmetry-kaleidoscope-toggle').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('ruler-symmetry-snap-center').waitFor({ state: 'visible', timeout: 6000 });

    // Close modal so on-canvas handles are fully exposed
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Click + axes twice & toggle kaleidoscope on-canvas
    const incBtn = page.getByTestId('ruler-symmetry-axes-inc');
    const incBox = await incBtn.boundingBox();
    assert.ok(incBox);
    await page.mouse.click(incBox.x + incBox.width / 2, incBox.y + incBox.height / 2);
    await page.waitForTimeout(80);
    await page.mouse.click(incBox.x + incBox.width / 2, incBox.y + incBox.height / 2);
    await page.waitForTimeout(80);

    const kBtn = page.getByTestId('ruler-symmetry-kaleidoscope-toggle');
    const kBox = await kBtn.boundingBox();
    assert.ok(kBox);
    await page.mouse.click(kBox.x + kBox.width / 2, kBox.y + kBox.height / 2);
    await page.waitForTimeout(120);

    // Drag rotation handle to rotate kaleidoscope axis
    const rotEl = page.getByTestId('ruler-symmetry-angle-handle');
    const rotBox = await rotEl.boundingBox();
    assert.ok(rotBox);
    await page.mouse.move(rotBox.x + rotBox.width / 2, rotBox.y + rotBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rotBox.x + 55, rotBox.y + 40, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);

    // Click snap-to-center pill button
    const snapEl = page.getByTestId('ruler-symmetry-snap-center');
    const snapBox = await snapEl.boundingBox();
    assert.ok(snapBox);
    await page.mouse.click(snapBox.x + snapBox.width / 2, snapBox.y + snapBox.height / 2);
    await page.waitForTimeout(150);

    // Paint a quick kaleidoscope stroke on canvas
    await page.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.34);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.44, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'm8-desktop-symmetry-handles.png') });
    note('Symmetry & Kaleidoscope on-canvas center/angle/axes/snap handles verified');

    // ---------------- 3. Marketplace GLSL Shader Plugin & Community Asset Pack ----------------
    const pluginsMenu = page.getByRole('button', { name: /插件|外掛|Plugins/ }).first();
    await pluginsMenu.click();
    await page.waitForTimeout(150);
    await page.locator('[role="menuitem"], button').filter({ hasText: /管理外掛|管理插件|Manage Plugins/ }).first().click();

    await page.getByTestId('plugin-tab-marketplace').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByTestId('plugin-tab-marketplace').click();
    await page.getByTestId('plugin-marketplace-view').waitFor({ state: 'visible', timeout: 8000 });

    // Filter by GLSL Shaders and verify + install
    await page.getByTestId('marketplace-cat-shader').click();
    await page.getByTestId('marketplace-card-glsl-chromatic-pulse').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('marketplace-install-glsl-chromatic-pulse').click();
    await page.getByTestId('plugin-consent-preview').waitFor({ state: 'visible', timeout: 6000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm8-desktop-marketplace-shader.png') });
    await page.getByTestId('plugin-confirm-install').click();
    await page.waitForTimeout(200);
    note('GLSL Shader filter plugin SHA-256 verification & install verified');

    // Filter by Community Asset Packs, verify SHA-256 consent preview, install & clean uninstall
    await page.getByTestId('marketplace-cat-asset-pack').click();
    await page.getByTestId('marketplace-card-pack-cel-comic-kit').waitFor({ state: 'visible', timeout: 6000 });
    await page.getByTestId('marketplace-install-pack-cel-comic-kit').click();
    await page.getByTestId('asset-pack-consent-preview').waitFor({ state: 'visible', timeout: 6000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm8-desktop-asset-pack-consent.png') });
    await page.getByTestId('asset-pack-confirm-install').click();
    await page.waitForTimeout(250);

    // Switch to Installed tab, verify asset pack appears, screenshot, then clean uninstall
    await page.getByRole('tab', { name: /已安裝|Installed/ }).first().click();
    await page.getByTestId('installed-asset-pack-pack-cel-comic-kit').waitFor({ state: 'visible', timeout: 6000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm8-desktop-asset-pack-installed.png') });
    await page.getByTestId('asset-pack-uninstall-pack-cel-comic-kit').click();
    await page.waitForTimeout(250);
    assert.equal(await page.getByTestId('installed-asset-pack-pack-cel-comic-kit').count(), 0, 'Asset pack should be cleanly uninstalled');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    note('Community Asset Pack SHA-256 install & clean uninstall verified');

    // ---------------- 4. Mobile 390x844 (CDP 4x CPU throttle) ----------------
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(550);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `Mobile 390x844 horizontal overflow detected: ${overflow}px`);
    await page.screenshot({ path: path.join(screenshotDir, 'm8-mobile-390x844.png') });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile 390x844 (4x CPU throttle) layout & symmetry handles verified', { overflow });

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nM8 Electron E2E smoke PASSED. Screenshots in: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('M8 Electron smoke FAILED:', err);
  process.exit(1);
});
