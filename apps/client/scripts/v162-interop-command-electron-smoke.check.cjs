// Prerequisites: apps/client/dist and apps/client/dist-electron from
// pnpm --filter @atelier/client build:electron (or a Vite build plus Electron tsc).
// Run: node apps/client/scripts/v162-interop-command-electron-smoke.check.cjs
// Optional: V162_SECTIONS=svg,ora,procreate,palette,batch,probe and V162_SHOTS=<folder>.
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
const presentedCanvas = '[data-canvas-presented="true"]';
const busyOverlay = '[data-testid="canvas-busy-overlay"]';
const projectInput = 'input[type="file"][hidden][accept*=".svg"][accept*=".ora"][accept*=".procreate"]';
const waitMs = 30_000;
const shotsDir = process.env.V162_SHOTS;

function launcherSource({ userDataDir, appDataDir, mainFile }) {
  const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
  const { EventEmitter } = require('node:events');
  const http = require('node:http');
  const path = require('node:path');
  app.setPath('appData', appDataDir);
  for (const key of ['userData', 'sessionData', 'documents', 'downloads']) app.setPath(key, userDataDir);

  const get = http.get;
  http.get = function (url, ...args) {
    if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.destroy = () => request;
    process.nextTick(() => request.emit('error', new Error('Offline smoke session')));
    return request;
  };

  // Redirect both ExportModal's native picker and Chromium's download fallback.
  let outputPath;
  let exportState;
  function takeDestination(filename) {
    const destination = outputPath;
    outputPath = undefined;
    if (!destination || path.extname(filename ?? '').toLowerCase() !== path.extname(destination)) {
      return undefined;
    }
    return destination;
  }
  globalThis.setInteropSmokeExportPath = (destination) => {
    outputPath = destination;
    exportState = 'waiting';
  };
  globalThis.getInteropSmokeExportState = () => exportState;
  dialog.showSaveDialog = async (_window, options) => {
    const filePath = takeDestination(options?.defaultPath);
    exportState = filePath ? 'native' : 'wrong extension or no destination';
    return filePath ? { canceled: false, filePath } : { canceled: true };
  };
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: new URL(details.url).port === '3000' });
    });
    session.defaultSession.on('will-download', (event, item) => {
      const destination = takeDestination(item.getFilename());
      if (!destination) {
        exportState = 'wrong extension or no destination';
        event.preventDefault();
        return;
      }
      exportState = 'downloading';
      item.setSavePath(destination);
      item.once('done', (_event, state) => { exportState = state; });
    });
  });

  const loadFile = BrowserWindow.prototype.loadFile;
  const rendererReady = new Promise((resolve) => { globalThis.startInteropSmokeRenderer = resolve; });
  BrowserWindow.prototype.loadFile = async function (...args) {
    try {
      await this.loadURL('data:text/html,<title>Interop and Command Smoke</title>');
      await rendererReady;
      await loadFile.apply(this, args);
    } catch (error) {
      console.error('Could not load the interop smoke renderer:', error);
      app.exit(1);
    }
  };
  require(mainFile);
  ipcMain.removeHandler('atelier:start-server');
  ipcMain.handle('atelier:start-server', () => false);
  ipcMain.removeHandler('atelier:start-tunnel');
  ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
}

function writeLauncher(userDataDir, appDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  const config = { userDataDir, appDataDir, mainFile: mainJs };
  fs.writeFileSync(launcher, '(' + launcherSource.toString() + ')(' + JSON.stringify(config) + ');\n');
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

async function shot(page, name) {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name + '.png') });
}

async function twoFrames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function poll(check, label, timeout = waitMs) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 80));
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

const layerIds = (page) => page.evaluate(() =>
  (window.__debugPixi?.layerManager.lastSyncedLayers ?? []).map(({ id }) => id));
const models = (page) => page.evaluate(() => window.__debugPixi.layerManager.lastSyncedLayers
  .map(({ id, name, layerType, opacity }) => ({ id, name, layerType, opacity })));
const rows = (page) => page.locator('[role="listbox"] [data-layer-id]');

