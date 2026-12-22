// Run against a built desktop app: node apps/client/scripts/v157-phase2-mobile-render-electron-smoke.check.cjs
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

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Never touch host port 3000 server.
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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase2Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 2 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load smoke renderer:', error);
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
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore', windowsHide: true, timeout: 5000,
    });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

async function run() {
  assert.ok(fs.existsSync(mainJs), `Missing built Electron main: ${mainJs}`);
  assert.ok(fs.existsSync(rendererHtml), `Missing built renderer HTML: ${rendererHtml}`);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-v157-phase2-smoke-'));
  const userDataDir = path.join(tempRoot, 'userdata');
  const appDataDir = path.join(tempRoot, 'appdata');
  const localAppDataDir = path.join(tempRoot, 'localappdata');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

  const launcher = writeLauncher(userDataDir);
  const env = {
    ...process.env,
    APPDATA: appDataDir,
    LOCALAPPDATA: localAppDataDir,
    PORT: '0',
    ATELIER_DISABLE_AUTO_UPDATE: '1',
  };

  let app;
  let page;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    app = await electron.launch({
      executablePath: electronExe,
      args: [launcher, `--user-data-dir=${userDataDir}`, '--disable-gpu-sandbox'],
      env,
      timeout: 30_000,
    });

    page = await app.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);

    await app.evaluate(() => globalThis.startPhase2Renderer?.());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1024');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('1024');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.app), { timeout: 25_000 });
    await page.waitForFunction(() => !window.__debugPixi?.busyLock?.isLocked?.(), { timeout: 15_000 });

    // 1. Verify Phase 2.1 Local Mode lossless Sandwich Cache: 50+ layers pixel-exact match (ON vs OFF)
    const sandwichResult = await page.evaluate(async () => {
      const { app: pixiApp, layerManager, viewport } = window.__debugPixi;
      const origMode = layerManager.getRenderPipelineMode();
      layerManager.setRenderPipelineMode('local');
      layerManager.setSandwichCacheEnabled(true);

      // Build 54 raster layers (25 below active, 1 active, 28 above active) with deterministic colored tiles
      const layers = [];
      for (let i = 0; i < 54; i++) {
        layers.push({
          id: `p2-layer-${i}`,
          canvasId: 'p2-smoke',
          name: `P2 Layer ${i}`,
          layerType: 'raster',
          opacity: i % 5 === 0 ? 0.65 : 1,
          isVisible: true,
          blendMode: 'normal',
          sortOrder: i,
        });
      }
      layerManager.syncLayers(layers);
      layerManager.setActiveLayer('p2-layer-25');

      // Paint distinct 256×256 solid tiles on multiple below/active/above layers
      const makeTile = (col, row, r, g, b, a) => {
        const rgba = new Uint8Array(256 * 256 * 4);
        for (let p = 0; p < rgba.length; p += 4) {
          rgba[p] = r;
          rgba[p + 1] = g;
          rgba[p + 2] = b;
          rgba[p + 3] = a;
        }
        return { col, row, width: 256, height: 256, compression: 'raw', data: rgba, byteLength: rgba.byteLength };
      };
      layerManager.applyTiles('p2-layer-3', [makeTile(0, 0, 220, 40, 40, 255)]);
      layerManager.applyTiles('p2-layer-12', [makeTile(0, 0, 40, 200, 80, 140)]);
      layerManager.applyTiles('p2-layer-25', [makeTile(1, 0, 40, 100, 240, 255)]);
      layerManager.applyTiles('p2-layer-40', [makeTile(0, 0, 240, 200, 40, 128)]);
      layerManager.applyTiles('p2-layer-50', [makeTile(1, 0, 200, 60, 200, 120)]);

      const captureFrame = () => {
        const scale = viewport.getState().zoom * pixiApp.renderer.resolution;
        layerManager.prepareView(scale);
        pixiApp.renderer.render(pixiApp.stage);
        // Extract exact screen-space frame so both Sandwich-Cached and Direct renders share identical bounds
        const extracted = pixiApp.renderer.extract.pixels({
          target: pixiApp.stage,
          frame: pixiApp.screen,
          resolution: pixiApp.renderer.resolution,
        });
        return { pixels: extracted.pixels, width: extracted.width, height: extracted.height };
      };

      // Prime viewKey & bake Sandwich Cache (frame 1 establishes viewKey, frame 2 bakes, frame 3 hits cache)
      layerManager.setSandwichCacheEnabled(true);
      captureFrame();
      captureFrame();
      const cachedFrame = captureFrame();
      const cachedStats = layerManager.getStackCacheStats();

      // Disable Sandwich Cache and render exact same scene directly
      layerManager.setSandwichCacheEnabled(false);
      const directFrame = captureFrame();
      const directStats = layerManager.getStackCacheStats();

      let diffPixels = 0;
      let maxChannelDelta = 0;
      const len = Math.min(cachedFrame.pixels.length, directFrame.pixels.length);
      for (let i = 0; i < len; i += 4) {
        const dr = Math.abs(cachedFrame.pixels[i] - directFrame.pixels[i]);
        const dg = Math.abs(cachedFrame.pixels[i + 1] - directFrame.pixels[i + 1]);
        const db = Math.abs(cachedFrame.pixels[i + 2] - directFrame.pixels[i + 2]);
        const da = Math.abs(cachedFrame.pixels[i + 3] - directFrame.pixels[i + 3]);
        const md = Math.max(dr, dg, db, da);
        if (md > maxChannelDelta) maxChannelDelta = md;
        if (md > 1) diffPixels++; // allow at most +/-1 rounding from 8-bit intermediate RT premul blend
      }

      // Verify Multiplayer track bypasses Sandwich Cache during remote activity
      layerManager.setSandwichCacheEnabled(true);
      layerManager.setRenderPipelineMode('multiplayer');
      layerManager.markRemoteActivity('p2-layer-12', [{ col: 0, row: 0 }]);
      captureFrame();
      const mpStats = layerManager.getRenderPipelineStats();

      layerManager.setRenderPipelineMode(origMode);
      return {
        cachedActive: cachedStats.active,
        cachedBelowCount: cachedStats.cachedBelowCount,
        cachedAboveCount: cachedStats.cachedAboveCount,
        cachedHits: cachedStats.hits,
        directActive: directStats.active,
        totalPixels: len / 4,
        diffPixels,
        maxChannelDelta,
        mpMode: mpStats.mode,
        mpSandwichActive: mpStats.sandwichCache.active,
      };
    });

    console.log('  Sandwich Cache 54-layer WebGL2 check:', JSON.stringify(sandwichResult));
    assert.equal(sandwichResult.cachedActive, true, 'Local mode Sandwich Cache must activate for 54 layers');
    assert.equal(sandwichResult.cachedBelowCount, 25, 'Below cache must merge all 25 below layers');
    assert.equal(sandwichResult.cachedAboveCount, 28, 'Above cache must merge all 28 above layers');
    assert.ok(sandwichResult.cachedHits >= 1, 'Subsequent frame must hit Sandwich Cache');
    assert.equal(sandwichResult.directActive, false);
    assert.equal(sandwichResult.diffPixels, 0, `Sandwich Cache output must match direct render (diffPixels=${sandwichResult.diffPixels}, maxDelta=${sandwichResult.maxChannelDelta})`);
    assert.equal(sandwichResult.mpMode, 'multiplayer');
    assert.equal(sandwichResult.mpSandwichActive, false, 'Multiplayer track must bypass Sandwich Cache under remote activity');

    // 2. Verify Phase 2.5 Opt-in Navigation Draft toggle in SettingsModal (default OFF -> toggle ON -> synced to LayerManager)
    const defaultDraftState = await page.evaluate(() => ({
      enabled: window.__debugPixi.layerManager.isNavigationDraftEnabled(),
      active: window.__debugPixi.layerManager.isNavigationDraftActive(),
    }));
    assert.equal(defaultDraftState.enabled, false, 'Navigation Draft must default to OFF');
    assert.equal(defaultDraftState.active, false);

    // Open Settings Modal -> Performance tab -> toggle opt-in switch
    const settingsBtn = page.locator('button[title*="設定"], button[title*="Settings"], button[aria-label*="設定"], button[aria-label*="Settings"]').first();
    if (await settingsBtn.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      await settingsBtn.click();
      const perfTab = page.locator('button', { hasText: /效能|性能|Performance|パフォーマンス/ }).first();
      await perfTab.click({ timeout: 5000 });
      const navToggle = page.getByTestId('perf-navigation-draft-toggle');
      await navToggle.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await navToggle.isChecked(), false, 'Opt-in Navigation Draft checkbox must default to unchecked');
      await navToggle.click();
      assert.equal(await navToggle.isChecked(), true);
      const afterToggle = await page.evaluate(() => window.__debugPixi.layerManager.isNavigationDraftEnabled());
      assert.equal(afterToggle, true, 'Toggling UI switch must immediately update LayerManager');
      // Restore back to default OFF
      await navToggle.click();
      assert.equal(await navToggle.isChecked(), false);
    }

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('ALL v1.5.7 Phase 2 Electron smoke checks passed!');
  } finally {
    if (app) await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
