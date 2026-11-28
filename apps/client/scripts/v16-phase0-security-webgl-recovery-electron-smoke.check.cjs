// Run against a built desktop app: node apps/client/scripts/v16-phase0-security-webgl-recovery-electron-smoke.check.cjs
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
const pluginKit = path.join(clientRoot, 'public/plugins/studio-tools.lumina-plugin');

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Keep the app's hard-coded health probe and renderer away from the host server.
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

    // Let Playwright attach the error listeners before any production renderer code runs.
    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startPhase0Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 0 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the smoke renderer:', error);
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
  // This canvas belongs to the smoke session. Let the app flush and close if it prompts.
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

async function verifyCspAndPlugin(page) {
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy" i]').getAttribute('content');
  assert.ok(policy, 'Expected a CSP meta tag with a content attribute');
  const sources = (directive) => policy.split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name === directive)?.slice(1) ?? [];
  assert.ok(sources('script-src').includes("'wasm-unsafe-eval'"), 'CSP must permit WebAssembly compilation');
  assert.doesNotMatch(policy, /(?:^|[\s;])'unsafe-eval'(?=$|[\s;])/, 'CSP must disallow JavaScript eval');
  for (const scheme of ['http:', 'https:', 'ws:', 'wss:']) {
    assert.ok(sources('connect-src').includes(scheme), `CSP connect-src is missing ${scheme}`);
  }

  const pluginMenu = page.locator('header').getByRole('button', { name: 'Plugins', exact: true });
  await pluginMenu.click();
  await page.getByRole('menuitem', { name: /^Manage Plugins/ }).click();
  const manager = page.getByRole('dialog', { name: 'Manage Plugins', exact: true });
  await manager.locator('input[type="file"]').setInputFiles(pluginKit);
  await manager.locator('[data-plugin-api-version="1"]').waitFor();
  await manager.getByRole('button', { name: 'Install Plugin', exact: true }).click();
  await manager.locator('[data-plugin-toggle="lumina.studio-tools"]').click();
  await manager.getByRole('button', { name: 'Close', exact: true }).click();
  await manager.waitFor({ state: 'hidden' });

  await pluginMenu.click();
  await page.getByRole('menuitem', { name: 'New Sketch Layer', exact: true }).click();
  await page.waitForFunction(() =>
    window.__debugPixi.layerManager.getLayers().some((layer) => layer.model.name === 'Plugin Sketch')
  );
}

async function saveProject(page, filePath, bytes) {
  return page.evaluate(({ filePath, bytes }) => window.atelierDesktop.saveLuminaFile({
    defaultName: 'smoke.lumina',
    existingFilePath: filePath,
    onlyExisting: true,
    format: 'lumina',
    data: new Uint8Array(bytes),
  }), { filePath, bytes });
}

async function verifySaveAuthorization(electronApp, page, tmpDir) {
  const unauthorizedPath = path.join(tmpDir, 'unauth-target.lumina');
  const dialogChosenPath = path.join(tmpDir, 'dialog-authorized.lumina');
  await electronApp.evaluate(({ dialog }, target) => {
    const stub = { original: dialog.showSaveDialog, calls: 0 };
    globalThis.phase0SaveDialog = stub;
    dialog.showSaveDialog = async () => {
      stub.calls += 1;
      return { canceled: false, filePath: target };
    };
  }, dialogChosenPath);

  try {
    const zipHeader = [0x50, 0x4b, 0x03, 0x04];
    const first = await saveProject(page, unauthorizedPath, [...zipHeader, 0x14, 0x00]);
    assert.equal(first.saved, true);
    assert.equal(first.filePath, dialogChosenPath);
    assert.equal(await electronApp.evaluate(() => globalThis.phase0SaveDialog.calls), 1);
    assert.equal(fs.existsSync(unauthorizedPath), false, 'The unauthorized file must never be created');
    assert.ok(fs.existsSync(dialogChosenPath), 'Expected a file at the path chosen by the dialog');
    assert.deepEqual(fs.readFileSync(dialogChosenPath).subarray(0, 4), Buffer.from(zipHeader));

    const replacement = [...zipHeader, 0x14, 0x01];
    const second = await saveProject(page, dialogChosenPath, replacement);
    assert.equal(second.saved, true);
    assert.equal(second.filePath, dialogChosenPath);
    assert.equal(await electronApp.evaluate(() => globalThis.phase0SaveDialog.calls), 1,
      'Saving to the newly authorized path must bypass the dialog');
    assert.deepEqual(fs.readFileSync(dialogChosenPath), Buffer.from(replacement));
  } finally {
    await electronApp.evaluate(({ dialog }) => {
      dialog.showSaveDialog = globalThis.phase0SaveDialog.original;
      delete globalThis.phase0SaveDialog;
    });
  }
}