async function waitForNewCanvas(page, previousIds) {
  await page.locator(presentedCanvas).waitFor({ timeout: waitMs });
  await page.waitForFunction(({ selector, oldIds }) => {
    const layers = window.__debugPixi?.layerManager.lastSyncedLayers;
    return document.querySelector(selector) && layers?.length && layers.every(({ id }) => !oldIds.includes(id));
  }, { selector: presentedCanvas, oldIds: previousIds }, { timeout: waitMs });
  await page.locator(busyOverlay).waitFor({ state: 'hidden', timeout: waitMs });
}

async function createOfflineCanvas(page) {
  await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
  await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
  await page.getByRole('spinbutton', { name: /^Width/ }).fill('640');
  await page.getByRole('spinbutton', { name: /^Height/ }).fill('480');
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await waitForNewCanvas(page, []);
}

async function openPalette(page) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('Control+KeyK');
  const palette = page.getByTestId('command-palette');
  await palette.waitFor();
  return palette;
}

async function searchCommand(palette, query, id) {
  await palette.getByTestId('command-palette-input').fill(query);
  const option = palette.getByRole('listbox').getByTestId('command-palette-item-' + id);
  await option.waitFor();
  return option;
}

async function createRasterCanvas(page, title) {
  const previousIds = await layerIds(page);
  await page.getByTitle('File', { exact: true }).filter({ visible: true }).click();
  await page.getByRole('menuitem', { name: 'New Canvas', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Canvas', exact: true });
  await dialog.getByRole('textbox', { name: 'Canvas Name' }).fill(title);
  await dialog.locator('#new-canvas-w').fill('640');
  await dialog.locator('#new-canvas-h').fill('480');
  await dialog.getByRole('button', { name: 'Create Canvas', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await waitForNewCanvas(page, previousIds);
}

async function renameActive(page, name) {
  const id = await rows(page).and(page.locator('[aria-selected="true"]')).getAttribute('data-layer-id');
  assert.ok(id, 'A layer is active before renaming');
  await page.evaluate((layerId) => window.dispatchEvent(new CustomEvent('atelier:rename-layer', { detail: { layerId } })), id);
  const input = rows(page).and(page.locator('[data-layer-id=' + JSON.stringify(id) + ']')).locator('input[type="text"]');
  await input.fill(name);
  await input.press('Enter');
  await poll(async () => (await models(page)).some((layer) => layer.id === id && layer.name === name), 'rename ' + name);
  return id;
}

async function addRasterLayer(page) {
  const before = await layerIds(page);
  await page.getByRole('button', { name: 'New Raster Layer', exact: true }).click();
  await page.waitForFunction((ids) => {
    const active = document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]');
    return active && !ids.includes(active.getAttribute('data-layer-id'));
  }, before);
}

async function importProject(page, name, mimeType, buffer) {
  const previousIds = await layerIds(page);
  await page.locator(projectInput).setInputFiles({ name, mimeType, buffer });
  await waitForNewCanvas(page, previousIds);
}

async function canvasPoints(page, points) {
  return page.evaluate((coords) => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    const host = document.querySelector('.atelier-canvas-viewport').getBoundingClientRect();
    viewport.setZoom(1);
    const center = viewport.canvasToScreen(320, 240);
    viewport.panBy(host.left + host.width / 2 - rect.left - center.x, host.top + host.height / 2 - rect.top - center.y);
    return coords.map(([x, y]) => {
      const point = viewport.canvasToScreen(x, y);
      const client = { x: rect.left + point.x, y: rect.top + point.y };
      if (client.x < host.left || client.x >= host.right || client.y < host.top || client.y >= host.bottom) {
        throw new Error('Drawing point outside the visible canvas: ' + JSON.stringify(client));
      }
      return client;
    });
  }, points);
}

async function regionHasInk(page, layerId, rect) {
  return page.evaluate(async ({ id, area }) => {
    const [pixels] = await window.__debugPixi.layerManager.readAsync(id, [area]);
    return pixels.some((value, index) => index % 4 === 3 && value > 0);
  }, { id: layerId, area: rect });
}

async function paintMark(page, id, x, y) {
  const [start, end] = await canvasPoints(page, [[x, y], [x + 20, y]]);
  const area = { x: x - 10, y: y - 10, w: 40, h: 21 };
  assert.equal(await regionHasInk(page, id, area), false, 'The raster mark starts in a clear area');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x, end.y, { steps: 6 });
  } finally {
    await page.mouse.up();
  }
  await poll(() => regionHasInk(page, id, area), 'painted raster pixels');
  return area;
}

