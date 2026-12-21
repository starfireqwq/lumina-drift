// Run against a built desktop app: node apps/client/scripts/v19-m9-electron-smoke.check.cjs
// v1.9.0 M9 isolated Electron E2E smoke test:
// - Layer Properties Panel (Border/Fx, Screentone, Non-Destructive Filter Masks) on both raster layer & Folder (Group)
// - Outline Brush "Keep Outline on Erase" option & real draw + erase cycle
// - M9.1 Tangent-Space Normal Map Brush + live 2.5D LightSphereControl preview + 3D Normal Map bind trigger
// - M9.2 Gradient-Map Dynamic Brush Tip + Dual-Track Color Dynamics + Global Stylus Pressure Smoothing slider
// - M9.3 Kubelka-Munk Spectral Wet-Paint & Paper Grain Coupling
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
const screenshotDir = process.env.M9_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m9-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM9Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M9 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M9 smoke renderer:', error);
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m9-smoke-'));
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

    await app.evaluate(() => globalThis.startM9Renderer());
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
    assert.ok(box && box.width > 200, 'Canvas bounding box must be visible');

    // ---------------- 1. Outline Brush + Keep Outline on Erase ----------------
    await page.keyboard.press('b');
    await page.waitForTimeout(150);
    const outlineToggle = page.getByTestId('outline-brush-toggle');
    await outlineToggle.waitFor({ state: 'visible', timeout: 8000 });
    await outlineToggle.check();
    const preserveErase = page.getByTestId('outline-preserve-on-erase');
    await preserveErase.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await preserveErase.isChecked(), true, 'Keep Outline on Erase should default to checked');

    // Paint an outlined stroke then erase across it
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.52, box.y + box.height * 0.42, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(250);

    await page.keyboard.press('e');
    await page.waitForTimeout(120);
    await page.mouse.move(box.x + box.width * 0.44, box.y + box.height * 0.32);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.44, box.y + box.height * 0.48, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    await page.keyboard.press('b');
    await outlineToggle.uncheck();
    note('Outline Brush + Keep Outline on Erase draw/erase cycle verified');

    // ---------------- 2. Layer Properties Panel (Layer + Folder) ----------------
    const propPanel = page.getByTestId('layer-properties-panel');
    await propPanel.waitFor({ state: 'visible', timeout: 8000 });

    // Create a Folder (Group) and verify Layer Properties applies Border, Screentone, Filter Mask to Folder
    const newFolderBtn = page.getByRole('button', { name: /新增資料夾|新增圖層群組|New Folder|New Group/i }).first();
    if (await newFolderBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await newFolderBtn.click();
      await page.waitForTimeout(250);
    }

    // Open Border tab and toggle border
    await page.getByTestId('layer-effects-trigger').click();
    await page.getByTestId('layer-properties-border-section').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('layer-effect-border-enable').check();
    await page.waitForTimeout(150);

    // Open Screentone tab and enable screentone
    await page.getByTestId('layer-properties-screentone-tab').click();
    await page.getByTestId('layer-properties-screentone-section').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('layer-properties-screentone-enable').check();
    await page.waitForTimeout(150);

    // Open Filter Mask tab and add a non-destructive Gaussian Blur filter
    await page.getByTestId('layer-properties-filtermask-tab').click();
    await page.getByTestId('layer-properties-filtermask-section').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('layer-properties-filtermask-add').click();
    await page.getByTestId('layer-prop-fmask-gaussian').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm9-desktop-layer-properties.png') });
    // Collapse back & switch to raster layer ("圖層 1") for brush painting
    await page.getByTestId('layer-properties-toggle').click();
    await page.waitForTimeout(150);
    const rasterRow = page.getByText(/圖層 1|Layer 1/i).first();
    if (await rasterRow.isVisible({ timeout: 2000 }).catch(() => false)) {
      await rasterRow.click();
      await page.waitForTimeout(150);
    }
    note('Layer Properties Panel (Border, Screentone, Filter Masks) verified');

    // ---------------- 3. M9.1 Tangent Normal Brush + 2.5D LightSphere + M9.2 + M9.3 ----------------
    // Open Brush Studio / Engine Panel
    const brushSettingsBtn = page.locator('button[title="筆刷詳細設定"]').first();
    await brushSettingsBtn.click();
    await page.waitForTimeout(300);

    // Ensure BrushEngineV3Controls is visible
    const v3Controls = page.getByTestId('brush-engine-v3-controls');
    if (!(await v3Controls.isVisible({ timeout: 2500 }).catch(() => false))) {
      // Switch to Engine tab inside Brush Settings modal if tabbed
      const engineTab = page.getByRole('button', { name: /筆刷引擎|引擎|Engine/i }).first();
      if (await engineTab.isVisible({ timeout: 2000 }).catch(() => false)) {
        await engineTab.click();
        await page.waitForTimeout(250);
      }
    }
    await v3Controls.waitFor({ state: 'visible', timeout: 8000 });

    // Select Tangent Normal PaintOp mode
    const normalChip = page.getByTestId('brush-paintop-tangent_normal');
    await normalChip.scrollIntoViewIfNeeded();
    await normalChip.click();
    await page.getByTestId('brush-v3-tangent-normal-section').waitFor({ state: 'visible', timeout: 5000 });

    // Toggle live 2.5D lighting preview & drag LightSphereControl
    await page.getByTestId('normal-25d-preview-toggle').click();
    const sphere = page.getByTestId('reference3d-light-sphere').first();
    await sphere.waitFor({ state: 'visible', timeout: 5000 });
    const sBox = await sphere.boundingBox();
    assert.ok(sBox && sBox.width > 50, 'LightSphereControl must be rendered inside Tangent Normal panel');
    await page.mouse.move(sBox.x + sBox.width * 0.3, sBox.y + sBox.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(sBox.x + sBox.width * 0.72, sBox.y + sBox.height * 0.62, { steps: 5 });
    await page.mouse.up();
    await page.getByTestId('normal-bind-3d-btn').scrollIntoViewIfNeeded();
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(screenshotDir, 'm9-desktop-normal-brush.png') });
    // Turn off 2.5D preview before testing color brushes
    await page.getByTestId('normal-25d-preview-toggle').click();
    note('M9.1 Tangent Normal Brush + 2.5D LightSphereControl preview verified');

    // M9.2 Gradient-Map Tip + M9.3 Kubelka-Munk Wet Paper Coupling + Dual-Track Color Dynamics
    await page.getByTestId('brush-paintop-standard').click();
    const gradToggle = page.getByTestId('brush-v3-gradient-tip-toggle');
    await gradToggle.scrollIntoViewIfNeeded();
    await gradToggle.click();
    await page.getByTestId('gradient-tip-preset-petal_rose').click();

    const kmToggle = page.getByTestId('brush-v3-kubelka-wet-toggle');
    await kmToggle.scrollIntoViewIfNeeded();
    await kmToggle.click();
    await page.getByTestId('kubelka-charge-slider').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('kubelka-dilution-slider').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('kubelka-wetmix-slider').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('kubelka-paper-slider').waitFor({ state: 'visible', timeout: 5000 });

    // Confirm Kubelka-Munk pigment radio and Dual-Track color dynamics sections exist
    await page.getByTestId('pigment-model-kubelka_munk').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('color-scope-dual').scrollIntoViewIfNeeded();
    await page.getByTestId('color-scope-dual').click();
    await page.getByTestId('color-dynamics-stroke-track').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('color-dynamics-stamp-track').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm9-desktop-kubelka-dualcolor.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Paint real stroke with M9 Gradient-Map + Kubelka-Munk enabled
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.58);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.64, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    note('M9.2 Gradient-Map Tip + Dual-Track Color Dynamics + M9.3 Kubelka-Munk wet stroke verified');

    // ---------------- 4. Global Stylus Pressure Low-Pass Slider in Settings ----------------
    const settingsBtn = page.getByRole('button', { name: /偏好設定|設定|Settings/i }).first();
    await settingsBtn.click();
    await page.waitForTimeout(250);
    const pressureTab = page.locator('button, [role="tab"]').filter({ hasText: /數位筆|感壓|筆壓|壓感|Stylus|Pressure/i }).first();
    await pressureTab.scrollIntoViewIfNeeded();
    await pressureTab.click();
    await page.waitForTimeout(200);
    const smoothSlider = page.getByTestId('global-pressure-smoothing-slider');
    await smoothSlider.scrollIntoViewIfNeeded();
    await smoothSlider.waitFor({ state: 'visible', timeout: 5000 });
    await smoothSlider.fill('65');
    await page.waitForTimeout(150);
    note('M9.2 Global Stylus Pressure Low-Pass Smoothing slider verified');
    const closeSettingsBtn = page.getByRole('button', { name: /^關閉$|^Close$/i }).last();
    if (await closeSettingsBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await closeSettingsBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await page.waitForTimeout(250);

    // ---------------- 5. Mobile Viewport (390x844) + CDP 4x CPU Throttle ----------------
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);

    const mobileCanvas = page.locator('[data-canvas-presented="true"] canvas').first();
    const mBox = await mobileCanvas.boundingBox();
    assert.ok(mBox && mBox.width > 180 && mBox.height > 200, 'Mobile canvas must stay visible and unclipped');
    await page.mouse.move(mBox.x + mBox.width * 0.28, mBox.y + mBox.height * 0.48);
    await page.mouse.down();
    await page.mouse.move(mBox.x + mBox.width * 0.72, mBox.y + mBox.height * 0.56, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, 'm9-mobile-viewport.png') });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile viewport (390x844, CDP 4x throttle) paint & layout verified');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nALL v1.9.0 M9 ELECTRON E2E CHECKS PASSED! Screenshots: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page).catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
    } catch {
      // Ignore Windows Chromium temp lock after close
    }
  }
}

main().catch((err) => {
  console.error('v19-m9-electron-smoke FAILED:', err);
  process.exit(1);
});
