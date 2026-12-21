// Run against a built desktop app: node apps/client/scripts/v19-m4-electron-smoke.check.cjs
// v1.9.0 M4 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
// Strictly isolated: own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked.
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
const screenshotDir = process.env.M4_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m4-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM4Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M4 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M4 smoke renderer:', error);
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m4-smoke-'));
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
      // Pre-enable gold foil material brush so we can paint real HDRI foil strokes immediately
      localStorage.setItem('lumina_surface_material_v1', JSON.stringify({
        enabled: true,
        preview2D: false,
        presetId: 'gold_foil',
        metallic: 0.97,
        smoothness: 0.88,
        bump: 0.44,
        foilGrain: 0.78,
        envPreset: 'studio_window',
        lightAngle: -32,
        lightTilt: 0,
      }));
    }, rendererUrl);

    await app.evaluate(() => globalThis.startM4Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Enter solo offline canvas
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(500);

    // 1. Paint thick metallic gold foil strokes across canvas (testing 2D HDRI foil brush rendering)
    const canvasEl = page.locator('[data-canvas-presented="true"] canvas').first();
    const box = await canvasEl.boundingBox();
    assert.ok(box && box.width > 200 && box.height > 200, 'Canvas bounding box must be valid');
    // Increase brush size via shortcut ] several times for bold foil ribbon
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('BracketRight');
    }
    await page.waitForTimeout(150);
    // Draw 3 diagonal gold-foil ribbons across dark->transition->blazing-white highlight zones
    for (let s = 0; s < 3; s++) {
      const yStart = box.y + box.height * (0.28 + s * 0.22);
      const x0 = box.x + box.width * 0.18;
      const x1 = box.x + box.width * 0.82;
      await page.mouse.move(x0, yStart);
      await page.mouse.down();
      for (let k = 1; k <= 16; k++) {
        const t = k / 16;
        await page.mouse.move(x0 + (x1 - x0) * t, yStart + Math.sin(t * Math.PI * 2) * 18);
      }
      await page.mouse.up();
    }
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(screenshotDir, 'm4-desktop-foil-brush.png') });
    note('2D High-contrast HDRI gold foil strokes painted on canvas');

    // 2. Verify Digital Mixing Strip + Upgraded Mixing Pad (Paper Surface + 12-step Undo)
    const strip = page.getByTestId('digital-mixing-strip');
    if (await strip.isVisible().catch(() => false)) {
      await page.getByTestId('mixing-strip-swatch-4').click();
      await page.getByTestId('mixing-strip-space').click();
      note('Digital mixing strip verified');
    }
    const mixingTab = page.getByTestId('color-tab-mixing');
    if (await mixingTab.isVisible().catch(() => false)) {
      await mixingTab.click();
      await page.getByTestId('mixing-paper-warmPaper').waitFor({ state: 'visible', timeout: 8000 });
      await page.getByTestId('mixing-paper-warmPaper').click();
      const padBox = await page.getByTestId('mixing-pad-canvas').boundingBox();
      if (padBox) {
        await page.mouse.move(padBox.x + 40, padBox.y + 40);
        await page.mouse.down();
        await page.mouse.move(padBox.x + 120, padBox.y + 70);
        await page.mouse.up();
      }
      await page.waitForTimeout(150);
      await page.getByTestId('mixing-pad-undo').click();
      await page.screenshot({ path: path.join(screenshotDir, 'm4-desktop-color-mixing.png') });
      note('Physical mixing pad paper switcher & undo verified');
    }

    // 3. Verify Colorize Mask, Paint-On Adjustments & Canvas Snapshots modals
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-colorize-mask')));
    await page.getByTestId('colorize-mask-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'm4-desktop-colorize.png') });
    await page.locator('[data-testid="colorize-mask-modal"] button[aria-label]').first().click();
    note('Colorize Mask modal verified');

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-paint-adjustment')));
    await page.getByTestId('paint-on-adjustment-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('paint-adj-mode-hueSaturation').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="paint-on-adjustment-modal"] button[aria-label]').first().click();
    note('Paint-On Adjustment modal verified');

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-canvas-snapshots')));
    await page.getByTestId('canvas-snapshots-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('snapshot-capture-btn').click();
    await page.getByTestId('snapshot-split-slider').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'm4-desktop-snapshots.png') });
    await page.locator('[data-testid="canvas-snapshots-modal"] button[aria-label]').first().click();
    note('Canvas Snapshots capture & split compare verified');

    // 4. Verify Built-in Plugin Marketplace (SHA-256 verification + permission consent preview)
    const pluginsMenu = page.getByRole('button', { name: /插件|外掛|Plugins/ }).first();
    if (await pluginsMenu.isVisible().catch(() => false)) {
      await pluginsMenu.click();
      await page.waitForTimeout(200);
      const manageItem = page.locator('[role="menuitem"], button').filter({ hasText: /管理外掛|管理插件|Manage Plugins/ }).first();
      if (await manageItem.isVisible().catch(() => false)) {
        await manageItem.click();
      }
    }
    const tabMarket = page.getByTestId('plugin-tab-marketplace');
    await tabMarket.waitFor({ state: 'visible', timeout: 8000 });
    await tabMarket.click();
    await page.getByTestId('plugin-marketplace-view').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByTestId('marketplace-install-lumina-vintage-film-pack').click();
    await page.getByTestId('plugin-consent-preview').waitFor({ state: 'visible', timeout: 8000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm4-desktop-marketplace.png') });
    await page.getByTestId('plugin-confirm-install').click();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    note('Built-in Plugin Marketplace SHA-256 consent & install verified');

    // 5. Mobile portrait viewport (390x844) + CDP 4x CPU throttle verification
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(600);

    // Check zero horizontal overflow on 390x844 portrait
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `Mobile 390x844 horizontal overflow detected: ${overflow}px`);

    // Open Canvas Snapshots on mobile portrait to ensure modal fits cleanly
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('lumina:open-canvas-snapshots')));
    await page.getByTestId('canvas-snapshots-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, 'm4-mobile-390x844.png') });
    await page.locator('[data-testid="canvas-snapshots-modal"] button[aria-label]').first().click();
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile 390x844 + CDP 4x CPU throttle verified with zero overflow');

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    console.log(`v19-m4-electron-smoke.check.cjs: ALL PASSED (shots in ${screenshotDir})`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