async function exportArtwork({ app, page, userDataDir }, filename) {
  await page.getByTitle('File', { exact: true }).filter({ visible: true }).click();
  await page.getByRole('menuitem', { name: /Export \(PNG\/PSD\/ORA/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Multi-Layer Artwork Export', exact: true });
  const outputPath = path.join(userDataDir, filename);
  const format = path.extname(filename).slice(1);
  await dialog.getByTestId('export-format-' + format).click();
  await app.evaluate((_electron, destination) => globalThis.setInteropSmokeExportPath(destination), outputPath);
  await dialog.getByTestId('export-download').click();
  await poll(async () => {
    const error = dialog.getByRole('alert');
    if (await error.isVisible()) throw new Error(await error.innerText());
    const state = await app.evaluate(() => globalThis.getInteropSmokeExportState());
    if (!['waiting', 'native', 'downloading', 'completed'].includes(state)) {
      throw new Error('Export failed: ' + state);
    }
    return ['native', 'completed'].includes(state) && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0;
  }, 'completed .' + format + ' export', 45_000);
  await dialog.getByRole('status').filter({ hasText: /Saved to|Download started/ }).waitFor();
  const bytes = fs.readFileSync(outputPath);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  return bytes;
}

async function verifySvg(context) {
  const { page } = context;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">',
    '<g transform="translate(14 18)" fill="none" stroke-width="4">',
    '<path d="M 20 30 L 52 47 C 60 31 77 63 90 50 Z" stroke="#315fbd"/>',
    '<rect x="30" y="90" width="48" height="25" stroke="#b13d62"/>',
    '<circle cx="130" cy="120" r="15" stroke="#1a8e55"/>',
    '</g></svg>',
  ].join('');
  await importProject(page, 'vector-smoke.svg', 'image/svg+xml', Buffer.from(svg));
  const vectorIds = (await models(page)).filter(({ layerType }) => layerType === 'vector').map(({ id }) => id);
  assert.ok(vectorIds.length > 0, 'SVG import produces a vector layer');
  await page.waitForFunction((ids) => ids.some((id) => window.__debugPixi.vectorEngine.getStrokes(id).length), vectorIds);
  const geometry = await page.evaluate((ids) => {
    const engine = window.__debugPixi.vectorEngine;
    const layers = ids.map((id) => ({ id, strokes: engine.getStrokes(id) }));
    const count = layers.reduce((total, { strokes }) => total + strokes.length, 0);
    const layer = layers.find(({ strokes }) => strokes.some(({ color }) => color.toLowerCase() === '#315fbd'));
    const stroke = layer?.strokes.find(({ color }) => color.toLowerCase() === '#315fbd');
    if (!stroke) throw new Error('Imported SVG path is missing from the vector engine');
    const dx = 37;
    const moved = {
      ...stroke,
      anchors: stroke.anchors.map((point) => ({
        ...point,
        x: point.x + dx,
        ...(point.cp1x === undefined ? {} : { cp1x: point.cp1x + dx }),
        ...(point.cp2x === undefined ? {} : { cp2x: point.cp2x + dx }),
      })),
      bounds: { ...stroke.bounds, minX: stroke.bounds.minX + dx, maxX: stroke.bounds.maxX + dx },
    };
    engine.setStrokes(layer.id, layer.strokes.map((entry) => entry.id === stroke.id ? moved : entry));
    const edited = engine.getStrokes(layer.id).find(({ id }) => id === stroke.id);
    return { count, beforeX: stroke.anchors[0].x, x: edited.anchors[0].x, y: edited.anchors[0].y };
  }, vectorIds);
  assert.ok(geometry.count >= 3, 'SVG path, rect and circle become strokes');
  assert.equal(geometry.beforeX, 34, 'The group transform is applied on import');
  assert.equal(geometry.x, geometry.beforeX + 37, 'The vector edit translates the path');

  const exported = (await exportArtwork(context, 'edited.svg')).toString('utf8');
  assert.match(exported, /<path\b/);
  const result = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'image/svg+xml');
    const paths = [...doc.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'path')];
    return {
      valid: !doc.querySelector('parsererror') && doc.documentElement.localName === 'svg'
        && doc.documentElement.namespaceURI === 'http://www.w3.org/2000/svg',
      count: paths.length,
      editedPath: paths.find((entry) => entry.getAttribute('stroke')?.toLowerCase() === '#315fbd')?.getAttribute('d'),
    };
  }, exported);
  assert.ok(result.valid, 'Export is valid SVG XML');
  assert.ok(result.count >= geometry.count, 'Export retains every imported stroke');
  const start = /^M\s+(-?[\d.]+)[,\s]+(-?[\d.]+)/.exec(result.editedPath ?? '');
  assert.ok(start, 'Export includes the edited path and its starting point');
  assert.deepEqual(start.slice(1).map(Number), [geometry.x, geometry.y], 'Export includes the translated coordinates');
}

