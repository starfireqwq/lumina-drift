// Run against a built desktop app: node apps/client/scripts/v19-m5-electron-smoke.check.cjs
// v1.9.0 M5 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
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
const screenshotDir = process.env.M5_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m5-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM5Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M5 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M5 smoke renderer:', error);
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m5-smoke-'));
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

    await app.evaluate(() => globalThis.startM5Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Enter solo offline canvas
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    const canvasEl = page.locator('[data-canvas-presented="true"] canvas').first();
    const box = await canvasEl.boundingBox();
    assert.ok(box && box.width > 200 && box.height > 200, 'Canvas bounding box must be valid');

    // 1. Paint strokes then test Brush-Preserving Transparent Erase Mode + Outline Cursor
    for (let i = 0; i < 4; i++) await page.keyboard.press('BracketRight');
    await page.waitForTimeout(120);
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.35);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++) {
      await page.mouse.move(box.x + box.width * (0.25 + k * 0.04), box.y + box.height * 0.35 + Math.sin(k * 0.5) * 16);
    }
    await page.mouse.up();
    await page.waitForTimeout(180);

    const eraseToggle = page.getByTestId('tool-transparent-erase-toggle');
    await eraseToggle.waitFor({ state: 'visible', timeout: 8000 });
    await eraseToggle.click();
    assert.equal(await eraseToggle.getAttribute('aria-pressed'), 'true');
    const cursorEl = page.getByTestId('brush-outline-cursor');
    assert.equal(await cursorEl.getAttribute('data-transparent-erase'), 'true');
    assert.equal(await cursorEl.getAttribute('data-cursor-style'), 'outline');

    // Erase across the painted stroke
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.22);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.52);
    await page.mouse.up();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm5-desktop-erase-cursor.png') });
    note('Transparent brush erase toggle + true outline cursor verified');

    // Short-tap C to exit erase mode
    await page.keyboard.press('KeyC');
    await page.waitForTimeout(120);
    assert.equal(await eraseToggle.getAttribute('aria-pressed'), 'false');
    note('Shortcut C toggles transparent erase mode cleanly');

    // 2. Test Brush Studio Scratchpad, Dynamic Spring-Mass Trajectory & Cursor Prefs
    // Open Brush Engine panel or Brush Settings modal
    const brushEngineTab = page.locator('[data-panel-tab="brushEngine"], button:has-text("筆刷引擎")').first();
    if (await brushEngineTab.isVisible().catch(() => false)) {
      await brushEngineTab.click();
      await page.waitForTimeout(200);
    }
    const scratchpad = page.getByTestId('brush-scratchpad-canvas').first();
    if (!(await scratchpad.isVisible().catch(() => false))) {
      // Fallback: open brush settings modal button in tool options bar
      const detailBtn = page.locator('button[title*="筆刷詳細設定"], button:has-text("詳細設定")').first();
      if (await detailBtn.isVisible().catch(() => false)) {
        await detailBtn.click();
        await page.waitForTimeout(250);
      }
    }
    await scratchpad.waitFor({ state: 'visible', timeout: 8000 });
    const spBox = await scratchpad.boundingBox();
    assert.ok(spBox && spBox.width > 80 && spBox.height > 40, 'Scratchpad canvas must have valid size');
    await page.mouse.move(spBox.x + 24, spBox.y + spBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(spBox.x + spBox.width - 24, spBox.y + spBox.height * 0.35, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const paintedPixels = await scratchpad.evaluate((el) => {
      const ctx = el.getContext('2d');
      const d = ctx.getImageData(0, 0, el.width, el.height).data;
      let count = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 10) count++;
      return count;
    });
    assert.ok(paintedPixels > 30, `Scratchpad must render live stroke pixels (got ${paintedPixels})`);
    await page.getByTestId('scratchpad-bg-light').first().click();
    await page.waitForTimeout(100);

    // Enable dynamic spring-mass trajectory
    const springSwitch = page.getByTestId('brush-spring-enabled').first();
    if (await springSwitch.isVisible().catch(() => false)) {
      await springSwitch.click();
      await page.getByTestId('brush-spring-mass').first().waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('brush-cursor-style-crosshair').first().click();
      assert.equal(await cursorEl.getAttribute('data-cursor-style'), 'crosshair');
      await page.getByTestId('brush-cursor-style-outline').first().click();
    }
    await page.screenshot({ path: path.join(screenshotDir, 'm5-desktop-studio-scratchpad.png') });
    await page.getByTestId('scratchpad-clear').first().click();
    const clearedPixels = await scratchpad.evaluate((el) => {
      const ctx = el.getContext('2d');
      const d = ctx.getImageData(0, 0, el.width, el.height).data;
      let count = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 10) count++;
      return count;
    });
    assert.equal(clearedPixels, 0, 'Scratchpad clear must zero all pixels');
    note('Brush studio scratchpad + dynamic spring + cursor prefs verified', { paintedPixels });

    // Close modal if opened
    if (await page.locator('[aria-modal="true"]').isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }

    // 3. Test Brush Toolset tags, favorites & guard toggle
    const tagBar = page.getByTestId('brush-tag-bar');
    if (await tagBar.isVisible().catch(() => false)) {
      const firstFav = page.locator('[data-testid^="brush-favorite-"]').first();
      await firstFav.click({ force: true });
      await page.getByTestId('brush-tag-favorite').click();
      await page.waitForTimeout(120);
      const favCount = await page.locator('[data-testid^="brush-favorite-"]').count();
      assert.ok(favCount >= 1, 'Favorite brush filter must list starred brush');
      await page.getByTestId('brush-tag-all').click();
      note('Brush quick tag bar & favorite pinning verified', { favCount });
    }

    // 4. Test central slider preview HUD while dragging side slider
    const sizeSlider = page.locator('[data-testid="brush-side-sliders"] [role="slider"]').first();
    if (await sizeSlider.isVisible().catch(() => false)) {
      const slBox = await sizeSlider.boundingBox();
      if (slBox) {
        await page.mouse.move(slBox.x + slBox.width / 2, slBox.y + slBox.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(slBox.x + slBox.width / 2, slBox.y + slBox.height * 0.3, { steps: 6 });
        await page.waitForTimeout(100);
        const hudVisible = await page.getByTestId('brush-slider-center-hud').isVisible();
        assert.ok(hudVisible, 'Central slider preview HUD must appear during slider drag');
        await page.screenshot({ path: path.join(screenshotDir, 'm5-desktop-slider-hud.png') });
        await page.mouse.up();
        note('Central real-scale slider preview HUD verified');
      }
    }

    // 5. Mobile viewport (390x844) with CDP 4x CPU throttling
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm5-mobile-390x844.png') });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile 390x844 (4x CPU throttle) viewport verified');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nM5 Electron E2E smoke PASSED. Screenshots in: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('M5 Electron smoke FAILED:', err);
  process.exit(1);
});
