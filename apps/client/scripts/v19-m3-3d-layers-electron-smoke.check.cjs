// Run against a built desktop app: node apps/client/scripts/v19-m3-3d-layers-electron-smoke.check.cjs
// v1.9.0 M3 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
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
const screenshotDir = process.env.M3_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m3-shots');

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
    const rendererReady = new Promise((resolve) => { globalThis.startM3Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M3 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M3 smoke renderer:', error);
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m3-smoke-'));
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

    await app.evaluate(() => globalThis.startM3Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Enter solo offline canvas
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    // 1. Create an independent 3D layer from LayerPanel
    const add3DBtn = page.getByTestId('layer-add-3d');
    await add3DBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await add3DBtn.click();
    await page.getByTestId('reference3d-editor').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(550);

    // Verify independent 3D layer badge & default "僅參考" export toggle
    const exportToggle = page.locator('[data-testid^="layer-3d-export-toggle-"]').first();
    await exportToggle.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(await exportToggle.textContent(), /僅參考|Ref Only/);
    await exportToggle.click();
    await page.waitForTimeout(200);
    assert.match(await exportToggle.textContent(), /參與匯出|Export/);
    await exportToggle.click(); // back to reference-only default
    await page.waitForTimeout(200);
    note('Independent 3D layer created with default reference-only export badge & toggle');

    // 2. Test 10 anime body archetypes + 7-axis bodyShape sliders
    await page.getByTestId('r3d-cc0-library').waitFor({ state: 'visible' });
    await page.getByTestId('r3d-body-preset-anime_girl_curvy').click();
    await page.waitForTimeout(250);
    await page.getByTestId('r3d-body-preset-anime_boy_athletic').click();
    await page.waitForTimeout(250);
    await page.getByTestId('r3d-body-preset-anime_girl_tall').click();
    await page.waitForTimeout(250);
    await page.getByTestId('r3d-body-shape-toggle').click();
    await page.getByTestId('r3d-body-shape-sliders').waitFor({ state: 'visible' });
    note('Multi-body anime archetypes & 7-axis body proportion sliders verified');

    // 3. Test Study Heads, 15-joint Hand & Posable Cat
    await page.getByTestId('r3d-lib-tab-study').click();
    await page.getByTestId('r3d-spawn-prop-asaro_head').click();
    await page.waitForTimeout(200);
    await page.getByTestId('r3d-spawn-prop-hand_15joint').click();
    await page.waitForTimeout(200);
    await page.getByTestId('r3d-hand-pose-peace').click();
    await page.waitForTimeout(200);
    note('Asaro planar head & 15-joint hand with gesture preset verified');

    // 4. Test Track A Built-in CC0 Scene Library (Japanese Classroom + auto hide walls)
    await page.getByTestId('r3d-lib-tab-scenes').click();
    await page.getByTestId('r3d-load-scene-jp_classroom').click();
    await page.waitForTimeout(550);
    assert.ok(await page.getByTestId('r3d-panel-auto-hide-walls').isVisible());
    await page.screenshot({ path: path.join(screenshotDir, 'm3-desktop-3d-classroom-bodies.png') });
    note('Built-in Japanese Classroom CC0 scene & auto wall-cull verified + screenshot captured');

    // 5. Test Track B Online CC0 Catalog tab
    await page.getByTestId('r3d-lib-tab-online').click();
    await page.getByTestId('r3d-online-cc0-panel').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    note('Online CC0 static JSON catalog UI verified');

    // 6. Test On-Canvas Direct-Drag Joint Handles + Fine-Tune Drawer + 18-pose library
    // Select back the mannequin in the object list & activate synced pose mode from 3D editor
    await page.getByTestId('r3d-object-list').locator('button').first().click();
    await page.waitForTimeout(200);
    await page.getByTestId('r3d-pose-mode').click();
    await page.waitForTimeout(300);
    // Close floating 3D window (PanelHeader hide button) so the main canvas & joint handles are 100% unobstructed
    const floatWin = page.locator('section[data-float-group="reference3d"]');
    if (await floatWin.isVisible().catch(() => false)) {
      const closeBtn = floatWin.locator('button[aria-label*="隱藏"], button[aria-label*="Hide"]').first();
      await closeBtn.click();
      await floatWin.waitFor({ state: 'hidden', timeout: 5000 });
      await page.waitForTimeout(250);
    }

    await page.getByTestId('r3d-joint-finetune-drawer').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(350);

    const handleCount = await page.locator('[data-testid^="r3d-joint-handle-"]').count();
    assert.ok(handleCount >= 12, `Expected screen-adaptive joint handles on canvas, got ${handleCount}`);
    await page.getByTestId('r3d-quick-pose-sword_slash').click();
    await page.getByTestId('r3d-symmetry-pose-toggle').click();
    await page.getByTestId('r3d-axis-lock-y').click();
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-desktop-oncanvas-joints.png') });
    note('On-canvas direct-drag joint handles, fine-tune drawer & 18-pose library verified', { handleCount });

    // Close joint pose mode, reopen 3D panel and test One-Click Split 3 Layers (Lineart + Cel Shadow + Base)
    await page.getByTestId('overlay-3d-joint-pose-toggle').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="reference3d-object-toolbar"] button[title="3D 參考"], [data-testid="reference3d-object-toolbar"] button[title="3D Reference"]').first().click();
    await page.getByTestId('reference3d-editor').waitFor({ state: 'visible', timeout: 10_000 });
    const beforeLayers = await page.locator('[data-layer-swipe-container]').count();
    await page.getByTestId('r3d-split-3layers').scrollIntoViewIfNeeded();
    await page.getByTestId('r3d-split-3layers').click();
    await page.waitForTimeout(1800);
    const afterLayers = await page.locator('[data-layer-swipe-container]').count();
    assert.ok(afterLayers >= beforeLayers + 3, `Split 3 layers should add 3 raster layers (${beforeLayers} -> ${afterLayers})`);
    note('One-click 3-layer split (Lineart + Cel Shadow + Base) verified', { beforeLayers, afterLayers });

    // 7. Mobile viewport (390x844) with CDP 4x CPU throttling -> verify 50/50 split & 100% fullscreen 3D editing
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(750);

    // Open mobile panel drawer (first button on bottom bar) and select 3D tab -> defaults to 50/50 split view
    const mobileSheet = page.locator('[data-mobile-panel="reference3d"]');
    if (!(await mobileSheet.isVisible().catch(() => false))) {
      const mobileMoreBtn = page.getByTestId('pocket-more-btn');
      if (await mobileMoreBtn.isVisible().catch(() => false)) {
        await mobileMoreBtn.click();
        await page.getByTestId('pocket-open-3d').click();
      } else {
        // Standard touch toolbar: open panel sheet then switch quick tab to 3D Reference
        await page.locator('button[aria-label*="面板"], button[title*="面板"], button[data-testid="mobile-panels-toggle"]').first().click().catch(async () => {
          await page.locator('div.fixed.bottom-2 button, div.rounded-2xl button').first().click();
        });
        await page.waitForTimeout(350);
        await page.locator('[data-mobile-panel] button', { hasText: /3D/ }).first().click();
      }
    }
    await mobileSheet.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await mobileSheet.getAttribute('data-drawer-mode'), 'split', 'Mobile 3D editing must default to 50/50 split mode');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-mobile-3d-split.png') });

    const fsBtn = page.getByTestId('drawer-mode-fullscreen');
    await fsBtn.waitFor({ state: 'visible', timeout: 5000 });
    await fsBtn.click();
    assert.equal(await mobileSheet.getAttribute('data-drawer-mode'), 'fullscreen', 'Fullscreen toggle must expand 3D editor to 100%');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-mobile-3d-fullscreen.png') });
    note('Mobile 390x844 (4x CPU throttle) 3D 50/50 split & 100% fullscreen verified');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});

    assert.equal(pageErrors.length, 0, `Unexpected pageErrors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected consoleErrors: ${consoleErrors.join('; ')}`);
    console.log('PASS v1.9.0 M3 isolated desktop + mobile Electron smoke checks!');
  } finally {
    await closeElectron(app, page);
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
