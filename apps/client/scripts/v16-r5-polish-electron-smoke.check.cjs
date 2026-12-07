// Run against a built desktop app: node apps/client/scripts/v16-r5-polish-electron-smoke.check.cjs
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
const canvasSize = { width: 1200, height: 800 };
const layerRowSelector = '[role="listbox"] [data-layer-id]';
const adjustmentSelector = '[data-tool-window="adjustment-layer"]';
const mousePressureSelector = '[data-setting="mouse-simulated-pressure"]';
const settingsTabs = ['general', 'workspace', 'drawing', 'pressure', 'touch', 'shortcuts', 'backup', 'performance', 'server'];

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const electron = require('electron');
    const { app, BrowserWindow, ipcMain, session } = electron;
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    for (const name of ['userData', 'sessionData', 'documents', 'downloads']) {
      app.setPath(name, ${JSON.stringify(userDataDir)});
    }

    // Intercept both the main process health probe and renderer requests to the host server.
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

    // Hold the real renderer until Playwright installs its error listeners and init script.
    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startBatchRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Batch Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the batch smoke renderer:', error);
        app.exit(1);
      }
    };

    globalThis.__clipWrites = [];
    Object.defineProperty(electron.clipboard, 'write', {
      configurable: true, writable: true, value: async (items) => { globalThis.__clipWrites.push(items); },
    });
    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `);
  return launcher;
}

async function launch(userDataDir) {
  const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
  delete env.VITE_DEV_SERVER_URL;
  const args = ['--noerrdialogs', '--atelier-no-wintab'];
  if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
  args.push(writeLauncher(userDataDir), `--user-data-dir=${userDataDir}`);
  return electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });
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
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

function watchWindow(page, consoleErrors, pageErrors, nativeDialogs, label) {
  page.setDefaultTimeout(15_000);
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${label} console: ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(`${label} pageerror: ${error.message}`));
  page.on('dialog', (dialog) => {
    nativeDialogs.push(`${label} ${dialog.type()}: ${dialog.message()}`);
    void dialog.dismiss().catch(() => {});
  });
}

async function startSoloCanvas(app, page) {
  const rendererUrl = pathToFileURL(rendererHtml).href;
  await page.addInitScript((url) => {
    if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
    localStorage.setItem('atelier_language', 'en-US');
    localStorage.setItem('atelier_session_mode', 'offline');
  }, rendererUrl);
  await app.evaluate(() => globalThis.startBatchRenderer());
  await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
  await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
  await page.getByRole('spinbutton', { name: /^Width/ }).fill(String(canvasSize.width));
  await page.getByRole('spinbutton', { name: /^Height/ }).fill(String(canvasSize.height));
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
  await page.locator(layerRowSelector).first().waitFor({ state: 'visible' });
}

async function popOutLayers(app, page) {
  const tab = page.locator('[data-dock-tab="layers"]').first();
  if (await tab.count()) await tab.click();
  await page.locator('[data-dock-group="layers"] button[title="Dock or float"], [data-dock-leader]:has([data-dock-tab="layers"]) button[title="Dock or float"]').first().click();
  const [popup] = await Promise.all([
    app.waitForEvent('window', { timeout: 15_000 }),
    page.locator('[data-panel-popout-open="layers"]').click(),
  ]);
  await popup.locator('[data-panel-popout="layers"] [data-layer-id]').first().waitFor({ state: 'visible' });
  return popup;
}

async function dockLayers(popup) {
  await Promise.all([
    popup.waitForEvent('close', { timeout: 8000 }),
    popup.locator('[data-popout-dock="layers"]').click(),
  ]);
}

const layerIds = (page) => page.locator(layerRowSelector).evaluateAll((rows) => rows.map((row) => row.dataset.layerId));
const layerRow = (page, id) => page.locator(`${layerRowSelector}[data-layer-id="${id}"]`);
const assertMainEscapeCount = async (page) => {
  assert.equal(await page.evaluate(() => window.__r5MainEscCount), 0, 'panel Escape must stay in the panel window');
};

async function addRasterLayer(page) {
  const before = await layerIds(page);
  await page.getByTestId('layer-add-raster').click();
  const selected = `${layerRowSelector}[aria-selected="true"]`;
  const created = await page.waitForFunction(({ selected, before }) => {
    const id = document.querySelector(selected)?.dataset.layerId;
    return id && !before.includes(id) && window.__debugPixi.layerManager.getLayerItem(id) ? id : null;
  }, { selected, before });
  return created.jsonValue();
}

async function waitForAdjustmentInViewport(page) {
  const editor = page.locator(adjustmentSelector);
  await editor.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForFunction((selector) => {
    const bounds = document.querySelector(selector)?.getBoundingClientRect();
    return bounds && bounds.width > 0 && bounds.height > 0 && bounds.left >= -1 && bounds.top >= -1 &&
      bounds.right <= innerWidth + 1 && bounds.bottom <= innerHeight + 1;
  }, adjustmentSelector, { timeout: 5000 });
  return editor;
}

async function verifyLayerDialogs(app, page, nativeDialogs) {
  const rasterId = await addRasterLayer(page);
  assert.ok((await layerIds(page)).length >= 2, 'deleting the target would still leave a layer');
  await page.evaluate(() => {
    window.__r5MainEscCount = 0;
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') window.__r5MainEscCount++;
    }, true);
  });

  const popup = await popOutLayers(app, page);
  const before = await layerIds(popup);
  await layerRow(popup, rasterId).click({ button: 'right', position: { x: 60, y: 12 } });
  await popup.getByRole('menuitem', { name: 'Delete Layer', exact: true }).click();
  const confirm = popup.locator('[data-atelier-dialog="confirm"]');
  await confirm.waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-atelier-dialog="confirm"]').count(), 0, 'confirmation belongs to the panel');
  await assertMainEscapeCount(page);
  assert.deepEqual(nativeDialogs, [], 'the delete confirmation uses AtelierModal');
  await popup.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.deepEqual(await layerIds(popup), before, 'Escape leaves every layer intact');
  await assertMainEscapeCount(page);
  console.log('✓ Detached layer deletion uses AtelierModal and contains Escape');

  await popup.getByTestId('layer-add-adjustment').click();
  await popup.getByTestId('adjustment-kind-brightness_contrast').click();
  const editor = await waitForAdjustmentInViewport(popup);
  assert.equal(await page.locator(adjustmentSelector).count(), 0, 'the adjustment editor belongs to the panel');
  await assertMainEscapeCount(page);
  const adjustmentIds = (await layerIds(popup)).filter((id) => !before.includes(id));
  assert.equal(adjustmentIds.length, 1, 'one adjustment layer was created');
  const brightness = editor.getByTestId('adjustment-param-brightness');
  await brightness.fill('20');
  assert.equal(await brightness.inputValue(), '20');
  await popup.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await assertMainEscapeCount(page);

  await layerRow(popup, adjustmentIds[0]).click({ button: 'right', position: { x: 60, y: 12 } });
  await popup.getByTestId('layer-menu-edit-adjustment').click();
  await waitForAdjustmentInViewport(popup);
  assert.equal(await brightness.inputValue(), '0', 'Escape discarded the first brightness edit');
  await brightness.fill('35');
  assert.equal(await brightness.inputValue(), '35');
  await dockLayers(popup);
  const dockedEditor = await waitForAdjustmentInViewport(page);
  assert.equal(await dockedEditor.getByTestId('adjustment-param-brightness').inputValue(), '35', 'docking preserved the uncommitted brightness');
  await assertMainEscapeCount(page);
  await dockedEditor.getByTestId('adjustment-cancel').click();
  await dockedEditor.waitFor({ state: 'detached' });
  console.log('✓ Detached adjustment editor contains Escape and preserves its draft when docked');
}

async function openSettings(page) {
  await page.locator('header button[aria-label="Preferences"]').click();
  const search = page.getByTestId('settings-search-input');
  await search.waitFor({ state: 'visible' });
  return search;
}

async function closeSettings(page) {
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-search-input').waitFor({ state: 'detached' });
}

async function setMousePressure(page, enabled) {
  await page.locator('[data-settings-tab="pressure"]').click();
  const toggle = page.locator(mousePressureSelector);
  await toggle.waitFor({ state: 'visible' });
  assert.equal(await toggle.getAttribute('aria-checked'), String(!enabled), 'mouse pressure before toggle');
  await toggle.click();
  await page.locator(`${mousePressureSelector}[aria-checked="${enabled}"]`).waitFor({ state: 'visible' });
  await closeSettings(page);
}

async function centerDrawingArea(page) {
  await page.evaluate(() => {
    const { app, viewport } = window.__debugPixi;
    viewport.setState({ zoom: 1, rotation: 0 });
    const host = app.canvas.closest('.atelier-canvas-viewport').getBoundingClientRect();
    const rect = app.canvas.getBoundingClientRect();
    const center = viewport.canvasToScreen(600, 360);
    viewport.panBy(host.left + host.width / 2 - rect.left - center.x, host.top + host.height / 2 - rect.top - center.y);
  });
}

async function setHardBrush(page, size, stabilizerLevel) {
  await page.keyboard.press('b');
  await page.evaluate(({ size, stabilizerLevel }) => {
    const { brushRenderer } = window.__debugPixi;
    brushRenderer.clearCustomBrush();
    brushRenderer.setProperties({
      brushType: 'brush', size, minSize: 0, stabilizerLevel, hardness: 1, opacity: 1, flow: 1,
      color: '#151515', spacing: 0.1, scatter: 0, isEraser: false, snapToRuler: false,
      dynamics: undefined, pressureCurve: undefined, strokeTaper: undefined, postCorrection: 0,
    });
  }, { size, stabilizerLevel });
}

async function drawMouseStroke(page, points, delay = 0) {
  const screenPoints = await page.evaluate((points) => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    return points.map(({ x, y }) => {
      const screen = viewport.canvasToScreen(x, y);
      return { x: Math.round(rect.left + screen.x), y: Math.round(rect.top + screen.y) };
    });
  }, points);
  const undoCount = await page.evaluate(() => window.__debugPixi.undo.getUndoCount());
  const [start, ...moves] = screenPoints;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    for (const { x, y } of moves) {
      if (delay) await page.waitForTimeout(delay);
      await page.mouse.move(x, y);
    }
  } finally {
    await page.mouse.up();
  }
  await page.waitForFunction((count) => window.__debugPixi.undo.getUndoCount() > count, undoCount, { timeout: 10_000 });
}

async function readInk(page, id, rect) {
  return page.evaluate(async ({ id, rect }) => {
    const [pixels] = await window.__debugPixi.layerManager.readAsync(id, [rect]);
    const thicknesses = [];
    let firstY = Infinity;
    let lastY = -Infinity;
    let lastX = -Infinity;
    for (let x = 0; x < rect.w; x++) {
      let top = Infinity;
      let bottom = -Infinity;
      for (let y = 0; y < rect.h; y++) {
        const i = (y * rect.w + x) * 4;
        if (pixels[i + 3] <= 16 || pixels[i] >= 200) continue;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      if (bottom >= top) {
        firstY = Math.min(firstY, top);
        lastY = Math.max(lastY, bottom);
        lastX = rect.x + x;
      }
      thicknesses.push(bottom >= top ? bottom - top : 0);
    }
    thicknesses.sort((a, b) => a - b);
    return {
      thickness: thicknesses[Math.floor(thicknesses.length / 2)],
      spread: lastX === -Infinity ? 0 : lastY - firstY,
      maxX: lastX === -Infinity ? null : lastX,
    };
  }, { id, rect });
}

async function verifySettingsAndMousePressure(page) {
  const search = await openSettings(page);
  assert.deepEqual(await page.locator('[data-settings-tab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.settingsTab)), settingsTabs);
  await search.fill('ColorDrop');
  const results = page.getByTestId('settings-search-results');
  await results.waitFor({ state: 'visible' });
  await results.getByRole('button').first().click();
  await page.locator('[data-settings-tab="drawing"][aria-selected="true"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const section = document.querySelector('[data-setting-section="colordrop"]');
    const bounds = section?.getBoundingClientRect();
    const panel = section?.closest('[role="tabpanel"]')?.getBoundingClientRect();
    return bounds && panel && bounds.height > 0 && bounds.top >= panel.top - 1 && bounds.top < panel.bottom;
  });
  await setMousePressure(page, true);

  let slowThickness;
  let fastThickness;
  try {
    const layer = await addRasterLayer(page);
    await centerDrawingArea(page);
    await setHardBrush(page, 36, 0);
    const horizontal = (y, steps) => Array.from({ length: steps + 1 }, (_, i) => ({ x: 450 + 300 * i / steps, y }));
    await drawMouseStroke(page, horizontal(300, 60), 35);
    await drawMouseStroke(page, horizontal(410, 6));
    slowThickness = (await readInk(page, layer, { x: 550, y: 272, w: 100, h: 56 })).thickness;
    fastThickness = (await readInk(page, layer, { x: 550, y: 382, w: 100, h: 56 })).thickness;
  } finally {
    await openSettings(page);
    await setMousePressure(page, false);
  }
  assert.ok(fastThickness > 0 && slowThickness > fastThickness + 3,
    `simulated pressure changes painted width (slow=${slowThickness}px, fast=${fastThickness}px)`);
  console.log(`✓ Nine settings tabs, ColorDrop jump, and simulated mouse pressure (${slowThickness}px slow, ${fastThickness}px fast)`);
}

async function verifyMouseStabilizer(page) {
  const layer = await addRasterLayer(page);
  const endX = 780;
  const pathAt = (y) => Array.from({ length: 61 }, (_, i) => ({
    x: 420 + 6 * i,
    y: y + (i === 0 || i === 60 ? 0 : i % 2 === 0 ? 18 : -18),
  }));
  await centerDrawingArea(page);
  await setHardBrush(page, 6, 0);
  await drawMouseStroke(page, pathAt(260), 8);
  await setHardBrush(page, 6, 10);
  await drawMouseStroke(page, pathAt(460), 8);
  const { spread: spreadL0 } = await readInk(page, layer, { x: 500, y: 230, w: 200, h: 60 });
  const { spread: spreadL10 } = await readInk(page, layer, { x: 500, y: 430, w: 200, h: 60 });
  const { maxX: endL0 } = await readInk(page, layer, { x: 420, y: 230, w: 370, h: 60 });
  const { maxX: endL10 } = await readInk(page, layer, { x: 420, y: 430, w: 370, h: 60 });
  assert.ok(spreadL0 >= 30 && spreadL10 > 0 && spreadL10 < spreadL0 * 0.7,
    `L10 attenuates mouse jitter (L0=${spreadL0}px, L10=${spreadL10}px)`);
  assert.ok(endL0 !== null && endL10 !== null && endL0 >= endX - 3 && endL10 >= endX - 3 && Math.abs(endL0 - endL10) <= 5,
    `both strokes reach x=${endX} after release (L0=${endL0}, L10=${endL10})`);
  console.log(`✓ Mouse stabilizer attenuates jitter (${spreadL0}px L0, ${spreadL10}px L10) and settles to the endpoint`);
}

function isFullscreen(app, id) {
  return app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isFullScreen(), id);
}

function pressNativeKey(app, id, keyCode) {
  return app.evaluate(({ BrowserWindow }, { id, keyCode }) => {
    const window = BrowserWindow.fromId(id);
    window.focus();
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  }, { id, keyCode });
}

async function waitForFullscreen(app, id, expected, label) {
  const deadline = Date.now() + 5000;
  do {
    if (await isFullscreen(app, id) === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(`${label} did not reach native isFullScreen() === ${expected}`);
}

async function verifyFullscreen(app, page) {
  const mainWindow = await app.browserWindow(page);
  const mainId = await mainWindow.evaluate((window) => window.id);
  assert.equal(await isFullscreen(app, mainId), false, 'main window starts windowed');
  assert.equal(await page.locator('.atelier-drag-region').count(), 1, 'Electron titlebar strip is shown when windowed');
  await pressNativeKey(app, mainId, 'F11');
  await waitForFullscreen(app, mainId, true, 'main window');
  await page.locator('html[data-window-fullscreen="on"]').waitFor({ state: 'attached' });
  await page.locator('.atelier-drag-region').waitFor({ state: 'detached', timeout: 5000 });
  await pressNativeKey(app, mainId, 'Escape');
  await page.waitForTimeout(250);
  assert.equal(await isFullscreen(app, mainId), true, 'Escape keeps the main window fullscreen');
  await pressNativeKey(app, mainId, 'F11');
  await waitForFullscreen(app, mainId, false, 'main window');
  await page.locator('html[data-window-fullscreen="off"]').waitFor({ state: 'attached' });
  await page.locator('.atelier-drag-region').waitFor({ state: 'visible', timeout: 5000 });

  const popup = await popOutLayers(app, page);
  try {
    const panelWindow = await app.browserWindow(popup);
    const panelId = await panelWindow.evaluate((window) => window.id);
    assert.equal(await isFullscreen(app, mainId), false, 'main window starts windowed before panel F11');
    await pressNativeKey(app, panelId, 'F11');
    await waitForFullscreen(app, mainId, true, 'main window via detached panel F11');
    await page.locator('html[data-window-fullscreen="on"]').waitFor({ state: 'attached' });
    await pressNativeKey(app, panelId, 'Escape');
    await popup.waitForTimeout(250);
    assert.equal(await isFullscreen(app, mainId), true, 'Escape in detached panel keeps fullscreen active');
    await pressNativeKey(app, panelId, 'F11');
    await waitForFullscreen(app, mainId, false, 'main window exit via detached panel F11');
    await page.locator('html[data-window-fullscreen="off"]').waitFor({ state: 'attached' });
  } finally {
    if (await isFullscreen(app, mainId)) {
      await pressNativeKey(app, mainId, 'F11');
      await waitForFullscreen(app, mainId, false, 'main window fullscreen cleanup');
    }
    if (!popup.isClosed()) await dockLayers(popup);
  }
  console.log('✓ Native F11 fullscreen (titlebar hidden, Escape preserved) from main and detached layers windows');
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-r5-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  const popupErrors = [];
  const nativeDialogs = [];
  let app;
  let page;
  try {
    app = await launch(userDataDir);
    page = await app.firstWindow({ timeout: 25_000 });
    watchWindow(page, consoleErrors, pageErrors, nativeDialogs, 'Main');
    app.on('window', (popup) => watchWindow(popup, popupErrors, popupErrors, nativeDialogs, 'Panel'));
    await startSoloCanvas(app, page);
    await verifyLayerDialogs(app, page, nativeDialogs);
    await verifySettingsAndMousePressure(page);
    await verifyMouseStabilizer(page);
    await verifyFullscreen(app, page);
  } catch (error) {
    console.error('[R5 Smoke Diagnostics]', { consoleErrors, pageErrors, popupErrors, nativeDialogs });
    throw error;
  } finally {
    try {
      if (app) await closeElectron(app, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  assert.deepEqual({ consoleErrors, pageErrors, popupErrors, nativeDialogs }, {
    consoleErrors: [], pageErrors: [], popupErrors: [], nativeDialogs: [],
  });
  console.log('v1.6 round 5 passed: 5 scenarios, 0 console errors, 0 page errors, 0 popup errors, 0 native dialogs.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
