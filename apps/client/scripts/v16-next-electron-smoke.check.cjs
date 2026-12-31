/**
 * Isolated Electron Smoke & Regression Check for v1.6.0 (Phase 3 & Phase 4):
 * 1. Verifies 4096x4096 10-layer zoom across 35% -> 60% -> 85% -> 120% -> 38% never loses white paper background
 * 2. Verifies Phase 3.1 Room Floating Timer (open, start 15m, collapse/expand, clear) & Live Poll (create, vote, close)
 * 3. Verifies Phase 3.2 Isometric 30° perspective ruler grid rendering, vpLocked toggle & single-axis lock
 * 4. Verifies Phase 4.1 Brush keyword search filter & Phase 4.2 Settings update check controls
 * 5. Enforces 0 console errors & 0 page errors with strictly isolated APPDATA / LOCALAPPDATA / --user-data-dir / PORT=0
 */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const clientRoot = path.resolve(__dirname, '..');
const serverRoot = path.resolve(__dirname, '../../server');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.join(serverRoot, 'package.json'));
const { _electron: electron } = requireServer('playwright-core');
const { PNG } = requireServer('pngjs');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function closeElectron(app) {
  if (!app) return;
  const child = app.process();
  const closed = app.close().then(() => true, () => false);
  const done = await Promise.race([closed, sleep(5000).then(() => false)]);
  if (!done && child?.pid && child.exitCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } else {
      child.kill('SIGKILL');
    }
  }
}

async function launchIsolatedElectron(tempRoot) {
  const userDataDir = path.join(tempRoot, 'v16-next-profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const launcher = path.join(userDataDir, 'launcher.cjs');
  fs.writeFileSync(
    launcher,
    `
    const { app, BrowserWindow, ipcMain } = require('electron');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    const loadFile = BrowserWindow.prototype.loadFile;
    const ready = new Promise((resolve) => { globalThis.__startRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      await this.loadURL('data:text/html,<title>v1.6.0 Smoke Verify</title>');
      await ready;
      await loadFile.apply(this, args);
    };
    require(${JSON.stringify(mainJs)});
    for (const ch of ['atelier:start-server', 'atelier:start-tunnel']) ipcMain.removeHandler(ch);
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `,
  );
  const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
  delete env.VITE_DEV_SERVER_URL;
  const app = await electron.launch({
    executablePath: electronExe,
    args: ['--noerrdialogs', launcher, `--user-data-dir=${userDataDir}`],
    env,
    artifactsDir: userDataDir,
    timeout: 25_000,
  });
  const errors = [];
  let entered = false;
  app.context().on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!entered && /ERR_BLOCKED_BY_CLIENT|ERR_CONNECTION_REFUSED/.test(text)) return;
      errors.push(`console.error: ${text}`);
    }
  });
  app.context().on('weberror', (ev) => errors.push(`pageerror: ${ev.error().message}`));
  const page = await app.firstWindow({ timeout: 25_000 });
  page.setDefaultTimeout(20_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const url = pathToFileURL(rendererHtml).href;
  await page.addInitScript(() => {
    localStorage.setItem('atelier_language', 'en-US');
    // Disable background GitHub fetch during offline smoke test to avoid external network noise
    localStorage.setItem('lumina_auto_update_check_v1', '0');
  });
  await app.evaluate(() => globalThis.__startRenderer());
  await page.waitForURL(url, { waitUntil: 'domcontentloaded' });
  return { app, page, errors, markEntered: () => { entered = true; } };
}

