// Run against a built desktop app: node apps/client/scripts/v16-phase1-perf-workers-electron-smoke.check.cjs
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
const JSZip = requireClient('jszip');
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

    // Keep the app's hard-coded health probe and renderer away from the host Port 3000 server.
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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase1Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 1 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the Phase 1 smoke renderer:', error);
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

function assertNoRendererErrors(consoleErrors, pageErrors) {
  assert.equal(consoleErrors.length, 0, `Renderer console errors:\n${consoleErrors.join('\n')}`);
  assert.equal(pageErrors.length, 0, `Uncaught renderer errors:\n${pageErrors.join('\n')}`);
}

async function startRafMonitor(page) {
  await page.evaluate(() => {
    const state = {
      running: true,
      lastAt: performance.now(),
      maxGapMs: 0,
      frames: 0,
      longFramesOver250Ms: 0,
    };
    window.__phase1Raf = state;
    const step = (now) => {
      if (!state.running) return;
      const gap = now - state.lastAt;
      state.lastAt = now;
      state.frames++;
      if (gap > state.maxGapMs) state.maxGapMs = gap;
      if (gap > 250) state.longFramesOver250Ms++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

async function stopRafMonitor(page) {
  return page.evaluate(() => {
    const state = window.__phase1Raf;
    if (!state) return { frames: 0, maxGapMs: 0, longFramesOver250Ms: 0 };
    state.running = false;
    return {
      frames: state.frames,
      maxGapMs: Math.round(state.maxGapMs),
      longFramesOver250Ms: state.longFramesOver250Ms,
    };
  });
}

async function verifyPerformanceMonitorAndMemoryPressure(page) {
  const settingsBtn = page.locator('header button[aria-label="Preferences"]');
  await settingsBtn.click();
  await page.getByRole('tab', { name: 'Performance & Memory' }).click();
  await page.getByTestId('settings-performance-tab').waitFor({ state: 'visible' });
  await page.getByTestId('perf-card-vram').waitFor({ state: 'visible' });
  await page.getByTestId('perf-card-undo').waitFor({ state: 'visible' });
  await page.getByTestId('perf-card-storage').waitFor({ state: 'visible' });

  // Enable optional canvas performance status bar
  const barToggle = page.getByTestId('perf-status-bar-toggle');
  if (!(await barToggle.isChecked())) {
    await barToggle.check();
  }

  // Trigger manual memory pressure trim via button
  await page.getByTestId('perf-trim-memory-btn').click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Confirm status bar is rendered on canvas with VRAM, Undo, and Storage readouts
  await page.getByTestId('performance-status-bar').waitFor({ state: 'visible' });
  const vramText = await page.getByTestId('perf-bar-vram').textContent();
  const undoText = await page.getByTestId('perf-bar-undo').textContent();
  const storageText = await page.getByTestId('perf-bar-storage').textContent();
  assert.ok(vramText && vramText.includes('VRAM'), `Expected VRAM indicator, got: ${vramText}`);
  assert.ok(undoText && undoText.includes('Undo'), `Expected Undo indicator, got: ${undoText}`);
  assert.ok(storageText && storageText.includes('Storage'), `Expected Storage indicator, got: ${storageText}`);
}

async function verifyLargeAreaGapFillOn5100x8500(page) {
  // Verify canvas dimensions are 5100x8500 and pick the active top-most raster layer
  const info = await page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    const layers = lm.getLayers().filter((l) => l.model?.isVisible && l.model?.layerType === 'raster');
    layers.sort((a, b) => (b.model?.sortOrder ?? 0) - (a.model?.sortOrder ?? 0));
    const active = layers[0];
    return {
      width: lm.canvasWidth,
      height: lm.canvasHeight,
      layerId: active?.model.id ?? null,
    };
  });
  assert.equal(info.width, 5100);
  assert.equal(info.height, 8500);
  assert.ok(info.layerId, 'Expected a raster layer on 5100x8500 canvas');

  // Paint a closed dark rectangular boundary of 1100x1100 px (> 1024x1024 worker threshold!)
  // at (450, 450) .. (1550, 1550) so Gap Fill Brush ROI strictly covers > 1,048,576 px.
  await page.evaluate(async ({ layerId }) => {
    const lm = window.__debugPixi.layerManager;
    const x0 = 450, y0 = 450, size = 1100, border = 16;
    const horiz = new Uint8Array(size * border * 4);
    for (let i = 0; i < horiz.length; i += 4) {
      horiz[i] = 16; horiz[i + 1] = 16; horiz[i + 2] = 16; horiz[i + 3] = 255;
    }
    const vert = new Uint8Array(border * size * 4);
    for (let i = 0; i < vert.length; i += 4) {
      vert[i] = 16; vert[i + 1] = 16; vert[i + 2] = 16; vert[i + 3] = 255;
    }
    lm.writeRegion(layerId, x0, y0, size, border, horiz);
    lm.writeRegion(layerId, x0, y0 + size - border, size, border, horiz);
    lm.writeRegion(layerId, x0, y0, border, size, vert);
    lm.writeRegion(layerId, x0 + size - border, y0, border, size, vert);
    lm.syncPingPong(layerId);
  }, { layerId: info.layerId });

  // Verify center pixel (1000, 1000) is initially transparent
  const beforeCenterAlpha = await page.evaluate(async ({ layerId }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [{ x: 990, y: 990, w: 20, h: 20 }]);
    let nonZero = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 0) nonZero++;
    return nonZero;
  }, { layerId: info.layerId });
  assert.equal(beforeCenterAlpha, 0, 'Center of enclosed box should start empty');

  // Switch to Fill -> Enclose & Fill -> Gap Fill Brush (paint_unfilled)
  await page.locator('[data-category-id="fill"]').first().click();
  await page.locator('[data-subtool-id="fill_enclose"]').first().click();
  await page.getByRole('radio', { name: /Gap Fill|間隙補塗|间隙补涂|塗り残し補正/ }).first().click();

  // Fit viewport to show the (400..1600, 400..1600) region comfortably and get screen coordinates
  // Stroke spans (430, 430) -> (1000, 1000) -> (1570, 1570) so ROI (> 1140x1140 = 1.3M px > 1024x1024)
  // encompasses the full closed rectangle and offloads to geometry-fill.worker.ts.
  const dragCoords = await page.evaluate(() => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    viewport.setState({ x: rect.width / 2 - 1000 * 0.35, y: rect.height / 2 - 1000 * 0.35, zoom: 0.35, rotation: 0 });
    const start = viewport.canvasToScreen(430, 430);
    const mid = viewport.canvasToScreen(1000, 1000);
    const end = viewport.canvasToScreen(1570, 1570);
    return {
      sx: rect.left + start.x, sy: rect.top + start.y,
      mx: rect.left + mid.x, my: rect.top + mid.y,
      ex: rect.left + end.x, ey: rect.top + end.y,
    };
  });

  await startRafMonitor(page);
  await page.evaluate(async ({ pts }) => {
    const dbg = window.__debugPixi;
    const surface = document.querySelector('.atelier-canvas-viewport') || dbg.app.canvas;
    const rect = dbg.app.canvas.getBoundingClientRect();
    const first = dbg.viewport.canvasToScreen(pts[0][0], pts[0][1]);
    surface.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 41, pointerType: 'mouse', isPrimary: true, button: 0,
      clientX: rect.left + first.x, clientY: rect.top + first.y, buttons: 1, pressure: 0.7,
    }));
    for (let i = 1; i < pts.length; i++) {
      const sc = dbg.viewport.canvasToScreen(pts[i][0], pts[i][1]);
      surface.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: 41, pointerType: 'mouse', isPrimary: true, button: -1,
        clientX: rect.left + sc.x, clientY: rect.top + sc.y, buttons: 1, pressure: 0.7,
      }));
      await new Promise((r) => setTimeout(r, 15));
    }
    const last = dbg.viewport.canvasToScreen(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    surface.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, pointerId: 41, pointerType: 'mouse', isPrimary: true, button: 0,
      clientX: rect.left + last.x, clientY: rect.top + last.y, buttons: 0, pressure: 0,
    }));
  }, {
    pts: [
      [430, 430],
      [600, 600],
      [800, 800],
      [1000, 1000],
      [1200, 1200],
      [1400, 1400],
      [1570, 1570],
    ],
  });

  // Wait for worker-offloaded gap fill commit to fill the center of the 1100x1100 box
  const deadline = Date.now() + 20_000;
  let filledCount = 0;
  let diag = null;
  while (Date.now() < deadline) {
    diag = await page.evaluate(async ({ layerId }) => {
      const lm = window.__debugPixi.layerManager;
      const undo = window.__debugPixi.undo;
      const layers = lm.getLayers().map((l) => ({ id: l.model.id, name: l.model.name, sortOrder: l.model.sortOrder, ver: l.version }));
      const [px] = await lm.readAsync(layerId, [{ x: 990, y: 990, w: 20, h: 20 }]);
      const [borderPx] = await lm.readAsync(layerId, [{ x: 452, y: 1000, w: 4, h: 4 }]);
      let nonZero = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i] > 0) nonZero++;
      return {
        nonZero,
        borderAlpha: borderPx[3],
        undoCount: undo.getUndoCount(),
        workerStarted: window.__debugPixi.geometryFillWorker?.started ?? -1,
        layers,
      };
    }, { layerId: info.layerId });
    filledCount = diag.nonZero;
    if (filledCount >= 300) break;
    await page.waitForTimeout(100);
  }
  const fillRaf = await stopRafMonitor(page);
  assert.ok(filledCount >= 300, `Expected Gap Fill Brush to fill center of 1100x1100 enclosed box, got ${filledCount}/400 non-zero pixels (diag=${JSON.stringify(diag)})`);
  const fillWorkerStarted = await page.evaluate(() => window.__debugPixi.geometryFillWorker?.started ?? 0);
  assert.ok(fillWorkerStarted >= 1, `Expected geometry-fill.worker to actually run in Electron, got started=${fillWorkerStarted}`);
  // Main thread must stay responsive (no multi-second freeze)
  assert.ok(fillRaf.maxGapMs < 2000, `Gap fill caused excessive main-thread stall: ${fillRaf.maxGapMs}ms`);
  return { layerId: info.layerId, fillRaf, fillWorkerStarted };
}