async function selectLayer(page, layerId) {
  await page.locator(`[data-layer-id="${layerId}"]`).click();
  await page.locator(`[data-layer-id="${layerId}"][aria-selected="true"]`).waitFor();
}

async function drawPenStroke(page, { x1, x2, y }) {
  await page.evaluate(async ({ x1, x2, y }) => {
    const { app, viewport } = window.__debugPixi;
    const surface = document.querySelector('.atelier-canvas-viewport');
    const rect = app.canvas.getBoundingClientRect();
    const dispatch = (type, x, button, buttons) => {
      const point = viewport.canvasToScreen(x, y);
      surface.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 31, pointerType: 'pen', isPrimary: true,
        button, buttons, pressure: buttons ? 1 : 0,
        clientX: rect.left + point.x, clientY: rect.top + point.y,
      }));
    };
    dispatch('pointerdown', x1, 0, 1);
    for (let step = 1; step <= 14; step++) {
      dispatch('pointermove', x1 + (x2 - x1) * step / 14, -1, 1);
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
    dispatch('pointerup', x2, 0, 0);
  }, { x1, x2, y });
}

async function readNonZeroAlpha({ layerId, rect, above = -1 }) {
  const [rgba] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
  if (rgba.length !== rect.w * rect.h * 4) throw new Error('Incomplete pixel readback');
  let count = 0;
  for (let index = 3; index < rgba.length; index += 4) {
    if (rgba[index] > 0) count++;
  }
  return count > above ? count : false;
}

async function waitForDrawnPixels(page, layerId, rect, above = 20) {
  const drawn = await page.waitForFunction(readNonZeroAlpha, { layerId, rect, above }, { polling: 100 });
  const count = await drawn.jsonValue();
  await drawn.dispose();
  return count;
}

async function waitForOfflineTile(page, { id, canvasId }) {
  await page.waitForFunction(async ({ id, canvasId }) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('LuminaDrift_OfflineStorage');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const prefix = `${canvasId}\0${id}`;
      return await new Promise((resolve, reject) => {
        const tiles = db.transaction('offline_tiles').objectStore('offline_tiles');
        const key = tiles.getKey(IDBKeyRange.bound(`${prefix}\0`, `${prefix}\u0001`, false, true));
        key.onsuccess = () => resolve(Boolean(key.result));
        key.onerror = () => reject(key.error);
      });
    } finally {
      db.close();
    }
  }, { id, canvasId }, { polling: 100 });
}