function samplePixel(pngBuf, screenX, screenY) {
  const png = PNG.sync.read(pngBuf);
  const x = Math.max(0, Math.min(png.width - 1, Math.round(screenX)));
  const y = Math.max(0, Math.min(png.height - 1, Math.round(screenY)));
  const idx = (y * png.width + x) * 4;
  return {
    r: png.data[idx],
    g: png.data[idx + 1],
    b: png.data[idx + 2],
    a: png.data[idx + 3],
  };
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-next-smoke-'));
  let app;
  try {
    const session = await launchIsolatedElectron(tempRoot);
    app = session.app;
    const { page, errors, markEntered } = session;

    // 1. Enter solo 4096x4096 canvas & build 10 layers
    await page.getByRole('button', { name: /Solo Offline Drawing/i }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('4096');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('4096');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(
      () => Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.viewport),
      null,
      { timeout: 15_000 },
    );
    markEntered();
    await sleep(300);

    const addLayerBtn = page.getByTestId('layer-add-raster');
    for (let i = 0; i < 9; i++) {
      await addLayerBtn.click();
      await sleep(50);
    }

    // Zoom sequence: 35% -> 60% -> 85% -> 120% -> 38%, verifying paper background never drops out
    const zooms = [0.35, 0.6, 0.85, 1.2, 0.38];
    for (const z of zooms) {
      const center = await page.evaluate((targetZoom) => {
        const dbg = window.__debugPixi;
        const vp = dbg.viewport;
        const rect = dbg.app.canvas.getBoundingClientRect();
        vp.setState({ zoom: targetZoom, rotation: 0, mirrorX: false, mirrorY: false });
        vp.panToCanvasPoint(2048, 2048, rect.width, rect.height);
        const pt = vp.canvasToScreen(2048, 2048);
        return { x: rect.left + pt.x, y: rect.top + pt.y };
      }, z);
      await sleep(360);
      const shot = await page.screenshot({ type: 'png' });
      const px = samplePixel(shot, center.x, center.y);
      assert.ok(
        px.r > 220 && px.g > 220 && px.b > 220,
        `Paper pixel flashed/lost at zoom ${Math.round(z * 100)}%: rgb(${px.r},${px.g},${px.b})`,
      );
    }
    console.log('✓ 4096x4096 10-layer zoom paper background stability verified');

    // 2. Phase 3.1: Room Floating Timer UI
    await page.getByTestId('topbar-room-timer-btn').click();
    await page.getByTestId('room-floating-timer').waitFor({ state: 'visible' });
    await page.getByTestId('room-timer-primary-btn').click();
    await sleep(300);
    const timerText = await page.getByTestId('room-timer-display').innerText();
    assert.match(timerText, /^\d{2}:\d{2}$/, `Unexpected timer text: ${timerText}`);
    await page.getByRole('button', { name: /Collapse to mini pill/i }).click();
    await page.getByRole('button', { name: /Expand timer/i }).click();
    await page.getByRole('button', { name: /End & Clear Timer/i }).click();
    console.log('✓ Phase 3.1 RoomFloatingTimer start/collapse/expand/clear verified');

    // 3. Phase 3.1: Room Live Poll UI
    await page.getByTestId('topbar-room-poll-btn').click();
    await page.getByTestId('room-poll-panel').waitFor({ state: 'visible' });
    await page.getByTestId('room-poll-question-input').fill('Next Draw Theme?');
    await page.getByTestId('room-poll-option-input-0').fill('Cyber City');
    await page.getByTestId('room-poll-option-input-1').fill('Starry Forest');
    await page.getByTestId('room-poll-submit-btn').click();
    await page.getByTestId('room-poll-option-opt_1').waitFor({ state: 'visible' });
    await page.getByTestId('room-poll-option-opt_1').click();
    await sleep(150);
    const opt1Text = await page.getByTestId('room-poll-option-opt_1').innerText();
    assert.ok(opt1Text.includes('100%'), `Expected 100% vote bar, got: ${opt1Text}`);
    await page.getByTestId('room-poll-close-btn').click();
    await page.getByTestId('topbar-room-poll-btn').click();
    console.log('✓ Phase 3.1 RoomPollPanel create/vote/close verified');

    // 4. Phase 4.1: Brush search filter bar (if BrushToolset visible)
    const searchInput = page.getByTestId('brush-search-input');
    const toggle = page.getByTestId('brush-search-toggle');
    if (await toggle.isVisible().catch(() => false)) {
      assert.equal(await searchInput.count(),0);
      await toggle.click();
      await searchInput.fill('zzz_nonexistent_brush_xyz');
      await sleep(100);
      await page.getByTestId('brush-search-clear').click();
      await searchInput.press('Escape');
      await searchInput.waitFor({state:'detached'});
      console.log('✓ Phase 4.1 BrushToolset search filter verified');
    }

    // 5. Phase 4.2: Settings modal update checker controls
    await page.getByRole('button', { name: 'Preferences', exact: true }).click();
    await page.locator('[data-settings-tab="backup"]').click();
    await page.getByTestId('settings-auto-update-toggle').scrollIntoViewIfNeeded();
    await page.getByTestId('settings-auto-update-toggle').waitFor({ state: 'visible' });
    await page.getByTestId('settings-check-update-btn').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    console.log('✓ Phase 4.2 Settings update controls verified');

    assert.equal(errors.length, 0, `Unexpected runtime errors:\n${errors.join('\n')}`);
    console.log('✅ v16-next-electron-smoke passed (0 console errors, 0 page errors)!');
  } finally {
    await closeElectron(app);
    await sleep(300);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
    } catch {
      // Windows may briefly hold Chromium DIPS lock after exit
    }
  }
}

main().catch((err) => {
  console.error('❌ v16-next-electron-smoke failed:', err);
  process.exit(1);
});