async function verifyLarge5100x8500SaveAndReopen(electronApp, page, tmpDir) {
  const savePath = path.join(tmpDir, 'large-5100x8500.lumina');
  const reopenPath = path.join(tmpDir, 'reopen-5100x8500.lumina');

  // Stub save dialog & open dialog in Electron main process (distinct reopenPath avoids duplicate-open guard)
  await electronApp.evaluate(({ dialog }, paths) => {
    globalThis.__phase1OrigSave = dialog.showSaveDialog;
    globalThis.__phase1OrigOpen = dialog.showOpenDialog;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.savePath });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.reopenPath] });
  }, { savePath, reopenPath });

  // 1. Save 5100x8500 .lumina via UI Ctrl+S while measuring rAF smoothness
  await startRafMonitor(page);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+KeyS');

  const saveDeadline = Date.now() + 30_000;
  while (Date.now() < saveDeadline) {
    if (fs.existsSync(savePath) && fs.statSync(savePath).size > 512) {
      // Wait briefly to ensure file stream finished flushing
      await page.waitForTimeout(300);
      break;
    }
    await page.waitForTimeout(100);
  }
  const saveRaf = await stopRafMonitor(page);
  assert.ok(fs.existsSync(savePath), `Expected saved .lumina file at ${savePath}`);
  const savedBytes = fs.readFileSync(savePath);
  assert.ok(savedBytes.byteLength > 1024, `Expected non-trivial .lumina file, got ${savedBytes.byteLength} bytes`);

  // Verify the saved archive uses ltiles-v1 streaming tile format (238eacc invariant)
  const zip = await JSZip.loadAsync(savedBytes);
  const metaJson = JSON.parse(await zip.file('project.json').async('string'));
  assert.ok(metaJson.pixelEncoding === 'ltiles-v1' || metaJson.pixelEncoding === 'ltiles-v2');
  assert.equal(metaJson.canvas.width, 5100);
  assert.equal(metaJson.canvas.height, 8500);
  const ltilesEntries = Object.keys(zip.files).filter((name) => name.startsWith('tiles/layer_') && name.endsWith('.ltiles'));
  assert.ok(ltilesEntries.length >= 1, 'Expected at least one tiles/layer_*.ltiles entry in saved archive');
  assert.ok(saveRaf.maxGapMs < 2000, `Large 5100x8500 save caused excessive main-thread stall: ${saveRaf.maxGapMs}ms`);

  // 2. Copy to a fresh path (bypassing duplicate-open guard) and re-open via Ctrl+O while measuring rAF smoothness
  fs.copyFileSync(savePath, reopenPath);
  const beforeCanvasId = await page.evaluate(() => {
    const layers = window.__debugPixi.layerManager.getLayers();
    return layers[0]?.model.canvasId ?? null;
  });

  await startRafMonitor(page);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+KeyO');

  // Wait for newly imported canvas to become active and presented
  await page.waitForFunction(
    (prevId) => {
      const lm = window.__debugPixi?.layerManager;
      if (!lm) return false;
      const layers = lm.getLayers();
      const cid = layers[0]?.model.canvasId ?? null;
      return Boolean(cid && cid !== prevId && lm.canvasWidth === 5100 && lm.canvasHeight === 8500);
    },
    beforeCanvasId,
    { timeout: 30_000 },
  );
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
  const openRaf = await stopRafMonitor(page);

  // Verify filled pixels survived full Worker pack -> disk -> Worker unpack round-trip!
  const restoredPixels = await page.evaluate(async () => {
    const lm = window.__debugPixi.layerManager;
    const rasters = lm.getLayers().filter((l) => l.model?.isVisible && l.model?.layerType === 'raster');
    rasters.sort((a, b) => (b.model?.sortOrder ?? 0) - (a.model?.sortOrder ?? 0));
    let maxNonZero = 0;
    for (const raster of rasters) {
      const [px] = await lm.readAsync(raster.model.id, [{ x: 990, y: 990, w: 20, h: 20 }]);
      let nonZero = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i] > 0) nonZero++;
      if (nonZero > maxNonZero) maxNonZero = nonZero;
    }
    return maxNonZero;
  });
  assert.ok(restoredPixels >= 300, `Expected filled center pixels to survive 5100x8500 save/reopen, got ${restoredPixels}/400`);
  const ioWorkerStarted = await page.evaluate(() => window.__debugPixi.projectIoWorker?.started ?? 0);
  assert.ok(ioWorkerStarted >= 1, `Expected project-io.worker to actually run in Electron, got started=${ioWorkerStarted}`);
  assert.ok(openRaf.maxGapMs < 2000, `Large 5100x8500 open caused excessive main-thread stall: ${openRaf.maxGapMs}ms`);

  await electronApp.evaluate(({ dialog }) => {
    if (globalThis.__phase1OrigSave) dialog.showSaveDialog = globalThis.__phase1OrigSave;
    if (globalThis.__phase1OrigOpen) dialog.showOpenDialog = globalThis.__phase1OrigOpen;
  });

  return { savedBytes: savedBytes.byteLength, saveRaf, openRaf, ioWorkerStarted };
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) {
    assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase1-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;
  let metrics;
  try {
    const launcher = writeLauncher(userDataDir);
    const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') {
      args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    }
    args.push(launcher, `--user-data-dir=${userDataDir}`);
    electronApp = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });

    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await electronApp.evaluate(() => globalThis.startPhase1Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('5100');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('8500');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));

    await verifyPerformanceMonitorAndMemoryPressure(page);
    const { fillRaf } = await verifyLargeAreaGapFillOn5100x8500(page);
    const { savedBytes, saveRaf, openRaf } = await verifyLarge5100x8500SaveAndReopen(electronApp, page, userDataDir);
    metrics = { savedBytes, fillRaf, saveRaf, openRaf };
  } catch (err) {
    console.error('[Phase1 Smoke Diagnostics]', { consoleErrors, pageErrors });
    throw err;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }

  assertNoRendererErrors(consoleErrors, pageErrors);
  console.log(
    `v1.6 Phase 1 passed: 5100x8500 perf monitor, >1024px gap-fill worker (maxGap=${metrics.fillRaf.maxGapMs}ms, frames=${metrics.fillRaf.frames}), .lumina ltiles-v1 save (${metrics.savedBytes}B, maxGap=${metrics.saveRaf.maxGapMs}ms) & reopen (maxGap=${metrics.openRaf.maxGapMs}ms) (0 console errors, 0 page errors).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