async function verifyWebglRecovery(page) {
  const { paintLayer, sketchLayer } = await page.evaluate(() => {
    const layers = window.__debugPixi.layerManager.getLayers().map((layer) => layer.model);
    const sketchLayer = layers.find((layer) => layer.name === 'Plugin Sketch');
    const paintLayer = layers.find((layer) => layer.layerType === 'raster' && layer.id !== sketchLayer?.id && !layer.isLocked);
    return { paintLayer, sketchLayer };
  });
  assert.ok(paintLayer && sketchLayer, 'Expected an editable paint layer and a blank Plugin Sketch layer');
  await selectLayer(page, paintLayer.id);
  await page.evaluate(() => {
    const { app, viewport } = window.__debugPixi;
    const { width, height } = app.canvas.getBoundingClientRect();
    viewport.zoomAt(width / 2, height / 2, 1.2);
    viewport.panBy(23, -17);
  });

  const firstRegion = { x: 630, y: 718, w: 276, h: 40 };
  const secondRegion = { x: 630, y: 787, w: 276, h: 40 };
  const layerId = paintLayer.id;
  assert.equal(await page.evaluate(readNonZeroAlpha, { layerId, rect: firstRegion }), 0);
  await drawPenStroke(page, { x1: 666, x2: 870, y: 738 });
  await waitForOfflineTile(page, paintLayer);
  const beforeNonZero = await waitForDrawnPixels(page, layerId, firstRegion);
  const { beforeRecoveryCount, beforeVp } = await page.evaluate(() => {
    const debug = window.__debugPixi;
    return { beforeRecoveryCount: debug.webglRecoveryCount, beforeVp: debug.viewport.getState() };
  });

  await page.evaluate(() => {
    const canvas = window.__debugPixi.app.canvas;
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const ext = gl?.getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('WEBGL_lose_context is unavailable');
    window.__phase0LoseExt = ext;
    ext.loseContext();
  });
  try {
    await page.locator('[data-webgl-recovery="lost"]').waitFor({ state: 'visible', timeout: 10_000 });
  } catch (err) {
    const diag = await page.evaluate(() => {
      const c = window.__debugPixi?.app?.canvas;
      const gl = c?.getContext('webgl2') || c?.getContext('webgl');
      return {
        recoveryAttr: document.querySelector('[data-webgl-recovery]')?.getAttribute('data-webgl-recovery') ?? null,
        isContextLost: gl?.isContextLost?.() ?? null,
        recoveryCount: window.__debugPixi?.webglRecoveryCount ?? null,
      };
    });
    throw new Error(`${err.message} | lost-diag=${JSON.stringify(diag)}`);
  }
  await page.evaluate(() => {
    window.__phase0LoseExt.restoreContext();
    delete window.__phase0LoseExt;
  });
  try {
    await page.waitForFunction((count) =>
      !document.querySelector('[data-webgl-recovery]') &&
      Boolean(document.querySelector('[data-canvas-presented="true"] canvas')) &&
      (window.__debugPixi?.webglRecoveryCount ?? 0) > count,
    beforeRecoveryCount, { timeout: 15_000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      recoveryAttr: document.querySelector('[data-webgl-recovery]')?.getAttribute('data-webgl-recovery') ?? null,
      presented: Boolean(document.querySelector('[data-canvas-presented="true"]')),
      hasCanvas: Boolean(document.querySelector('[data-canvas-presented="true"] canvas')),
      anyCanvas: Boolean(document.querySelector('canvas')),
      recoveryCount: window.__debugPixi?.webglRecoveryCount ?? null,
      hasDebugPixi: Boolean(window.__debugPixi),
    }));
    throw new Error(`${err.message} | restore-diag=${JSON.stringify(diag)}`);
  }
  await page.waitForTimeout(500);

  const afterNonZero = await page.evaluate(readNonZeroAlpha, { layerId, rect: firstRegion });
  assert.ok(afterNonZero > 20, 'Recovered stroke must still contain pixels');
  assert.equal(afterNonZero, beforeNonZero, 'Recovery must preserve the stroke alpha coverage');
  assert.deepEqual(await page.evaluate(() => window.__debugPixi.viewport.getState()), beforeVp,
    'Recovery must preserve viewport zoom and pan');

  const blankCount = await page.evaluate(readNonZeroAlpha, { layerId, rect: secondRegion });
  assert.equal(blankCount, 0, 'Expected a blank region for the second stroke');
  await drawPenStroke(page, { x1: 666, x2: 870, y: 807 });
  assert.ok(await waitForDrawnPixels(page, layerId, secondRegion, blankCount + 20) > blankCount,
    'The recovered drawing pipeline must commit new pixels');
  return { paintLayerId: layerId, sketchLayerId: sketchLayer.id, firstRegion };
}

async function inspectSelectionRecord(expectedX) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('lumina_clipboard_v1', 1);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    const record = await new Promise((resolve, reject) => {
      const request = db.transaction('clipboard').objectStore('clipboard').get('selection_clipboard');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (record?.id !== 'selection_clipboard' || record.value.x !== expectedX) return null;
    const { width, height, x, y, tiles } = record.value;
    return { width, height, x, y, compressions: tiles.map((tile) => tile.compression) };
  } finally {
    db.close();
  }
}