async function verifyOra(context) {
  const { page } = context;
  await createRasterCanvas(page, 'ORA smoke');
  const bottom = await renameActive(page, 'Smoke lower paint');
  const lowerArea = await paintMark(page, bottom, 190, 185);
  await addRasterLayer(page);
  const top = await renameActive(page, 'Smoke upper paint');
  const upperArea = await paintMark(page, top, 360, 295);
  const names = (await models(page)).map(({ name }) => name).sort();
  assert.deepEqual(names, ['Smoke lower paint', 'Smoke upper paint']);

  const bytes = await exportArtwork(context, 'round-trip.ora');
  const zip = await JSZip.loadAsync(bytes);
  const stack = zip.file('stack.xml');
  const merged = zip.file('mergedimage.png');
  assert.ok(stack && merged, 'ORA ZIP includes stack.xml and mergedimage.png');
  const entries = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'image') {
      throw new Error('ORA stack.xml is not a valid image document');
    }
    return [...doc.querySelectorAll('image > stack > layer')].map((layer) => ({
      name: layer.getAttribute('name'), src: layer.getAttribute('src'),
    }));
  }, await stack.async('string'));
  assert.deepEqual(entries.map(({ name }) => name).sort(), names);
  assert.ok(entries.every(({ src }) => src && zip.file(src)), 'Each ORA layer points to a file in the archive');
  const mergedPng = await merged.async('nodebuffer');
  assert.equal(mergedPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'ORA merged image is a PNG');
  assert.deepEqual([mergedPng.readUInt32BE(16), mergedPng.readUInt32BE(20)], [640, 480], 'Merged PNG dimensions');

  await importProject(page, 'round-trip.ora', 'image/openraster', bytes);
  const imported = await models(page);
  assert.deepEqual(imported.map(({ name }) => name).sort(), names, 'ORA round trip preserves layer count and names');
  for (const [name, area] of [['Smoke lower paint', lowerArea], ['Smoke upper paint', upperArea]]) {
    const layer = imported.find((entry) => entry.name === name);
    assert.equal(layer.layerType, 'raster');
    await poll(() => regionHasInk(page, layer.id, area), 'restored ORA pixels for ' + name);
  }
}

const procreateLocales = {
  'zh-TW': ['偏好設定', /繁體中文/, '.procreate 專案匯入摘要', '找不到專案描述檔 Document.archive。', '已將縮圖匯入為參考圖層。'],
  'zh-CN': ['首选项', /简体中文/, '.procreate 工程导入摘要', '找不到工程描述文件 Document.archive。', '已将缩略图导入为参考图层。'],
  'ja-JP': ['環境設定', /日本語/, '.procreate プロジェクトの読み込み結果', 'プロジェクト内に Document.archive が見つかりませんでした。', 'サムネイルを参照レイヤーとして読み込みました。'],
  'en-US': ['Preferences', /English \(US\)/, '.procreate Project Import Summary', 'The project is missing Document.archive.', 'The thumbnail was imported as a reference layer.'],
};

async function setLanguage(page, from, to) {
  await page.locator('header').getByRole('button', { name: procreateLocales[from][0], exact: true }).click();
  const language = page.locator('[data-settings-section="language"]');
  await language.getByRole('button', { name: procreateLocales[to][1] }).click();
  await page.waitForFunction((code) => localStorage.getItem('atelier_language') === code, to);
  await page.keyboard.press('Escape');
  await language.waitFor({ state: 'hidden' });
}

