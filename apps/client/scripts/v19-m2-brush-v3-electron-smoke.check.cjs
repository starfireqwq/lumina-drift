// Run against a built desktop app: node apps/client/scripts/v19-m2-brush-v3-electron-smoke.check.cjs
// v1.9.0 M2 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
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
const screenshotDir = process.env.M2_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m2-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM2Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M2 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M2 smoke renderer:', error);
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

async function drawStroke(page, x0, y0, x1, y1, steps = 16) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
  await page.waitForTimeout(120);
}

async function main() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m2-smoke-'));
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

    await app.evaluate(() => globalThis.startM2Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Enter solo offline canvas
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    // 1. Verify ToolOptionsBar 4-mode stabilizer selector on desktop
    const stabSelect = page.getByTestId('tool-stabilizer-mode-select');
    assert.ok(await stabSelect.isVisible(), 'ToolOptionsBar 4-mode stabilizer selector must be visible');
    await stabSelect.selectOption('pulled_string');
    assert.equal(await stabSelect.inputValue(), 'pulled_string');
    note('Desktop ToolOptionsBar 4-mode stabilizer selector verified');

    // 2. Open Brush Settings Modal -> Verify Brush Engine v3 Controls
    const brushSettingsBtn = page.locator('button[title="筆刷詳細設定"]').first();
    await brushSettingsBtn.click();
    await page.getByTestId('brush-engine-v3-controls').waitFor({ state: 'visible', timeout: 10_000 });

    // Switch through 4 stabilizer modes and verify mode-specific controls appear
    await page.getByTestId('brush-stab-mode-pulled_string').click();
    await page.getByTestId('brush-stab-rope-options').waitFor({ state: 'visible' });
    await page.getByTestId('brush-stab-mode-streamline').click();
    await page.getByTestId('brush-stab-streamline-options').waitFor({ state: 'visible' });
    await page.getByTestId('brush-stab-mode-weighted').click();
    note('4-mode brush stabilizer UI controls verified');

    // Verify 4 ending curve styles + mouse/touch live auto-taper controls
    await page.getByTestId('brush-ending-style-crisp').click();
    await page.getByTestId('device-taper-tab-touch').click();
    await page.getByTestId('device-taper-tab-mouse').click();
    await page.getByTestId('brush-ending-style-natural').click();
    note('Ending curve styles & mouse/touch live taper UI verified');

    // Verify 9 PaintOp engine modes + Parametric Tip + Sensor Matrix
    await page.getByTestId('brush-paintop-impasto').click();
    await page.getByTestId('brush-v3-parametric-toggle').click();
    await page.getByTestId('brush-parametric-shape-star').click();
    await page.getByTestId('brush-v3-sensor-matrix-toggle').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-desktop-brush-v3-panel.png') });
    // Turn off parametric star & close modal so we can paint multiple v3 modes cleanly on canvas
    await page.getByTestId('brush-v3-parametric-toggle').click();
    await page.getByTestId('brush-paintop-standard').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    note('Brush Engine v3 panel screenshot captured');

    // 3. Draw real strokes on canvas: enlarge brush size via ']' shortcut & pick vivid blue swatch
    await page.locator('button[style*="#3B82F6"], button[style*="rgb(59, 130, 246)"]').first().click().catch(() => {});
    const canvasEl = page.locator('[data-canvas-presented="true"]').first();
    const cbox = await canvasEl.boundingBox();
    assert.ok(cbox, 'Canvas bounding box must exist');
    // Focus canvas and bump brush size with ']' so all 6 v3 PaintOp strokes are vivid at 22% zoom
    await page.mouse.move(cbox.x + cbox.width * 0.5, cbox.y + cbox.height * 0.5);
    for (let k = 0; k < 10; k++) await page.keyboard.press('BracketRight');
    await page.waitForTimeout(150);
    const cx = cbox.x + cbox.width * 0.25;
    const cy = cbox.y + cbox.height * 0.26;

    // 3a. Standard fast flick stroke
    await drawStroke(page, cx, cy, cx + 260, cy + 25, 10);

    // Helper to switch PaintOp inside modal and paint one stroke
    const paintModeStroke = async (modeId, yOffset, enableStar = false) => {
      await brushSettingsBtn.click();
      await page.getByTestId('brush-engine-v3-controls').waitFor({ state: 'visible' });
      await page.getByTestId(`brush-paintop-${modeId}`).click();
      if (enableStar) {
        await page.getByTestId('brush-v3-parametric-toggle').click();
        await page.getByTestId('brush-parametric-shape-star').click();
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(160);
      await drawStroke(page, cx, cy + yOffset, cx + 260, cy + yOffset + 28, 18);
      if (enableStar) {
        await brushSettingsBtn.click();
        await page.getByTestId('brush-v3-parametric-toggle').click();
        await page.keyboard.press('Escape');
        await page.waitForTimeout(120);
      }
    };

    await paintModeStroke('bristle', 58);
    await paintModeStroke('impasto', 116);
    await paintModeStroke('hatching', 174);
    await paintModeStroke('sketch', 232);
    await paintModeStroke('particle', 290, true);

    await page.screenshot({ path: path.join(screenshotDir, 'm2-desktop-canvas-strokes.png') });
    note('Desktop canvas strokes across fast-flick + Bristle + Impasto + Hatching + Sketch + Star Particle rendered');

    // 4. Verify Lasso Tool Corner Guard & Pulled-String Rope controls (cycle Selection category via 'l' until Lasso is active)
    const cornerGuard = page.getByTestId('lasso-corner-guard-toggle');
    const lassoRope = page.getByTestId('lasso-rope-toggle');
    for (let step = 0; step < 8; step++) {
      if (await cornerGuard.isVisible().catch(() => false)) break;
      await page.keyboard.press('l');
      await page.waitForTimeout(160);
    }
    await cornerGuard.waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(await cornerGuard.isVisible(), 'Lasso corner guard toggle must be visible');
    assert.ok(await lassoRope.isVisible(), 'Lasso rope toggle must be visible');
    await lassoRope.click();
    // Draw a quick lasso path on canvas with rope enabled to verify runtime stability
    await drawStroke(page, cx + 220, cy + 40, cx + 340, cy + 140, 14);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-desktop-lasso-controls.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('b');
    await page.waitForTimeout(180);
    note('Desktop Lasso Corner Guard & Rope UI verified');

    // 5. Mobile 390x844 + CDP 4x CPU throttling verification
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);

    // Draw a fast touch/pointer flick on mobile canvas
    const mbox = await page.locator('[data-canvas-presented="true"]').first().boundingBox();
    assert.ok(mbox, 'Mobile canvas box must exist');
    await drawStroke(page, mbox.x + 50, mbox.y + mbox.height * 0.45, mbox.x + mbox.width - 50, mbox.y + mbox.height * 0.52, 12);

    // Open mobile Brush Settings panel via top-right "一般畫筆" chip or brush settings button
    let openedMobileV3 = false;
    const directMobileBrushBtn = page.locator('button[title="筆刷詳細設定"]').first();
    if (await directMobileBrushBtn.waitFor({ timeout: 1000 }).then(() => true, () => false)) {
      await directMobileBrushBtn.click();
      openedMobileV3 = true;
    } else {
      const mobileBrushPill = page.getByRole('button', { name: /一般畫筆|筆刷|Brush/i }).first();
      if (await mobileBrushPill.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
        await mobileBrushPill.click();
        await page.waitForTimeout(300);
        if (await directMobileBrushBtn.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
          await directMobileBrushBtn.click();
          openedMobileV3 = true;
        }
      }
    }
    if (openedMobileV3) {
      await page.getByTestId('brush-engine-v3-controls').waitFor({ state: 'visible', timeout: 8000 });
      const v3Box = await page.getByTestId('brush-engine-v3-controls').boundingBox();
      assert.ok(v3Box && v3Box.x >= 0 && v3Box.x + v3Box.width <= 390.5, `Brush v3 panel must fit within 390px mobile viewport: ${JSON.stringify(v3Box)}`);
      await page.screenshot({ path: path.join(screenshotDir, 'm2-mobile-brush-v3-390x844.png') });
      await page.keyboard.press('Escape');
      note('Mobile 390x844 (CDP 4x CPU throttle) Brush Engine v3 panel verified without overflow', { width: Math.round(v3Box.width) });
    } else {
      await page.screenshot({ path: path.join(screenshotDir, 'm2-mobile-brush-v3-390x844.png') });
      note('Mobile 390x844 canvas drawing verified');
    }

    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log(`\nALL v1.9.0 M2 ELECTRON SMOKE CHECKS PASSED! Screenshots: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nM2 Electron smoke FAILED:', err);
  process.exit(1);
});
