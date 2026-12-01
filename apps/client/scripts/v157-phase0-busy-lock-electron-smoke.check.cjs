// Run against a built desktop app: node apps/client/scripts/v157-phase0-busy-lock-electron-smoke.check.cjs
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

    // Never touch the host port 3000 server.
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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase0BusyLockRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 0 BusyLock Smoke</title>');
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

async function drawCanvasStroke(page, x1, x2, y) {
  await page.evaluate(async ({ x1, x2, y }) => {
    const { app, viewport } = window.__debugPixi;
    const container = document.querySelector('.atelier-canvas-viewport');
    const rect = app.canvas.getBoundingClientRect();
    const toClient = (cx, cy) => {
      const p = viewport.canvasToScreen(cx, cy);
      return { x: rect.left + p.x, y: rect.top + p.y };
    };
    const dispatch = (type, cx, button, buttons) => {
      const pt = toClient(cx, y);
      container.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 41,
        pointerType: 'pen',
        isPrimary: true,
        button,
        buttons,
        pressure: buttons ? 0.8 : 0,
        clientX: pt.x,
        clientY: pt.y,
      }));
    };
    dispatch('pointerdown', x1, 0, 1);
    for (let step = 1; step <= 12; step++) {
      dispatch('pointermove', x1 + ((x2 - x1) * step) / 12, -1, 1);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    dispatch('pointerup', x2, 0, 0);
  }, { x1, x2, y });
}

async function readNonZeroAlpha({ layerId, rect }) {
  const [rgba] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
  if (rgba.length !== rect.w * rect.h * 4) throw new Error('Incomplete pixel readback');
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 0) count++;
  }
  return count;
}