async function verifyProcreate({ page }) {
  const zip = new JSZip();
  // A 1×1 opaque RGBA PNG in the thumbnail-only layout from procreate-import.test.mts.
  zip.file('QuickLook/Thumbnail.png', Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c48900000010494441547801010500faff0028c850ff049c024039bef5e00000000049454e44ae426082', 'hex'));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  let current = 'en-US';
  for (const [locale, [, , title, missingArchive, thumbnail]] of Object.entries(procreateLocales)) {
    await setLanguage(page, current, locale);
    await importProject(page, 'thumbnail-' + locale + '.procreate', 'application/zip', bytes);
    const summary = page.getByRole('dialog', { name: title, exact: true });
    await summary.waitFor();
    const body = (await summary.locator('p.whitespace-pre-line').innerText()).trim();
    assert.ok(body.includes(missingArchive) && body.includes(thumbnail), locale + ' displays both localized summary lines');
    assert.doesNotMatch(body, /\b(?:import|summary)\.[\w.-]+|\bprocreate(?:ImportSummary|Summary)\w+/i);
    for (const [other, [, , otherTitle, otherMissing, otherThumbnail]] of Object.entries(procreateLocales)) {
      if (other !== locale) assert.ok(![otherTitle, otherMissing, otherThumbnail].some((text) => body.includes(text)));
    }
    assert.deepEqual((await models(page)).map(({ name, layerType }) => [name, layerType]), [['Thumbnail reference', 'raster']]);
    await shot(page, 'procreate-' + locale);
    await summary.locator('[data-atelier-dialog-confirm]').click();
    await summary.waitFor({ state: 'hidden' });
    current = locale;
  }
}

async function verifyPalette({ page }) {
  const before = await page.evaluate(() => window.__debugPixi.viewport.getState().mirrorX);
  let palette = await openPalette(page);
  const flip = await searchCommand(palette, 'Flip View Horizontally', 'view:flipHorizontalView');
  await shot(page, 'palette-results');
  await flip.click();
  await palette.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__debugPixi.viewport.getState().mirrorX), !before, 'The command flips the canvas view');
  palette = await openPalette(page);
  await palette.getByTestId('command-palette-input').press('Escape');
  await palette.waitFor({ state: 'hidden' });
}

async function watchBatchLock(page, point) {
  await page.evaluate(({ x, y, overlaySelector }) => {
    window.__v162BatchLock = null;
    const observe = () => {
      const overlay = document.querySelector(overlaySelector + '[aria-busy="true"][data-busy-reason="export-critical"]');
      const running = document.querySelector('[data-testid="batch-action-cancel-btn"]')?.closest('[role="dialog"]');
      const progress = running?.querySelector('progress');
      const { app, busyLock } = window.__debugPixi;
      if (!overlay || !progress || !busyLock.isLocked()) return;

      const hit = document.elementFromPoint(x, y);
      const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY: -120, ctrlKey: true });
      app.canvas.dispatchEvent(wheel);
      if (!wheel.defaultPrevented) return;
      window.__v162BatchLock = {
        progress: progress.value,
        canvasCovered: Boolean(hit?.closest('[data-busy-lock-overlay="true"]')),
        wheelBlocked: true,
      };
      observer.disconnect();
    };
    const observer = new MutationObserver(observe);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  }, { ...point, overlaySelector: busyOverlay });
}