async function verifySelectionClipboard(page, { paintLayerId, sketchLayerId, firstRegion }) {
  const legacyKey = 'atelier_layer_clipboard';
  const assertNoLegacyClipboard = async () => {
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), legacyKey), null);
  };
  await assertNoLegacyClipboard();

  const size = 1200;
  const origin = { x: 32, y: 48 };
  const saved = await page.evaluate(async ({ size, x, y }) => {
    const clipboardStore = window.__debugPixi.clipboardStore;
    const rgba = new Uint8Array(size * size * 4);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const index = (row * size + col) * 4;
        rgba[index] = col % 256;
        rgba[index + 1] = row % 256;
        rgba[index + 2] = col < size / 2 ? 40 : 200;
        rgba[index + 3] = 255;
      }
    }
    return clipboardStore.saveSelectionClipboard({ width: size, height: size, x, y, rgba });
  }, { size, ...origin });
  assert.deepEqual(saved, { persisted: true, quotaExceeded: false });
  const stored = await page.evaluate(inspectSelectionRecord, origin.x);
  assert.ok(stored?.compressions.length > 0, 'Expected selection tiles in IndexedDB');
  const { compressions, ...bounds } = stored;
  assert.ok(compressions.every((compression) => compression === 'lz4'), 'All selection tiles must use LZ4');
  assert.deepEqual(bounds, { width: size, height: size, ...origin });
  await assertNoLegacyClipboard();

  const restored = await page.evaluate(async ({ size }) => {
    const { clipboardStore } = window.__debugPixi;
    const coldStore = new clipboardStore.constructor();
    const clip = await coldStore.loadSelectionClipboard();
    if (!clip || clip.rgba.length !== size * size * 4) throw new Error('Incomplete IndexedDB clipboard readback');
    const { width, height, x, y, rgba } = clip;
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const index = (row * size + col) * 4;
        if (rgba[index] !== col % 256 || rgba[index + 1] !== row % 256 ||
            rgba[index + 2] !== (col < size / 2 ? 40 : 200) || rgba[index + 3] !== 255) {
          throw new Error(`IndexedDB clipboard pixel differs at (${col}, ${row})`);
        }
      }
    }
    return { width, height, x, y };
  }, { size });
  assert.deepEqual(restored, bounds);

  const selectionStart = 160;
  await selectLayer(page, paintLayerId);
  await page.evaluate(({ start, size }) => {
    const selection = window.__debugPixi.selectionEngine;
    selection.selectRect(start, start, size, size);
    if (!selection.hasSelection()) throw new Error('Could not create the copy selection');
    document.activeElement?.blur();
  }, { start: selectionStart, size });
  await page.keyboard.press('Control+KeyC');
  let copiedRecord = null;
  const copyDeadline = Date.now() + 15_000;
  while (Date.now() < copyDeadline) {
    copiedRecord = await page.evaluate(inspectSelectionRecord, selectionStart);
    if (copiedRecord) break;
    await page.waitForTimeout(100);
  }
  assert.ok(copiedRecord, 'Expected Ctrl+C selection record to be persisted in IndexedDB');
  const { width, height, y } = copiedRecord;
  assert.deepEqual({ width, height, y }, { width: size, height: size, y: selectionStart });

  await selectLayer(page, sketchLayerId);
  const target = { layerId: sketchLayerId, rect: firstRegion };
  assert.equal(await page.evaluate(readNonZeroAlpha, target), 0, 'Expected a blank paste destination');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+KeyV');
  const transformBar = page.locator('[data-transform-overlay="true"]');
  await transformBar.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await transformBar.waitFor({ state: 'hidden' });
  assert.ok(await waitForDrawnPixels(page, sketchLayerId, firstRegion) > 20,
    'Ctrl+V must commit copied pixels to the destination layer');
  await assertNoLegacyClipboard();
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml, pluginKit]) {
    assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase0-smoke-'));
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
    electronApp = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });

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
      // The real copy command still writes to IndexedDB. Keep its optional PNG off the host clipboard.
      if (navigator.clipboard) Object.defineProperty(navigator.clipboard, 'write', { value: async () => {} });
    }, rendererUrl);
    await electronApp.evaluate(() => globalThis.startPhase0Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1536');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('1536');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));

    await verifyCspAndPlugin(page);
    assertNoRendererErrors(consoleErrors, pageErrors);
    await verifySaveAuthorization(electronApp, page, userDataDir);
    const drawing = await verifyWebglRecovery(page);
    await verifySelectionClipboard(page, drawing);
  } catch (err) {
    console.error('[Phase0 Smoke Diagnostics]', { consoleErrors, pageErrors });
    throw err;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }

  assertNoRendererErrors(consoleErrors, pageErrors);
  console.log('v1.6 Phase 0 passed: CSP and QuickJS, save authorization, WebGL recovery, and IndexedDB clipboard (0 console errors, 0 page errors).');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