async function waitForDrawnPixels(page, layerId, rect, above = 20) {
  const handle = await page.waitForFunction(
    async ({ layerId, rect, above }) => {
      const [rgba] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
      let count = 0;
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] > 0) count++;
      }
      return count > above ? count : false;
    },
    { layerId, rect, above },
    { polling: 100, timeout: 10_000 },
  );
  const count = await handle.jsonValue();
  await handle.dispose();
  return count;
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) {
    assert.ok(fs.existsSync(file), `Missing smoke test build output: ${file}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v157-phase0-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;

  try {
    const launcher = writeLauncher(userDataDir);
    const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') {
      args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    }
    args.push(launcher, `--user-data-dir=${userDataDir}`);

    electronApp = await electron.launch({
      executablePath: electronExe,
      args,
      env,
      artifactsDir: userDataDir,
      timeout: 25_000,
    });

    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);

    await electronApp.evaluate(() => globalThis.startPhase0BusyLockRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1024');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('1024');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected && window.__debugBusyLock));

    // Wait for initial canvas-switch lock to settle and unlock
    await page.waitForFunction(() => !window.__debugBusyLock.isLocked(), { timeout: 10_000 });

    // 1. Baseline stroke in region A so we can verify Ctrl+Z is blocked during lock
    const paintLayerId = await page.evaluate(() => {
      const layer = window.__debugPixi.layerManager.getLayers().map((l) => l.model).find((l) => l.layerType === 'raster');
      return layer?.id ?? null;
    });
    assert.ok(paintLayerId, 'Expected an initial editable raster layer');

    const regionA = { x: 260, y: 360, w: 320, h: 80 };
    const regionB = { x: 260, y: 540, w: 320, h: 80 };

    await drawCanvasStroke(page, 300, 520, 400);
    const baselinePixelsA = await waitForDrawnPixels(page, paintLayerId, regionA, 20);
    const baselinePixelsB = await page.evaluate(readNonZeroAlpha, { layerId: paintLayerId, rect: regionB });
    assert.equal(baselinePixelsB, 0, 'Region B must start completely blank');

    const initialLayerCount = await page.evaluate(() => window.__debugPixi.layerManager.getLayers().length);
    const initialViewport = await page.evaluate(() => window.__debugPixi.viewport.getState());

    // 2. Engage CanvasBusyLock (image-import @ 68%) and bombard canvas, shortcuts, layer panel, wheel, right-click
    await page.evaluate(() => {
      window.__smokeBusyHandle = window.__debugBusyLock.acquire({
        reason: 'image-import',
        messageKey: 'imageImport',
        progress: 68,
        detail: 'smoke-sample.png',
        timeoutMs: 30_000,
      });
    });

    const overlay = page.getByTestId('canvas-busy-overlay');
    await overlay.waitFor({ state: 'visible' });
    assert.equal(await overlay.getAttribute('data-busy-reason'), 'image-import');
    assert.equal(await overlay.getAttribute('data-busy-progress'), '68');
    const stageText = await page.getByTestId('canvas-busy-stage').innerText();
    assert.match(stageText, /68%/, 'Overlay stage text must show progress percentage');

    // Verify layer panel and navbar reflect busy-locked state
    assert.equal(await page.locator('header[data-busy-locked="true"]').count(), 1, 'TopNavbar must mark data-busy-locked');
    assert.ok(await page.locator('[data-busy-locked="true"]').count() >= 2, 'Panels must mark data-busy-locked');
    assert.equal(await page.getByTestId('layer-add-raster').isDisabled(), true, 'Add raster layer button must be disabled during lock');

    // Attempt pointer stroke directly on canvas viewport + real mouse drag + right click + wheel
    await drawCanvasStroke(page, 300, 520, 580);
    const box = await page.locator('.atelier-canvas-viewport').boundingBox();
    assert.ok(box, 'Canvas viewport box expected');
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 6 });
    await page.mouse.up();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5, { button: 'right' });
    await page.mouse.wheel(0, -240);

    // Attempt forbidden shortcuts: Ctrl+Z, Ctrl+Y, Ctrl+S, Space, B, E
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyY');
    await page.keyboard.press('Control+KeyS');
    await page.keyboard.press('Space');
    await page.keyboard.press('KeyB');
    await page.keyboard.press('KeyE');

    // Attempt programmatic click on add-layer button
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="layer-add-raster"]');
      btn?.click();
    });

    await page.waitForTimeout(250);

    // Assert ZERO unintended mutations while locked
    const duringPixelsA = await page.evaluate(readNonZeroAlpha, { layerId: paintLayerId, rect: regionA });
    const duringPixelsB = await page.evaluate(readNonZeroAlpha, { layerId: paintLayerId, rect: regionB });
    const duringLayerCount = await page.evaluate(() => window.__debugPixi.layerManager.getLayers().length);
    const duringViewport = await page.evaluate(() => window.__debugPixi.viewport.getState());

    assert.equal(duringPixelsA, baselinePixelsA, 'Ctrl+Z during busy lock must NOT undo existing strokes');
    assert.equal(duringPixelsB, 0, 'Pointer strokes during busy lock must write 0 pixels');
    assert.equal(duringLayerCount, initialLayerCount, 'Layer panel interactions during busy lock must NOT change layer count');
    assert.equal(duringViewport.scale, initialViewport.scale, 'Wheel zoom during busy lock must NOT alter viewport scale');

    // 3. Release lock and verify fast unlock (< 100ms) + immediate editing recovery
    const unlockElapsedMs = await page.evaluate(async () => {
      const t0 = performance.now();
      window.__smokeBusyHandle.release();
      delete window.__smokeBusyHandle;
      return new Promise((resolve, reject) => {
        const check = () => {
          const el = document.querySelector('[data-testid="canvas-busy-overlay"]');
          if (!el && !window.__debugBusyLock.isLocked()) {
            resolve(performance.now() - t0);
            return;
          }
          if (performance.now() - t0 > 500) {
            reject(new Error('Overlay did not unlock within 500ms'));
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
    });
    assert.ok(unlockElapsedMs < 100, `Expected unlock within 100ms, got ${unlockElapsedMs.toFixed(1)}ms`);

    // Stroke in region B now works immediately
    await drawCanvasStroke(page, 300, 520, 580);
    const afterPixelsB = await waitForDrawnPixels(page, paintLayerId, regionB, 20);
    assert.ok(afterPixelsB > 20, 'Drawing must recover immediately after lock release');

    // Add raster layer now works, and Ctrl+Z undoes it
    await page.getByTestId('layer-add-raster').click();
    await page.waitForFunction(
      (expected) => window.__debugPixi.layerManager.getLayers().length === expected,
      initialLayerCount + 1,
    );
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+KeyZ');
    await page.waitForFunction(
      (expected) => window.__debugPixi.layerManager.getLayers().length === expected,
      initialLayerCount,
    );

    // 4. Verify timeout escape hatch (retry + cancel)
    await page.evaluate(() => {
      window.__smokeEscape = { retries: 0, cancels: 0 };
      window.__debugBusyLock.acquire({
        reason: 'room-hydrate',
        messageKey: 'roomHydrate',
        progress: 45,
        detail: 'Room Sync Test',
        timeoutMs: 120,
        onRetry: () => { window.__smokeEscape.retries += 1; },
        onCancel: () => { window.__smokeEscape.cancels += 1; },
      });
    });

    await page.getByTestId('canvas-busy-timeout-banner').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByTestId('canvas-busy-retry').click();
    assert.equal(await page.evaluate(() => window.__smokeEscape.retries), 1, 'Retry button must invoke onRetry');

    await page.getByTestId('canvas-busy-timeout-banner').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByTestId('canvas-busy-cancel').click();
    await overlay.waitFor({ state: 'hidden', timeout: 3_000 });
    assert.equal(await page.evaluate(() => window.__smokeEscape.cancels), 1, 'Cancel button must invoke onCancel');
    assert.equal(await page.evaluate(() => window.__debugBusyLock.isLocked()), false, 'Cancel must release busy lock');

    // 5. Real image import flow triggers image-import lock and cleanly unlocks with a new layer
    const importObserved = await page.evaluate(async () => {
      const seenReasons = [];
      const unsub = window.__debugBusyLock.subscribe(() => {
        const snap = window.__debugBusyLock.getSnapshot();
        if (snap.primary) seenReasons.push(snap.primary.reason);
      });
      const c = document.createElement('canvas');
      c.width = 48;
      c.height = 48;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(0, 0, 48, 48);
      const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
      const file = new File([blob], 'busy-lock-import.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const viewportEl = document.querySelector('.atelier-canvas-viewport')?.parentElement;
      viewportEl.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (
          window.__debugPixi.layerManager.getLayers().some((l) => l.model.name === 'busy-lock-import') &&
          !window.__debugBusyLock.isLocked()
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      unsub();
      return {
        seenReasons,
        lockedAfter: window.__debugBusyLock.isLocked(),
        hasImportedLayer: window.__debugPixi.layerManager.getLayers().some((l) => l.model.name === 'busy-lock-import'),
      };
    });
    assert.ok(importObserved.seenReasons.includes('image-import'), `Expected image-import lock during drop, got ${JSON.stringify(importObserved.seenReasons)}`);
    assert.equal(importObserved.lockedAfter, false, 'Busy lock must unlock after real image import completes');
    assert.equal(importObserved.hasImportedLayer, true, 'Dropped image must create its new layer');

    assert.equal(consoleErrors.length, 0, `Renderer console errors:\n${consoleErrors.join('\n')}`);
    assert.equal(pageErrors.length, 0, `Uncaught renderer errors:\n${pageErrors.join('\n')}`);
    console.log(`v1.5.7 Phase 0 Electron smoke passed (unlock=${unlockElapsedMs.toFixed(1)}ms, 0 false strokes/layers/undos, timeout retry+cancel ok, real image import lock ok, 0 console/page errors).`);
  } catch (err) {
    console.error('[v1.5.7 Phase 0 Smoke Diagnostics]', { consoleErrors, pageErrors });
    throw err;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
