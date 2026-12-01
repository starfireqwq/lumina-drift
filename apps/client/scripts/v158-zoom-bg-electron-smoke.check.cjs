/**
 * Isolated Electron Regression Smoke Test for v1.5.8 Phase 1.1:
 * Verifies that on a 4096x4096 10-layer canvas with SandwichCacheController & MipmapView active,
 * zooming across 30% <-> 75% <-> 100% <-> 200% <-> 35% and settling for 400ms NEVER causes
 * the white paper background to flash or disappear.
 *
 * Strictly isolated APPDATA / LOCALAPPDATA / --user-data-dir / PORT=0.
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
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    } else {
      child.kill('SIGKILL');
    }
  }
}

async function launchIsolatedElectron(tempRoot) {
  const userDataDir = path.join(tempRoot, 'zoom-bg-profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const launcher = path.join(userDataDir, 'launcher.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain } = require('electron');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    const loadFile = BrowserWindow.prototype.loadFile;
    const ready = new Promise((resolve) => { globalThis.__startRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      await this.loadURL('data:text/html,<title>Zoom BG Verify</title>');
      await ready;
      await loadFile.apply(this, args);
    };
    require(${JSON.stringify(mainJs)});
    for (const ch of ['atelier:start-server', 'atelier:start-tunnel']) ipcMain.removeHandler(ch);
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `);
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
  });
  await app.evaluate(() => globalThis.__startRenderer());
  await page.waitForURL(url, { waitUntil: 'domcontentloaded' });
  return { app, page, errors, markEntered: () => { entered = true; } };
}

function samplePaperPixelFromPng(pngBuf, screenX, screenY) {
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v158-zoom-bg-'));
  let app;
  try {
    const session = await launchIsolatedElectron(tempRoot);
    app = session.app;
    const { page, errors, markEntered } = session;

    // Enter solo 4096x4096 canvas
    await page.getByRole('button', { name: /Solo Offline Drawing/i }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('4096');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('4096');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.viewport), null, { timeout: 15_000 });
    markEntered();
    await sleep(400);

    // Add 9 extra layers (total 10 layers) and select middle layer #5 to engage SandwichCacheController
    const addLayerBtn = page.getByRole('button', { name: 'New Raster Layer', exact: true });
    for (let i = 0; i < 9; i++) {
      await addLayerBtn.click();
      await sleep(70);
    }

    const setupInfo = await page.evaluate(() => {
      const lm = window.__debugPixi.layerManager;
      const models = lm.getLayerModels ? lm.getLayerModels() : Array.from(lm.layersMap?.values?.() || []).map((v) => v.model);
      const count = models.length;
      if (count >= 6 && lm.setActiveLayer) {
        lm.setActiveLayer(models[Math.floor(count / 2)].id);
      }
      return { layerCount: count, bgRenderable: lm.backgroundGraphic?.renderable, bgVisible: lm.backgroundGraphic?.visible };
    });
    assert.ok(setupInfo.layerCount >= 10, `expected >= 10 layers, got ${setupInfo.layerCount}`);
    assert.equal(setupInfo.bgRenderable, true, 'backgroundGraphic initially renderable');

    // Paint a small stroke near top-left so below/active tiles exist and SandwichCache/Mipmap engage
    const canvasRect = await page.evaluate(() => {
      const r = window.__debugPixi.app?.canvas?.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    const sx = canvasRect.left + canvasRect.width * 0.35;
    const sy = canvasRect.top + canvasRect.height * 0.35;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 50, sy + 20, { steps: 6 });
    await page.mouse.up();
    await sleep(250);

    // Zoom through multiple scales and settle each time so SandwichCache & sharp Mipmap rebuilds execute
    const scales = [0.3, 0.75, 1.0, 2.0, 0.35, 0.85, 0.25];
    let maxRebuilds = 0;

    for (const scale of scales) {
      const targetPoint = await page.evaluate((targetScale) => {
        const dbg = window.__debugPixi;
        const vp = dbg.viewport;
        const canvasEl = dbg.app?.canvas;
        const rect = canvasEl.getBoundingClientRect();
        vp.setState({ zoom: targetScale, rotation: 0, mirrorX: false, mirrorY: false });
        vp.panToCanvasPoint(2048, 2048, rect.width, rect.height);
        const pt = vp.canvasToScreen(2048, 2048);
        return {
          screenX: rect.left + pt.x,
          screenY: rect.top + pt.y,
        };
      }, scale);

      // Check immediately and after settle (when SandwichCache & sharp mips fire)
      for (const phase of ['immediate', 'settled']) {
        if (phase === 'settled') await sleep(420);
        else await sleep(60);

        const state = await page.evaluate(() => {
          const lm = window.__debugPixi.layerManager;
          window.__debugPixi.app?.renderer?.render(window.__debugPixi.app.stage);
          const stats = lm.getStackCacheStats?.() || {};
          return {
            bgRenderable: lm.backgroundGraphic?.renderable,
            bgVisible: lm.backgroundGraphic?.visible,
            rebuilds: stats?.rebuilds ?? 0,
            active: Boolean(stats?.active),
          };
        });
        assert.equal(state.bgRenderable, true, `backgroundGraphic.renderable must stay true at scale=${scale} (${phase})`);
        assert.equal(state.bgVisible, true, `backgroundGraphic.visible must stay true at scale=${scale} (${phase})`);
        if (state.rebuilds > maxRebuilds) maxRebuilds = state.rebuilds;

        const shot = await page.screenshot({ type: 'png' });
        const px = samplePaperPixelFromPng(shot, targetPoint.screenX, targetPoint.screenY);
        assert.ok(
          px.r >= 235 && px.g >= 235 && px.b >= 235,
          `White paper disappeared at scale=${scale} (${phase})! Sampled RGBA=(${px.r},${px.g},${px.b},${px.a}) at (${Math.round(targetPoint.screenX)},${Math.round(targetPoint.screenY)})`
        );
      }
    }

    assert.ok(maxRebuilds > 0, `Expected SandwichCacheController rebuilds > 0 to verify cache path, got ${maxRebuilds}`);
    assert.equal(errors.length, 0, `Unexpected console/page errors:\n${errors.join('\n')}`);
    console.log(`✓ v158 zoom-bg electron smoke passed (4096x4096, 10 layers, ${scales.length} zoom levels, stackCache rebuilds=${maxRebuilds})`);
  } finally {
    await closeElectron(app);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // ignore transient Windows file lock on temp profile cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