async function verifyBatch({ page }) {
  await createRasterCanvas(page, 'Batch smoke');
  const first = await renameActive(page, 'Batch first layer');
  await addRasterLayer(page);
  const second = await renameActive(page, 'Batch second layer');
  const ids = [first, second];
  const actionName = 'Smoke opacity';
  const action = { name: actionName, steps: [{ kind: 'layer.set_opacity', params: { opacity: 0.5 }, enabled: true }] };
  await page.getByRole('button', { name: 'Window', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Auto Actions', exact: true }).click();
  const panel = page.getByTestId('auto-actions-panel');
  await panel.getByTestId('auto-actions-import-input').setInputFiles({
    name: 'smoke-opacity.lumina-action',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'lumina-action', version: 1, actions: [action] })),
  });
  const imported = page.getByRole('dialog').filter({ hasText: 'Imported 1 actions and skipped 0 steps.' });
  await imported.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
  await imported.waitFor({ state: 'hidden' });
  const row = panel.getByTestId('auto-action-row').filter({ hasText: actionName });
  const actionId = await row.getAttribute('data-action-id');
  assert.ok(actionId, 'The test action appears in Auto Actions');
  assert.deepEqual((await models(page)).filter(({ id }) => ids.includes(id)).map(({ opacity }) => opacity), [1, 1]);

  const [point] = await canvasPoints(page, [[220, 210]]);
  await twoFrames(page);
  await panel.getByTestId('auto-actions-batch-btn').click();
  const batch = page.getByRole('dialog', { name: 'Batch Auto Actions', exact: true });
  await batch.getByTestId('batch-action-tab-layers').click();
  await batch.getByRole('combobox').selectOption(actionId);
  await batch.getByRole('checkbox', { name: 'Batch first layer', exact: true }).check();
  await batch.getByRole('checkbox', { name: 'Batch second layer', exact: true }).check();
  assert.equal(await batch.locator('input[type="checkbox"]:checked').count(), 2, 'Both smoke layers are selected');
  await watchBatchLock(page, point);
  await batch.getByTestId('batch-action-start-btn').click();
  await batch.getByText('Succeeded 2', { exact: true }).waitFor({ timeout: waitMs });
  const lock = await page.evaluate(() => window.__v162BatchLock);
  assert.ok(lock && Number.isFinite(lock.progress) && lock.canvasCovered && lock.wheelBlocked,
    'Batch progress appears while the busy lock covers the canvas and blocks wheel input');
  await page.locator(busyOverlay).waitFor({ state: 'hidden' });
  await poll(async () => {
    const changed = (await models(page)).filter(({ id }) => ids.includes(id));
    return changed.length === 2 && changed.every(({ opacity }) => opacity === 0.5);
  }, 'opacity changes on both layers');
  await shot(page, 'batch-results');
  await page.keyboard.press('Escape');
  await batch.waitFor({ state: 'hidden' });
}

const renderLimits = { LayerPanel: 3, ToolOptionsBar: 3, InfoPanel: 3, ToolRail: 3, CanvasWorkspace: 15 };

function renderDelta(before, after) {
  const names = new Set([...Object.keys(renderLimits), 'InfoCursorValue', ...Object.keys(before), ...Object.keys(after)]);
  return Object.fromEntries([...names].map((name) => [name, (after[name] ?? 0) - (before[name] ?? 0)]));
}

async function verifyProbe({ page }) {
  await page.evaluate(() => { window.__atelierRenderProbe = { enabled: true, counts: {} }; });
  try {
    await createRasterCanvas(page, 'Render probe smoke');
    await page.locator('[data-dock-side="right"] [data-dock-tab="info"]').click();
    await page.getByTestId('info-panel').waitFor();
    const id = await renameActive(page, 'Probe ink');
    await page.waitForFunction((names) =>
      names.every((name) => window.__atelierRenderProbe.counts[name] > 0), Object.keys(renderLimits), { timeout: 5000 });
    const [start, end] = await canvasPoints(page, [[190, 210], [450, 270]]);
    const rect = { x: 190, y: 200, w: 270, h: 85 };
    assert.equal(await regionHasInk(page, id, rect), false);
    await page.mouse.move(start.x, start.y);
    await twoFrames(page);
    const counts = () => page.evaluate(() => ({ ...window.__atelierRenderProbe.counts }));
    const pointerMoveCount = 60;
    let baseline;
    let held;
    await page.mouse.down();
    try {
      baseline = await counts();
      for (let move = 1; move <= pointerMoveCount; move++) {
        const t = move / pointerMoveCount;
        await page.mouse.move(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t);
      }
      await twoFrames(page);
      held = await counts();
    } finally {
      await page.mouse.up();
    }
    await poll(() => regionHasInk(page, id, rect), 'probe stroke pixels');
    await twoFrames(page);
    const during = renderDelta(baseline, held);
    console.log('  probe pointermove:', during, 'after pointerup:', renderDelta(held, await counts()));
    for (const [name, limit] of Object.entries(renderLimits)) {
      assert.ok(during[name] <= limit, name + ' rendered ' + during[name] + ' times during the stroke (limit ' + limit + ')');
    }
    assert.ok(during.InfoCursorValue <= pointerMoveCount,
      `InfoCursorValue rendered ${during.InfoCursorValue} times during the stroke (limit ${pointerMoveCount})`);
  } finally {
    await page.evaluate(() => { delete window.__atelierRenderProbe; });
  }
}

