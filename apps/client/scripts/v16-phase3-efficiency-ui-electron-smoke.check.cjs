// Run against a built desktop app: node apps/client/scripts/v16-phase3-efficiency-ui-electron-smoke.check.cjs
// v1.6.0 Phase 3: layer search & multi-filter bar, the local New View (mirror view) panel, the
// visual history panel and workspace presets, in an isolated Electron profile (own APPDATA /
// LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
// Optional: PHASE3_SECTIONS=layers,mirror,history,workspaces runs only those sections.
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
const SHOTS_DIR = process.env.PHASE3_SHOTS || '';
const SECTIONS = new Set((process.env.PHASE3_SECTIONS || 'layers,mirror,history,workspaces').split(',').map((s) => s.trim()));

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});
    app.setPath('downloads', ${JSON.stringify(userDataDir)});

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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase3Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 3 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the Phase 3 smoke renderer:', error);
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
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

// ---------------------------------------------------------------- helpers

const results = [];
const note = (label, detail) => {
  results.push(label);
  console.log(`  ✓ ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

/** Optional screenshots for a visual review (PHASE3_SHOTS=<folder>) */
async function shot(page, name, selector) {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.waitForTimeout(500); // transitions settle first
  const target = selector ? page.locator(selector).first() : page;
  await target.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

async function waitFor(page, check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last && last.ok) return last;
    await page.waitForTimeout(80);
  }
  throw new Error(`Timed out: ${label} (last=${JSON.stringify(last)})`);
}

const layerRows = (page) => page.locator('[role="listbox"] [data-layer-id]');
const rowById = (page, id) => page.locator(`[role="listbox"] [data-layer-id=${JSON.stringify(id)}]`);

/** Layer models (folders included) as the layer panel sees them */
const layerModels = (page) => page.evaluate(() =>
  (window.__debugPixi.layerManager.lastSyncedLayers || []).map((l) => ({
    id: l.id, name: l.name, layerType: l.layerType, parentId: l.parentId ?? null, isVisible: l.isVisible, sortOrder: l.sortOrder,
  })));

async function activeLayerId(page) {
  return page.evaluate(() => document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id') ?? null);
}

async function renameActive(page, name) {
  const id = await activeLayerId(page);
  assert.ok(id, 'a layer is active before renaming');
  await page.evaluate((layerId) => window.dispatchEvent(new CustomEvent('atelier:rename-layer', { detail: { layerId } })), id);
  const input = rowById(page, id).locator('input[type="text"]');
  await input.waitFor({ state: 'visible' });
  await input.fill(name);
  await input.press('Enter');
  await waitFor(page, async () => {
    const models = await layerModels(page);
    return { ok: models.some((l) => l.id === id && l.name === name) };
  }, 5000, `rename ${name}`);
  return id;
}

/** Puts the keyboard focus on the page itself (canvas shortcuts skip text fields) */
async function blurFields(page) {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
}

async function noHorizontalClip(page, selector, label) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const clipped = [...el.querySelectorAll('button, input, span')].filter((c) => {
      const cr = c.getBoundingClientRect();
      return cr.width > 0 && (cr.left < r.left - 0.5 || cr.right > r.right + 0.5);
    }).length;
    return { scroll: el.scrollWidth, client: el.clientWidth, clipped, width: Math.round(r.width) };
  }, selector);
  assert.ok(box, `${label} is on screen`);
  assert.ok(box.scroll <= box.client + 1 && box.clipped === 0, `${label} keeps every control inside (${JSON.stringify(box)})`);
  return box;
}

// ---------------------------------------------------------------- 3.1 layer search & filters

async function verifyLayerSearch(page) {
  const addRaster = page.getByRole('button', { name: 'New Raster Layer', exact: true });
  const addVector = page.getByRole('button', { name: 'New Vector Layer', exact: true });
  await renameActive(page, 'Background paper');
  await addRaster.click();
  await renameActive(page, 'Shading');
  await addVector.click();
  await renameActive(page, 'Vector frame');
  await addRaster.click();
  const inkId = await renameActive(page, 'Ink line');
  // Ctrl+G puts the active layer in a new folder
  await blurFields(page);
  await page.keyboard.press('Control+KeyG');
  const folder = await waitFor(page, async () => {
    const models = await layerModels(page);
    const ink = models.find((l) => l.id === inkId);
    const parent = ink?.parentId ? models.find((l) => l.id === ink.parentId) : null;
    return { ok: Boolean(parent && (parent.layerType === 'group' || parent.layerType === 'folder')), parentId: parent?.id };
  }, 6000, 'Ctrl+G folder');
  const folderRow = rowById(page, folder.parentId);
  await folderRow.getByRole('button', { name: 'Layer Folder', exact: false }).first().click();
  await rowById(page, inkId).waitFor({ state: 'detached' });
  const totalRows = await layerRows(page).count();

  // Ctrl+Shift+F opens the bar with the focus in the field
  await blurFields(page);
  await page.keyboard.press('Control+Shift+KeyF');
  const bar = page.getByTestId('layer-search-bar');
  await bar.waitFor({ state: 'visible' });
  await waitFor(page, async () => ({ ok: await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'layer-search-input') }), 2000, 'search focus');
  const input = page.getByTestId('layer-search-input');
  await input.fill('inkln');
  await rowById(page, inkId).waitFor({ state: 'visible' });
  const count = page.getByTestId('layer-search-count');
  const countText = (await count.textContent()).trim();
  const models = await layerModels(page);
  const total = models.filter((l) => l.layerType !== 'mask').length;
  assert.equal(countText, `1 / ${total}`, 'fuzzy "inkln" finds only Ink line');
  assert.equal(await layerRows(page).count(), 2, 'the match and its folder path are shown');
  assert.equal(await rowById(page, inkId).getAttribute('data-filter-state'), 'match');
  assert.equal(await folderRow.getAttribute('data-filter-state'), 'path', 'the collapsed folder opens as the path');
  assert.equal(await rowById(page, inkId).getAttribute('draggable'), 'false', 'drag reordering is locked while filtering');
  await page.getByTestId('layer-search-drag-locked').waitFor({ state: 'visible' });
  note('layers: Ctrl+Shift+F opens the bar, fuzzy match opens the collapsed folder, drag locked', { count: countText });

  // Typing letters in the field does not trigger tool shortcuts
  const toolBefore = await page.evaluate(() => (() => { const b = document.querySelector('[data-tool-id][aria-pressed="true"], [data-category-id][aria-pressed="true"]'); return b ? (b.getAttribute('data-tool-id') || b.getAttribute('data-category-id')) : null; })());
  await input.fill('');
  await input.type('b');
  const toolAfter = await page.evaluate(() => (() => { const b = document.querySelector('[data-tool-id][aria-pressed="true"], [data-category-id][aria-pressed="true"]'); return b ? (b.getAttribute('data-tool-id') || b.getAttribute('data-category-id')) : null; })());
  assert.equal(toolAfter, toolBefore, 'typing in the search field keeps the current tool');
  await input.fill('');

  // Type chips
  await page.getByTestId('layer-filter-type-folder').click();
  await waitFor(page, async () => ({ ok: (await layerRows(page).count()) === 1 }), 2000, 'folder chip');
  assert.equal(await folderRow.getAttribute('data-filter-state'), 'match');
  await page.getByTestId('layer-filter-type-vector').click();
  await waitFor(page, async () => ({ ok: (await layerRows(page).count()) === 2 }), 2000, 'folder + vector chips (OR)');
  await page.getByTestId('layer-filter-type-folder').click();
  await page.getByTestId('layer-filter-type-vector').click();

  // 僅可見: hide Shading, then filter
  const shadingId = models.find((l) => l.name === 'Shading').id;
  await rowById(page, shadingId).getByRole('button', { name: 'Hide Layer', exact: true }).click();
  await waitFor(page, async () => ({ ok: (await layerModels(page)).find((l) => l.id === shadingId)?.isVisible === false }), 4000, 'hide Shading');
  await page.getByTestId('layer-filter-visible').click();
  await waitFor(page, async () => ({ ok: (await rowById(page, shadingId).count()) === 0 && (await layerRows(page).count()) > 0 }), 2000, 'visible chip');
  await page.getByTestId('layer-filter-visible').click();

  // 參照: make Vector frame the reference layer
  const vectorId = models.find((l) => l.name === 'Vector frame').id;
  await rowById(page, vectorId).click();
  await page.getByRole('button', { name: 'Set as reference layer', exact: false }).first().click();
  await page.getByTestId('layer-filter-reference').click();
  await waitFor(page, async () => ({ ok: (await layerRows(page).count()) === 1 && (await rowById(page, vectorId).count()) === 1 }), 2000, 'reference chip');
  await noHorizontalClip(page, '[data-testid="layer-search-bar"]', 'layer search bar');
  await shot(page, '31-layer-search', '[data-dock-side="right"]');

  // Enter picks the top match; clearing keeps its folder open
  await page.getByTestId('layer-search-clear').click();
  await input.fill('ink');
  await input.press('Enter');
  await waitFor(page, async () => ({ ok: (await activeLayerId(page)) === inkId }), 2000, 'Enter selects the match');
  await page.getByTestId('layer-search-clear').click();
  await waitFor(page, async () => ({ ok: (await layerRows(page).count()) === totalRows + 1 }), 3000, 'cleared list');
  assert.equal(await rowById(page, inkId).getAttribute('draggable'), 'true', 'drag reordering is back after clearing');
  assert.equal(await page.getByTestId('layer-search-drag-locked').count(), 0);

  // Ctrl+Shift+F inside the field closes the bar (with its closing animation)
  await input.focus();
  await page.keyboard.press('Control+Shift+KeyF');
  await bar.waitFor({ state: 'detached', timeout: 3000 });
  // The toggle button opens it again for read-only viewers too (it lives in the always-shown row)
  await page.getByTestId('layer-search-toggle').click();
  await bar.waitFor({ state: 'visible' });
  await page.getByTestId('layer-search-toggle').click();
  await bar.waitFor({ state: 'detached', timeout: 3000 });
  note('layers: type / visible / reference chips, Enter selects, clear restores drag, toggle closes with animation', { rows: totalRows + 1 });
}

// ---------------------------------------------------------------- 3.2 New View (mirror view)

/** Paints a solid square straight into a layer and lets the canvas re-render (as a stroke would) */
async function paintSquare(page, layerId, rect, rgba) {
  await page.evaluate(({ layerId, rect, rgba }) => {
    const lm = window.__debugPixi.layerManager;
    const data = new Uint8Array(rect.w * rect.h * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    lm.writeRegion(layerId, rect.x, rect.y, rect.w, rect.h, data);
    lm.syncPingPong(layerId);
    lm.onStageChange?.();
  }, { layerId, rect, rgba });
}

/** RGBA the mirror view shows for a canvas point (computed with the panel's own fit / flip maths) */
async function mirrorPixel(page, point, canvasSize) {
  return page.evaluate(({ point, canvasSize }) => {
    const root = document.querySelector('[data-testid="mirror-view-panel"]');
    const host = root.querySelector('[data-testid="mirror-view-host"]');
    const canvas = root.querySelector('[data-testid="mirror-view-canvas"]');
    const w = Math.round(host.getBoundingClientRect().width);
    const h = Math.round(host.getBoundingClientRect().height);
    const zoom = Number(root.dataset.zoom) / 100;
    const flip = root.dataset.flip === 'true';
    const fit = Math.min(Math.max(1, w - 16) / canvasSize.w, Math.max(1, h - 16) / canvasSize.h);
    const scale = fit * zoom;
    const a = (flip ? -1 : 1) * scale;
    const e = w / 2 - (a * canvasSize.w) / 2;
    const f = h / 2 - (scale * canvasSize.h) / 2;
    const dpr = canvas.width / w;
    const sx = Math.round((a * point.x + e) * dpr);
    const sy = Math.round((scale * point.y + f) * dpr);
    return Array.from(canvas.getContext('2d').getImageData(sx, sy, 1, 1).data);
  }, { point, canvasSize });
}

const mirrorData = (page) => page.evaluate(() => {
  const root = document.querySelector('[data-testid="mirror-view-panel"]');
  return root ? { ...root.dataset } : null;
});

async function verifyMirrorView(page) {
  const canvasSize = { w: 1200, h: 900 };
  await blurFields(page);
  await page.keyboard.press('Alt+Shift+KeyM');
  const panel = page.getByTestId('mirror-view-panel');
  await panel.waitFor({ state: 'visible' });
  await page.locator('[data-float-group="mirrorView"]:not([data-float-pill])').waitFor();
  const first = await waitFor(page, async () => {
    const d = await mirrorData(page);
    return { ok: Number(d?.proxyFrames) >= 1 && d.proxySize === '512x384', d };
  }, 6000, 'first proxy frame');
  note('mirror: Alt+Shift+M opens it floating, low-res proxy 512×384', { proxy: first.d.proxySize });

  const models = await layerModels(page);
  const target = models.find((l) => l.name === 'Background paper') || models.find((l) => l.layerType === 'raster' && l.isVisible);
  await paintSquare(page, target.id, { x: 80, y: 80, w: 240, h: 240 }, [255, 0, 0, 255]);
  const red = await waitFor(page, async () => {
    const px = await mirrorPixel(page, { x: 200, y: 200 }, canvasSize);
    return { ok: px[0] > 230 && px[1] < 30 && px[2] < 30, px };
  }, 4000, 'red square in the mirror');
  note('mirror: follows a canvas edit live', { px: red.px });

  // Flip: the square moves to the mirrored spot, the main view is untouched
  const mainBefore = await page.evaluate(() => window.__debugPixi.viewport.getState());
  await page.getByTestId('mirror-flip').click();
  await waitFor(page, async () => {
    const px = await mirrorPixel(page, { x: 200, y: 200 }, canvasSize); // same canvas point, drawn on the other side
    const mirrored = await page.evaluate(() => document.querySelector('[data-testid="mirror-view-panel"]').dataset.flip);
    return { ok: mirrored === 'true' && px[0] > 230 && px[1] < 30, px };
  }, 3000, 'flipped square');
  const unflippedSpot = await page.evaluate(({ canvasSize }) => {
    // where the square sat before the flip now shows the other side of the canvas (the paper)
    const root = document.querySelector('[data-testid="mirror-view-panel"]');
    const host = root.querySelector('[data-testid="mirror-view-host"]').getBoundingClientRect();
    const canvas = root.querySelector('[data-testid="mirror-view-canvas"]');
    const fit = Math.min((host.width - 16) / canvasSize.w, (host.height - 16) / canvasSize.h);
    const x = Math.round((host.width / 2 - fit * canvasSize.w / 2 + 200 * fit) * canvas.width / host.width);
    const y = Math.round((host.height / 2 - fit * canvasSize.h / 2 + 200 * fit) * canvas.width / host.width);
    return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
  }, { canvasSize });
  assert.ok(!(unflippedSpot[0] > 230 && unflippedSpot[1] < 30), `the unflipped spot no longer shows the square (${unflippedSpot})`);
  const mainAfter = await page.evaluate(() => window.__debugPixi.viewport.getState());
  assert.deepEqual(mainAfter, mainBefore, 'flipping the mirror leaves the main view alone');

  // Rec.709 value check: pure red reads as grey 127
  await page.getByTestId('mirror-gray').click();
  const gray = await waitFor(page, async () => {
    const px = await mirrorPixel(page, { x: 200, y: 200 }, canvasSize);
    return { ok: Math.abs(px[0] - px[1]) <= 2 && Math.abs(px[1] - px[2]) <= 2 && Math.abs(px[0] - 127) <= 6, px };
  }, 3000, 'grey value');
  note('mirror: horizontal flip (main view unchanged) and Rec.709 grey (red → 127)', { gray: gray.px });
  await page.getByTestId('mirror-guides').click();
  await shot(page, '32-mirror-gray-guides', '[data-float-group="mirrorView"]:not([data-float-pill])');
  await page.getByTestId('mirror-guides').click();

  // Paper off: transparent areas show the checkerboard; guides draw over the canvas
  await page.getByTestId('mirror-paper').click();
  const checker = await waitFor(page, async () => {
    const samples = [];
    for (const x of [700, 740, 780, 820, 860]) samples.push(await mirrorPixel(page, { x, y: 680 }, canvasSize));
    const greys = samples.map((s) => s[0]);
    return { ok: samples.every((s) => s[3] === 255 && Math.abs(s[0] - s[1]) <= 2) && greys.some((v) => v >= 200) && greys.some((v) => v < 220), greys };
  }, 4000, 'checkerboard without paper');
  await page.getByTestId('mirror-paper').click();
  const drawsBefore = Number((await mirrorData(page)).draws);
  await page.getByTestId('mirror-guides').click();
  await waitFor(page, async () => {
    const d = await mirrorData(page);
    return { ok: d.guides === 'true' && Number(d.draws) > drawsBefore };
  }, 2000, 'guides drawn');
  await page.getByTestId('mirror-guides').click();
  await page.getByTestId('mirror-gray').click();
  note('mirror: paper off shows the checkerboard, guides toggle', { checker: checker.greys });

  // Throttle: a burst of edits refreshes the proxy at ≤ 20 fps, one shared render per refresh
  await page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    window.__phase3RenderCount = 0;
    const original = lm.renderNavigatorFrame;
    lm.renderNavigatorFrame = function (...args) { window.__phase3RenderCount++; return original.apply(this, args); };
    window.__phase3RestoreRender = () => { lm.renderNavigatorFrame = original; };
  });
  // The navigator stays open too (it shares the proxy cache instead of keeping its own)
  const before = await mirrorData(page);
  const started = Date.now();
  for (let i = 0; i < 45; i++) {
    await paintSquare(page, target.id, { x: 400 + (i % 15) * 20, y: 500, w: 16, h: 16 }, [0, 0, 255, 255]);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(150);
  const elapsed = (Date.now() - started) / 1000;
  const after = await mirrorData(page);
  const frames = Number(after.proxyFrames) - Number(before.proxyFrames);
  const renders = await page.evaluate(() => { window.__phase3RestoreRender(); return window.__phase3RenderCount; });
  const fps = frames / elapsed;
  assert.ok(frames >= 5, `the proxy kept up with the edits (${frames} frames)`);
  assert.ok(fps <= 20.5, `proxy refresh ${fps.toFixed(1)} fps stays within 20 fps`);
  // Each consumer only re-renders when the layers changed since the cached frame: at most the
  // mirror's 20 fps plus the navigator's ~6.7 fps refreshes
  assert.ok(renders / elapsed <= 28, `proxy renders ${(renders / elapsed).toFixed(1)}/s stay within both refresh budgets`);
  note('mirror: proxy refresh throttled, the navigator shares its cache', { frames, seconds: Number(elapsed.toFixed(2)), fps: Number(fps.toFixed(1)), renders });

  // Independent zoom / pan: view changes redraw the cached proxy, never re-render it
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    window.__phase3RenderCount = 0;
    const original = lm.renderNavigatorFrame;
    lm.renderNavigatorFrame = function (...args) { window.__phase3RenderCount++; return original.apply(this, args); };
    window.__phase3RestoreRender = () => { lm.renderNavigatorFrame = original; };
  });
  const drawsBeforeView = Number((await mirrorData(page)).draws);
  const hostBox = await page.getByTestId('mirror-view-host').boundingBox();
  await page.mouse.move(hostBox.x + hostBox.width * 0.3, hostBox.y + hostBox.height * 0.4);
  await page.mouse.wheel(0, -240);
  await waitFor(page, async () => ({ ok: Number((await mirrorData(page)).zoom) > 100 }), 2000, 'wheel zoom');
  await page.getByTestId('mirror-zoom-in').click();
  const zoomed = Number((await mirrorData(page)).zoom);
  await page.mouse.move(hostBox.x + hostBox.width / 2, hostBox.y + hostBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(hostBox.x + hostBox.width / 2 + 40, hostBox.y + hostBox.height / 2 + 10, { steps: 4 });
  await page.mouse.up();
  await page.getByTestId('mirror-fit').click();
  await waitFor(page, async () => ({ ok: (await mirrorData(page)).zoom === '100' }), 2000, 'fit');
  assert.deepEqual(await page.evaluate(() => window.__debugPixi.viewport.getState()), mainBefore, 'mirror zoom / pan never move the main view');
  await page.getByTestId('mirror-flip').click();
  await page.getByTestId('mirror-guides').click();
  await page.getByTestId('mirror-guides').click();
  await page.getByTestId('mirror-flip').click();
  await page.waitForTimeout(120);
  const viewRenders = await page.evaluate(() => { window.__phase3RestoreRender(); return window.__phase3RenderCount; });
  const viewDraws = Number((await mirrorData(page)).draws) - drawsBeforeView;
  assert.equal(viewRenders, 0, 'zoom, pan, flip and guides re-render nothing in Pixi');
  assert.ok(viewDraws > 0, 'they only redraw the 2D view');
  note('mirror: wheel / button zoom, drag pan, fit, flip — 0 Pixi renders, main view untouched', { zoomed, draws: viewDraws });

  // Dock, float again, minimize to a pill and expand
  const floatWin = page.locator('[data-float-group="mirrorView"]:not([data-float-pill])');
  await floatWin.getByRole('button', { name: 'Panel position', exact: true }).first().click();
  await page.getByRole('menuitemradio', { name: 'Dock right', exact: true }).click();
  await page.locator('[data-dock-side="right"] [data-testid="mirror-view-panel"]').waitFor();
  await waitFor(page, async () => ({ ok: Number((await mirrorData(page))?.proxyFrames) >= 1 }), 4000, 'docked proxy');
  await page.locator('[data-dock-side="right"] [data-panel="mirrorView"]').getByRole('button', { name: 'Panel position', exact: true }).first().click();
  const floatItem = page.getByRole('menuitemradio', { name: 'Float window', exact: true });
  await floatItem.click();
  await floatWin.waitFor();
  await page.locator('[data-dock-minimize-pill="mirrorView"]').click();
  const pill = page.locator('[data-float-pill="mirrorView"]');
  await pill.waitFor();
  assert.equal(await page.getByTestId('mirror-view-panel').count(), 0, 'minimized: the panel (and its proxy refresh) is gone');
  await pill.locator('[data-pill-panel="mirrorView"]').click();
  await page.getByTestId('mirror-view-panel').waitFor();
  note('mirror: docks right, floats again, minimizes to a pill and expands');

  // Leave it closed for the next sections
  await blurFields(page);
  await page.keyboard.press('Alt+Shift+KeyM');
  await page.getByTestId('mirror-view-panel').waitFor({ state: 'detached' });
}

// ---------------------------------------------------------------- 3.3 history panel

async function setView(page, centerX, centerY, zoom) {
  await page.evaluate(({ centerX, centerY, zoom }) => {
    const { app, viewport } = window.__debugPixi;
    viewport.setState({ zoom, rotation: 0 });
    const rect = app.canvas.getBoundingClientRect();
    const host = (document.querySelector('.atelier-canvas-viewport') || app.canvas).getBoundingClientRect();
    const p = viewport.canvasToScreen(centerX, centerY);
    viewport.panBy(host.left + host.width / 2 - (rect.left + p.x), host.top + host.height / 2 - (rect.top + p.y));
  }, { centerX, centerY, zoom });
  await page.waitForTimeout(80);
}

async function toClient(page, x, y) {
  return page.evaluate(({ x, y }) => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    const p = viewport.canvasToScreen(x, y);
    return { x: rect.left + p.x, y: rect.top + p.y };
  }, { x, y });
}

async function inkInRect(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    let n = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 8) n++;
    return n;
  }, { layerId, rect });
}

const historyData = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-testid="history-panel"]');
  return el ? { current: Number(el.dataset.historyCurrent), undo: Number(el.dataset.historyUndo), redo: Number(el.dataset.historyRedo) } : null;
});

async function verifyHistoryPanel(page) {
  await blurFields(page);
  await page.keyboard.press('Alt+Shift+KeyH');
  const panel = page.getByTestId('history-panel');
  await panel.waitFor({ state: 'visible' });
  const layerId = await activeLayerId(page);
  const start = await historyData(page);

  // Four brush strokes on the active layer, each in its own band
  await page.keyboard.press('KeyB');
  await setView(page, 600, 450, 0.6);
  const bands = [120, 300, 480, 660];
  for (const y of bands) {
    const a = await toClient(page, 300, y);
    const b = await toClient(page, 900, y);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 12, a.y, { steps: 1 });
    await page.mouse.up();
    await page.waitForTimeout(120);
  }
  const drawn = await waitFor(page, async () => {
    const d = await historyData(page);
    return { ok: d.undo === start.undo + 4 && d.current === d.undo, d };
  }, 8000, 'four strokes in the history');
  const lastRow = page.getByTestId(`history-row-${drawn.d.current}`);
  const lastText = (await lastRow.textContent()) || '';
  assert.match(lastText, /Stroke/, 'the step is labelled in the UI language');
  assert.equal(await lastRow.getAttribute('aria-current'), 'step');
  const band = (y) => ({ x: 280, y: y - 30, w: 640, h: 60 });
  for (const y of bands) assert.ok(await inkInRect(page, layerId, band(y)) > 50, `stroke at y=${y} is on the layer`);
  const memoryText = (await page.getByTestId('history-memory').textContent()).trim();
  assert.match(memoryText, /^Memory \d/, 'memory use is shown');
  note('history: Alt+Shift+H opens it, 4 strokes listed with label / layer / time / size', { steps: drawn.d.undo, memory: memoryText });

  // One click two rows up: two strokes undone in one go
  await page.getByTestId(`history-row-${drawn.d.current - 2}`).click();
  const back = await waitFor(page, async () => {
    const d = await historyData(page);
    return { ok: d.current === drawn.d.current - 2 && d.redo === 2, d };
  }, 8000, 'jump back two steps');
  await waitFor(page, async () => ({ ok: (await inkInRect(page, layerId, band(660))) === 0 && (await inkInRect(page, layerId, band(480))) === 0 }), 5000, 'last two strokes gone');
  assert.ok(await inkInRect(page, layerId, band(300)) > 50, 'earlier strokes stay');
  assert.equal(await page.getByTestId(`history-row-${drawn.d.current}`).getAttribute('data-history-state'), 'undone');
  await shot(page, '33-history', '[data-dock-side="left"]');

  // Click the last (dimmed) row: both redone
  await page.getByTestId(`history-row-${drawn.d.current}`).click();
  await waitFor(page, async () => {
    const d = await historyData(page);
    return { ok: d.current === drawn.d.current && d.redo === 0 };
  }, 8000, 'jump forward');
  await waitFor(page, async () => ({ ok: (await inkInRect(page, layerId, band(660))) > 50 }), 5000, 'strokes back');
  note('history: one click undoes 2 steps, one click redoes them (pixels checked)', { current: back.d.current });

  // Ctrl+Z / Ctrl+Y show up in the timeline too
  await blurFields(page);
  await page.keyboard.press('Control+KeyZ');
  await waitFor(page, async () => ({ ok: (await historyData(page)).current === drawn.d.current - 1 }), 5000, 'Ctrl+Z in the panel');
  await page.keyboard.press('Control+KeyY');
  await waitFor(page, async () => ({ ok: (await historyData(page)).current === drawn.d.current }), 5000, 'Ctrl+Y in the panel');
  await noHorizontalClip(page, '[data-testid="history-footer"]', 'history footer');
  note('history: keyboard undo / redo stay in sync with the timeline');
  await page.keyboard.press('Alt+Shift+KeyH');
  await panel.waitFor({ state: 'detached' });
}

// ---------------------------------------------------------------- 3.3 workspace presets

async function openWindowMenu(page) {
  await page.locator('header button[title="Window"][aria-haspopup="menu"]').first().click();
}

const panelShown = (page, id) => page.evaluate((panelId) => Boolean(document.querySelector(`[data-panel="${panelId}"], [data-float-group="${panelId}"]:not([data-float-pill])`)), id);

async function verifyWorkspaces(page) {
  // Exports are caught in the page (the desktop app has no download handler)
  await page.evaluate(() => {
    window.__phase3Downloads = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.href.startsWith('blob:') && this.download) {
        window.__phase3Downloads.push({ name: this.download, href: this.href });
        return;
      }
      return click.call(this);
    };
  });

  // Window menu: built-in workspaces in one click
  await openWindowMenu(page);
  await page.getByTestId('window-workspace-animation').click();
  await page.locator('.atelier-timeline').first().waitFor({ state: 'visible' });
  await page.locator('[data-dock-side="left"] [data-panel="history"]').waitFor();
  await page.getByTestId('history-panel').waitFor();
  await openWindowMenu(page);
  await page.getByTestId('window-workspace-collab').click();
  await page.locator('[data-dock-side="right"] [data-panel="members"]').waitFor();
  await page.locator('[data-dock-side="bottom"] [data-panel="oplog"]').waitFor();
  assert.equal(await panelShown(page, 'history'), false, 'switching workspaces closes what the new one does not use');
  note('workspaces: window menu switches 逐格動畫 (timeline + history) and 多人繪茶 (members + log)');

  // The manager
  await openWindowMenu(page);
  await page.getByTestId('window-workspace-manage').click();
  const dialog = page.getByTestId('workspace-presets');
  await dialog.waitFor({ state: 'visible' });
  await page.getByTestId('workspace-builtin-comic').click();
  await page.locator('[data-panel="subView"]').waitFor();
  assert.equal(await page.getByTestId('workspace-builtin-comic').getAttribute('aria-pressed'), 'true');
  assert.match(await page.getByTestId('workspace-status').textContent(), /Applied/);

  // Save the current layout (with the mirror view floating) as my own workspace
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await blurFields(page);
  await page.keyboard.press('Alt+Shift+KeyM');
  await page.getByTestId('mirror-view-panel').waitFor();
  await openWindowMenu(page);
  await page.getByTestId('window-workspace-manage').click();
  await dialog.waitFor({ state: 'visible' });
  await page.getByTestId('workspace-save-name').fill('Smoke board');
  await page.getByTestId('workspace-save').click();
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Smoke board"]').waitFor();
  await page.getByTestId('workspace-builtin-illustration').click();
  await page.getByTestId('mirror-view-panel').waitFor({ state: 'detached' });
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Smoke board"] [data-testid="workspace-custom-apply"]').click();
  await page.getByTestId('mirror-view-panel').waitFor();
  assert.equal(await panelShown(page, 'subView'), true, 'the saved workspace brings its panels back');
  note('workspaces: save current layout, switch away, apply it again');

  // Export: a .lumina-workspace.json with the layout and nothing device-specific
  await page.getByTestId('workspace-export-current').click();
  const exported = await waitFor(page, async () => {
    const list = await page.evaluate(() => window.__phase3Downloads);
    return { ok: list.length > 0, list };
  }, 3000, 'export download');
  const file = await page.evaluate(async (href) => JSON.parse(await (await fetch(href)).text()), exported.list[0].href);
  assert.ok(exported.list[0].name.endsWith('.lumina-workspace.json'), exported.list[0].name);
  assert.equal(file.format, 'lumina-workspace');
  assert.equal(file.version, 1);
  assert.equal('desktopMode' in file.layout, false);
  assert.equal(file.layout.panels.mirrorView.visible, true);

  // Import: a modified file is added and applied; a wrong file is refused with a message
  const modified = { ...file, name: 'Imported board', layout: { ...file.layout, panels: { ...file.layout.panels, mirrorView: { ...file.layout.panels.mirrorView, visible: false }, history: { ...file.layout.panels.history, visible: true } } } };
  await page.getByTestId('workspace-import-input').setInputFiles({ name: 'imported.lumina-workspace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(modified)) });
  await page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Imported board"]').waitFor();
  await page.getByTestId('mirror-view-panel').waitFor({ state: 'detached' });
  await page.getByTestId('history-panel').waitFor();
  assert.match(await page.getByTestId('workspace-status').textContent(), /Imported "Imported board"/);
  await page.getByTestId('workspace-import-input').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"other","version":1}') });
  await waitFor(page, async () => ({ ok: (await page.getByTestId('workspace-status').getAttribute('data-tone')) === 'error' }), 3000, 'bad file refused');
  assert.match(await page.getByTestId('workspace-status').textContent(), /Not a Lumina Drift workspace file/);
  await shot(page, '33-workspaces-dialog');
  note('workspaces: export .lumina-workspace.json, import applies it, a wrong file is refused', { file: exported.list[0].name });

  // Delete (two clicks), restore the default layout, close with the exit animation
  const smoke = page.locator('[data-testid="workspace-custom-item"][data-workspace-name="Smoke board"]');
  await smoke.getByTestId('workspace-custom-remove').click();
  await smoke.getByTestId('workspace-custom-remove').click();
  await smoke.waitFor({ state: 'detached' });
  await page.getByTestId('workspace-restore-default').click();
  await waitFor(page, async () => ({ ok: !(await panelShown(page, 'history')) && !(await panelShown(page, 'subView')) }), 3000, 'default layout');
  const box = await page.locator('.atelier-modal').boundingBox();
  const vp = page.viewportSize();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, `the dialog fits the window (${JSON.stringify(box)})`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_workspace_presets_v1')).map((p) => p.name)), ['Imported board']);
  note('workspaces: delete, restore default layout, dialog fits and closes');
}

// ---------------------------------------------------------------- long locale + small window: nothing clipped

async function verifyJapaneseCompact(page) {
  await page.locator('header button[aria-label="Preferences"]').click();
  await page.getByRole('button', { name: /日本語/ }).first().click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await page.locator('[aria-modal="true"]').waitFor({ state: 'detached' }).catch(() => {});
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.waitForTimeout(300);
  const checks = {};
  await blurFields(page);
  await page.keyboard.press('Control+Shift+KeyF');
  await page.getByTestId('layer-search-bar').waitFor();
  checks.search = await noHorizontalClip(page, '[data-testid="layer-search-bar"]', 'ja-JP layer search bar');
  await page.getByTestId('layer-search-toggle').click();
  await blurFields(page);
  await page.keyboard.press('Alt+Shift+KeyM');
  await page.getByTestId('mirror-view-panel').waitFor();
  checks.mirror = await noHorizontalClip(page, '.atelier-mirror-bar', 'ja-JP mirror toolbar');
  await page.keyboard.press('Alt+Shift+KeyM');
  await page.keyboard.press('Alt+Shift+KeyH');
  await page.getByTestId('history-panel').waitFor();
  checks.history = await noHorizontalClip(page, '[data-testid="history-footer"]', 'ja-JP history footer');
  await page.keyboard.press('Alt+Shift+KeyH');
  await page.locator('header button[aria-haspopup="menu"]').filter({ hasText: 'ウィンドウ' }).first().click();
  await page.getByTestId('window-workspace-manage').click();
  await page.getByTestId('workspace-presets').waitFor();
  const modal = await page.evaluate(() => {
    const m = document.querySelector('.atelier-modal').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.atelier-modal button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
    const out = buttons.filter((r) => r.left < m.left - 0.5 || r.right > m.right + 0.5 || r.bottom > m.bottom + 0.5).length;
    return { w: Math.round(m.width), h: Math.round(m.height), bottom: Math.round(m.bottom), vh: innerHeight, out };
  });
  assert.equal(modal.out, 0, `every dialog button inside the dialog (${JSON.stringify(modal)})`);
  assert.ok(modal.bottom <= modal.vh, 'the dialog fits the window height');
  checks.modal = modal;
  await shot(page, '33-workspaces-ja-1024');
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-presets').waitFor({ state: 'detached' });
  note('ja-JP at 1024×700: search bar, mirror toolbar, history footer and workspace dialog unclipped', checks);
}

// ---------------------------------------------------------------- main

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase3-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;
  try {
    const launcher = writeLauncher(userDataDir);
    const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    args.push(launcher, `--user-data-dir=${userDataDir}`);
    electronApp = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });
    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await electronApp.evaluate(() => globalThis.startPhase3Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1200');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('900');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
    await layerRows(page).first().waitFor({ state: 'visible' });

    if (SECTIONS.has('layers')) await verifyLayerSearch(page);
    if (SECTIONS.has('mirror')) await verifyMirrorView(page);
    if (SECTIONS.has('history')) await verifyHistoryPanel(page);
    if (SECTIONS.has('workspaces')) {
      await verifyWorkspaces(page);
      await verifyJapaneseCompact(page);
    }
  } catch (err) {
    console.error('[Phase3 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
    throw err;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  assert.equal(consoleErrors.length, 0, `Renderer console errors:\n${consoleErrors.join('\n')}`);
  assert.equal(pageErrors.length, 0, `Uncaught renderer errors:\n${pageErrors.join('\n')}`);
  console.log(`v1.6 Phase 3 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