const checks = {
  svg: verifySvg, ora: verifyOra, procreate: verifyProcreate,
  palette: verifyPalette, batch: verifyBatch, probe: verifyProbe,
};

function unexpectedConsoleErrors(errors, blockedRequests) {
  const unmatched = [...blockedRequests];
  return errors.filter(({ message, url }) => {
    if (!message.includes('ERR_BLOCKED_BY_CLIENT')) return true;
    const index = url ? unmatched.indexOf(url) : (unmatched.length ? 0 : -1);
    if (index < 0) return true;
    unmatched.splice(index, 1);
    return false;
  }).map(({ message, url }) => url ? message + ' (' + url + ')' : message);
}

async function main() {
  const selected = new Set((process.env.V162_SECTIONS ?? Object.keys(checks).join(','))
    .split(',').map((name) => name.trim()).filter(Boolean));
  assert.ok(selected.size, 'V162_SECTIONS must select at least one section');
  for (const name of selected) assert.ok(Object.hasOwn(checks, name), 'Unknown V162_SECTIONS entry: ' + name);
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), 'Missing smoke test input: ' + file);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v162-interop-smoke-'));
  const appDataDir = path.join(root, 'appdata');
  const localAppDataDir = path.join(root, 'localappdata');
  const userDataDir = path.join(root, 'user-data');
  const consoleErrors = [];
  const pageErrors = [];
  const blockedRequests = [];
  const passed = [];
  let app;
  let page;
  let failure;
  try {
    for (const dir of [appDataDir, localAppDataDir, userDataDir]) fs.mkdirSync(dir);
    const launcher = writeLauncher(userDataDir, appDataDir);
    const env = { ...process.env, APPDATA: appDataDir, LOCALAPPDATA: localAppDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs', '--atelier-no-wintab'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') {
      args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    }
    args.push(launcher, '--user-data-dir=' + userDataDir);
    app = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: root, timeout: 25_000 });
    page = await app.firstWindow({ timeout: 25_000 });
    page.on('console', (entry) => {
      if (entry.type() === 'error') consoleErrors.push({ message: entry.text(), url: entry.location().url });
    });
    page.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
    page.on('requestfailed', (request) => {
      if (request.failure()?.errorText.includes('ERR_BLOCKED_BY_CLIENT') && new URL(request.url()).port === '3000') {
        blockedRequests.push(request.url());
      }
    });
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await app.evaluate(() => globalThis.startInteropSmokeRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
    await createOfflineCanvas(page);

    for (const [name, verify] of Object.entries(checks)) {
      if (!selected.has(name)) continue;
      try {
        await verify({ app, page, userDataDir });
        await shot(page, name);
      } catch (error) {
        if (shotsDir) await shot(page, name + '-failure').catch(() => {});
        throw new Error(name + ' section failed: ' + error.message, { cause: error });
      }
      passed.push(name);
      console.log('PASS ' + name);
    }
  } catch (error) {
    failure = error;
  } finally {
    try {
      if (app) await closeElectron(app, page);
    } catch (error) {
      failure = failure ? new AggregateError([failure, error], 'Smoke run and Electron close failed') : error;
    }
    const consoleFailures = unexpectedConsoleErrors(consoleErrors, blockedRequests);
    try {
      assert.equal(consoleFailures.length, 0, 'Renderer console errors:\n' + consoleFailures.join('\n'));
      assert.equal(pageErrors.length, 0, 'Uncaught renderer errors:\n' + pageErrors.join('\n'));
      if (!failure) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      failure = failure ? new AggregateError([failure, error], 'Smoke run and final checks failed') : error;
    }
    if (failure) {
      console.error('Isolation directory retained: ' + root);
      if (pageErrors.length) console.error('Uncaught renderer errors:\n' + pageErrors.join('\n'));
    }
  }
  if (failure) throw failure;
  console.log('v1.6.2 interop and command smoke passed (' + passed.join(', ') + '; 0 console errors, 0 page errors)');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
