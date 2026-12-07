// Run against a built desktop app: node apps/client/scripts/v16-r4-bigfill-dialogs-electron-smoke.check.cjs
// v1.6.0 round 4: ColorDrop gap closing on a 13000 × 7000 canvas (the tiled fill path), gap closing 0
// leaking for comparison, and dialogs opened from the layers panel in its own window (delete confirmation,
// ruler window) showing in that window — in an isolated Electron profile (own APPDATA / LOCALAPPDATA /
// --user-data-dir, PORT=0, Port 3000 blocked). Optional: R4_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.R4_SHOTS || '';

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

    // Capture the system clipboard instead of overwriting the desktop's real one
    globalThis.__clipWrites = [];
    const electronModule = require('electron');
    Object.defineProperty(electronModule.clipboard, 'write', { configurable: true, writable: true, value: async (items) => { globalThis.__clipWrites.push(items); } });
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

async function shot(page, name, selector) {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.waitForTimeout(500);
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
  throw new Error(`Timed out: ${label} (last=${JSON.stringify(last).slice(0, 400)})`);
}

const layerRows = (page) => page.locator('[role="listbox"] [data-layer-id]');

async function activeLayerId(page) {
  return page.evaluate(() => document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id') ?? null);
}

async function blurFields(page) {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
}

async function waitForModalsClosed(page) {
  await page.locator('[aria-modal="true"]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(250);
}

/** React-controlled range input: set its value the way a drag would */
async function setRange(locator, value) {
  await locator.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function noHorizontalClip(page, selector, label) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const clipped = [...el.querySelectorAll('button, input, select, span, canvas')].filter((c) => {
      const cr = c.getBoundingClientRect();
      return cr.width > 0 && (cr.left < r.left - 0.5 || cr.right > r.right + 0.5);
    }).length;
    const offscreen = r.left < -0.5 || r.right > innerWidth + 0.5;
    return { scroll: el.scrollWidth, client: el.clientWidth, clipped, offscreen, width: Math.round(r.width) };
  }, selector);
  assert.ok(box, `${label} is on screen`);
  assert.ok(box.scroll <= box.client + 1 && box.clipped === 0 && !box.offscreen, `${label} keeps every control inside (${JSON.stringify(box)})`);
  return box;
}

async function setView(page, centerX, centerY, zoom) {
  await page.evaluate(({ centerX, centerY, zoom }) => {
    const { app, viewport } = window.__debugPixi;
    viewport.setState({ zoom, rotation: 0 });
    const rect = app.canvas.getBoundingClientRect();
    const host = (document.querySelector('.atelier-canvas-viewport') || app.canvas).getBoundingClientRect();
    const p = viewport.canvasToScreen(centerX, centerY);
    viewport.panBy(host.left + host.width / 2 - (rect.left + p.x), host.top + host.height / 2 - (rect.top + p.y));
    const s = viewport.getState();
    if (typeof s.panX === 'number') viewport.setState({ panX: Math.round(s.panX), panY: Math.round(s.panY) });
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


// ---------------------------------------------------------------- round 4 setup

const CANVAS_W = 13000;
const CANVAS_H = 7000;
const popupErrors = [];
/** An open square of black line art on the first layer: 4 px lines, a 10 px gap in the right side, across tile edges */
const SQ = { x0: 6000, y0: 3000, x1: 8000, y1: 4500, t: 4, gapY0: 3700, gapY1: 3710 };
const INNER = (SQ.x1 - SQ.x0 - 2 * SQ.t) * (SQ.y1 - SQ.y0 - 2 * SQ.t);

function dockIds(page, side) {
  return page.evaluate((side) => [...document.querySelectorAll(`[data-dock-side="${side}"] [data-dock-leader]`)].flatMap((s) => {
    const tabs = [...s.querySelectorAll('[data-dock-tab]')].map((b) => b.getAttribute('data-dock-tab'));
    return tabs.length ? tabs : [s.getAttribute('data-dock-leader')];
  }), side);
}

async function waitPopup(app, trigger) {
  const [popup] = await Promise.all([app.waitForEvent('window', { timeout: 15_000 }), trigger()]);
  popup.on('console', (msg) => { if (msg.type() === 'error') popupErrors.push(msg.text()); });
  popup.on('pageerror', (error) => popupErrors.push(error.message));
  return popup;
}

function childWindows(app) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter((w) => w.getParentWindow())
    .map((w) => ({ title: w.getTitle(), bounds: w.getBounds() })));
}

async function openPanelMenu(page, id) {
  const tab = page.locator(`[data-dock-tab="${id}"]`).first();
  if (await tab.count()) await tab.click();
  await page.locator(`[data-dock-group="${id}"] button[title="Dock or float"], [data-dock-leader]:has([data-dock-tab="${id}"]) button[title="Dock or float"]`).first().click();
  const item = page.locator(`[data-panel-popout-open="${id}"]`);
  await item.waitFor({ state: 'visible' });
  return item;
}


/** Watches one ColorDrop: the jelly drop while dragging, the ripple and the spreading fill after release */
async function startDropRecorder(page) {
  await page.evaluate(() => {
    const rec = { blob: [], ripple: 0, spread: [] };
    window.__r4 = rec;
    const overlay = document.querySelector('[data-color-drop-overlay]');
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches?.('[data-color-drop-pending]')) rec.ripple++;
    }).observe(overlay, { childList: true, subtree: true });
    const { viewport } = window.__debugPixi;
    const tick = () => {
      if (window.__r4 !== rec) return;
      const blob = document.querySelector('[data-color-drop-blob]');
      if (blob) rec.blob.push({ s: Number(blob.dataset.jellyStretch || 0), a: Number(blob.dataset.jellyAngle || 0), k: Number(blob.dataset.jellyScale || 1) });
      const findSpread = (node) => {
        if (!node || !Array.isArray(node.children)) return null;
        for (const child of node.children) {
          if (child.label === 'colorDropSpread') return child;
          const nested = findSpread(child);
          if (nested) return nested;
        }
        return null;
      };
      const holder = findSpread(viewport.canvasContainer);
      if (holder) {
        const [sprite, , reveal] = holder.children;
        const b = reveal.getLocalBounds();
        rec.spread.push({
          r: Math.round((b.maxX - b.minX) / 2),
          area: [Math.round(sprite.x), Math.round(sprite.y), Math.round(sprite.x + sprite.width), Math.round(sprite.y + sprite.height)],
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const stopDropRecorder = (page) => page.evaluate(() => { const r = window.__r4; window.__r4 = null; return r; });

async function swatchPoint(page) {
  const swatch = page.locator('[data-color-drop-source="studio"]').first();
  await swatch.waitFor({ state: 'visible' });
  await swatch.hover();
  await page.waitForTimeout(250);
  const b = await swatch.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function setGapSetting(page, value) {
  await page.locator('header button[aria-label="Preferences"]').click();
  await page.locator('[data-settings-tab="drawing"]').click();
  const section = page.locator('[data-setting-section="colordrop"]');
  await section.scrollIntoViewIfNeeded();
  await section.waitFor({ state: 'visible' });
  await setRange(page.locator('input[data-setting="colordrop-gap"]'), value);
  await waitFor(page, async () => ({ ok: (await section.locator('[data-colordrop-gap-value]').getAttribute('data-colordrop-gap-value')) === String(value) }), 3000, 'gap setting shown');
  const box = await noHorizontalClip(page, '[data-setting-section="colordrop"]', 'ColorDrop settings');
  await shot(page, 'r4-colordrop-settings', '[data-setting-section="colordrop"]');
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  return box;
}


// ---------------------------------------------------------------- round 4 sections

/** Pixels on the layer inside a rect, and their bounds (never the whole 13000 × 7000 layer at once) */
async function regionFill(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    let n = 0;
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    for (let i = 0; i < rect.w * rect.h; i++) {
      if (px[i * 4 + 3] < 128) continue;
      n++;
      const x = rect.x + (i % rect.w);
      const y = rect.y + Math.floor(i / rect.w);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { n, box: [minX, minY, maxX, maxY] };
  }, { layerId, rect });
}

/** Bounds of the 256 px tiles the layer has paint in (the whole layer, without reading it) */
const tileExtent = (page, layerId) => page.evaluate((id) => {
  const tiles = window.__debugPixi.layerManager.occupiedTiles(id) ?? [];
  if (!tiles.length) return { tiles: 0 };
  const xs = tiles.map((t) => t.col);
  const ys = tiles.map((t) => t.row);
  return { tiles: tiles.length, tx: [Math.min(...xs), Math.max(...xs)], ty: [Math.min(...ys), Math.max(...ys)] };
}, layerId);

async function dragColorTo(page, target, fast = true) {
  const start = await swatchPoint(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 2);
  await page.waitForTimeout(120);
  const steps = fast ? 10 : 8;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(start.x + (target.x - start.x) * i / steps, start.y + (target.y - start.y) * i / steps);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(260);
  await page.mouse.up();
  return Date.now();
}

async function verifyBigCanvasGapFill(page) {
  const snap = await page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    return { w: lm.canvasWidth, h: lm.canvasHeight, full: lm.allowFullCanvasTextures };
  });
  assert.equal(snap.w, CANVAS_W);
  assert.equal(snap.h, CANVAS_H);
  const lineLayer = await activeLayerId(page);
  await page.evaluate(({ id, SQ }) => {
    const lm = window.__debugPixi.layerManager;
    const ink = (x, y, w, h) => {
      const d = new Uint8Array(w * h * 4);
      for (let i = 3; i < d.length; i += 4) d[i] = 255;
      lm.writeRegion(id, x, y, w, h, d);
    };
    ink(SQ.x0, SQ.y0, SQ.x1 - SQ.x0, SQ.t);
    ink(SQ.x0, SQ.y1 - SQ.t, SQ.x1 - SQ.x0, SQ.t);
    ink(SQ.x0, SQ.y0, SQ.t, SQ.y1 - SQ.y0);
    ink(SQ.x1 - SQ.t, SQ.y0, SQ.t, SQ.gapY0 - SQ.y0);
    ink(SQ.x1 - SQ.t, SQ.gapY1, SQ.t, SQ.y1 - SQ.gapY1);
    lm.syncPingPong?.(id);
  }, { id: lineLayer, SQ });
  const idsBefore = await layerRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-layer-id')));
  await page.getByTestId('layer-add-raster').click();
  const added = await waitFor(page, async () => {
    const ids = await layerRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-layer-id')));
    const fresh = ids.find((id) => !idsBefore.includes(id));
    return { ok: Boolean(fresh), fresh, active: await activeLayerId(page) };
  }, 8000, 'new colour layer');
  if (added.active !== added.fresh) await page.locator(`[role="listbox"] [data-layer-id="${added.fresh}"]`).first().click({ position: { x: 60, y: 12 } });
  const fillLayer = (await waitFor(page, async () => { const id = await activeLayerId(page); return { ok: id === added.fresh, id }; }, 5000, 'colour layer selected')).id;
  await setGapSetting(page, 6);
  await setView(page, (SQ.x0 + SQ.x1) / 2, (SQ.y0 + SQ.y1) / 2, 0.34);
  const target = await toClient(page, SQ.x0 + 500, SQ.y0 + 400);
  const box = { x: SQ.x0 - 400, y: SQ.y0 - 400, w: SQ.x1 - SQ.x0 + 800, h: SQ.y1 - SQ.y0 + 800 };

  await startDropRecorder(page);
  const released = await dragColorTo(page, target);
  await waitFor(page, async () => { const c = await regionFill(page, fillLayer, box); return { ok: c.n > INNER * 0.5, c }; }, 60_000, '13000 × 7000 gap fill landed');
  const ms = Date.now() - released;
  await page.waitForTimeout(200);
  const rec = await stopDropRecorder(page);
  const c = await regionFill(page, fillLayer, box);
  const ext = await tileExtent(page, fillLayer);
  assert.ok(c.n >= INNER * 0.99 && c.n <= INNER * 1.01, `the open square fills without leaking (${c.n} px vs ${INNER} inside)`);
  assert.ok(c.box[0] >= SQ.x0 && c.box[1] >= SQ.y0 && c.box[2] <= SQ.x1 + 8 && c.box[3] <= SQ.y1, `stays inside the line art (${c.box})`);
  assert.ok(ext.tx[0] >= Math.floor(SQ.x0 / 256) && ext.tx[1] <= Math.floor((SQ.x1 + 8) / 256) &&
    ext.ty[0] >= Math.floor(SQ.y0 / 256) && ext.ty[1] <= Math.floor(SQ.y1 / 256), `no paint anywhere else on the layer (${JSON.stringify(ext)})`);
  assert.ok(rec.ripple >= 1, 'the ripple showed while the area was worked out');
  assert.ok(rec.spread.length >= 3, `the spread played (${rec.spread.length} frames)`);
  const area = rec.spread[0].area;
  assert.ok(area[0] >= SQ.x0 - 4 && area[2] <= SQ.x1 + 12 && area[1] >= SQ.y0 - 4 && area[3] <= SQ.y1 + 4, `spread only inside the fill area (${area})`);
  note(`ColorDrop on a ${CANVAS_W} × ${CANVAS_H} canvas (tiled fill): open square with a 10 px gap, gap closing 6, fills only the square`,
    { fullCanvasTextures: snap.full, filled: c.n, inner: INNER, box: c.box, tiles: ext, msUntilPainted: ms, spreadFrames: rec.spread.length, area });
  await shot(page, 'r4-big-gap-fill');

  // Gap closing 0 on the same canvas: the plain tiled fill runs out through the gap
  const undo = await page.evaluate(() => window.__debugPixi.undo.getUndoCount());
  await page.keyboard.press('Control+z');
  await waitFor(page, async () => ({ ok: (await page.evaluate(() => window.__debugPixi.undo.getUndoCount())) === undo - 1 }), 10_000, 'undo');
  await waitFor(page, async () => { const t = await tileExtent(page, fillLayer); return { ok: !t.tiles, t }; }, 15_000, 'fill undone');
  await setGapSetting(page, 0);
  const released2 = await dragColorTo(page, target, false);
  const leaked = await waitFor(page, async () => {
    const t = await tileExtent(page, fillLayer);
    return { ok: t.tiles > 1000, t };
  }, 120_000, 'gap closing off leaks over the canvas');
  note(`gap closing 0 on ${CANVAS_W} × ${CANVAS_H}: the fill runs out through the gap over the whole canvas`, { tiles: leaked.t, ms: Date.now() - released2 });
  await page.keyboard.press('Control+z');
  await waitFor(page, async () => { const t = await tileExtent(page, fillLayer); return { ok: !t.tiles, t }; }, 30_000, 'leak undone');
  await setGapSetting(page, 4);
  return { lineLayer, fillLayer };
}

async function verifyLayerWindowDialogs(app, page, lineLayer) {
  // A layer ruler on the line-art layer (bound in the app), so its row has the ruler badge
  await page.locator(`[role="listbox"] [data-layer-id="${lineLayer}"]`).first().click({ position: { x: 60, y: 12 } });
  await page.getByRole('button', { name: 'Rulers & Guides', exact: true }).click();
  await page.getByTestId('ruler-mode-radial_line').click();
  await page.getByTestId('ruler-bind-current-layer-btn').click();
  await page.getByTestId(`layer-ruler-badge-${lineLayer}`).waitFor();
  await page.keyboard.press('Escape');
  await waitFor(page, async () => ({ ok: (await page.locator('[data-tool-window="rulers"]').count()) === 0 }), 5000, 'ruler window closed');

  const appDialogs = [];
  const onAppDialog = (d) => { appDialogs.push(d.message()); void d.dismiss(); };
  page.on('dialog', onAppDialog);
  const popup = await waitPopup(app, async () => (await openPanelMenu(page, 'layers')).click());
  await popup.locator('[data-panel-popout="layers"] [data-layer-id]').first().waitFor({ state: 'visible', timeout: 10_000 });
  const winDialogs = [];
  popup.on('dialog', (d) => { winDialogs.push(d.message()); void d.dismiss(); });

  // 1. Delete from the right-click menu: the Lumina AtelierModal confirmation belongs to the layers window
  const rows = popup.locator('[data-panel-popout="layers"] [data-layer-id]');
  const count0 = await rows.count();
  await popup.locator(`[data-panel-popout="layers"] [data-layer-id="${lineLayer}"]`).first().click({ button: 'right', position: { x: 60, y: 12 } });
  await popup.getByRole('menuitem', { name: 'Delete Layer', exact: true }).click();
  await popup.locator('[data-atelier-dialog="confirm"]').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await page.locator('[data-atelier-dialog="confirm"]').count(), 0, 'no confirmation modal in the app window');
  assert.equal(winDialogs.length, 0, `no native confirm dialog in layers window (${winDialogs})`);
  assert.equal(appDialogs.length, 0, `no native confirmation in the app window (${appDialogs})`);
  await popup.keyboard.press('Escape');
  await popup.locator('[data-atelier-dialog="confirm"]').waitFor({ state: 'detached', timeout: 5000 });
  await popup.waitForTimeout(300);
  assert.equal(await rows.count(), count0, 'dismissed = layer kept');

  // 2. Ruler settings from the ruler badge in the layers window: the ruler window opens in that window
  await popup.getByTestId(`layer-ruler-badge-${lineLayer}`).dblclick();
  const ruler = await waitFor(popup, async () => {
    const r = await popup.evaluate(() => {
      const el = document.querySelector('[data-tool-window="rulers"]');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const body = el.querySelector('.overflow-y-auto');
      return {
        inWindow: b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1,
        w: Math.round(b.width), h: Math.round(b.height), win: [innerWidth, innerHeight],
        clipX: body ? body.scrollWidth - body.clientWidth : 0,
      };
    });
    return { ok: Boolean(r), r };
  }, 8000, 'ruler window in the layers window');
  assert.ok(ruler.r.inWindow, `ruler window fits the layers window (${JSON.stringify(ruler.r)})`);
  assert.ok(ruler.r.clipX <= 1, `nothing cut off sideways (${ruler.r.clipX})`);
  assert.equal(await page.locator('[data-tool-window="rulers"]').count(), 0, 'not in the app window');
  await popup.getByTestId('ruler-mode-curve').click();
  await waitFor(page, async () => ({ ok: (await page.evaluate(() => window.__debugPixi.rulerManager.state.mode)) === 'curve' }), 5000, 'ruler controls in the window drive the app');
  await shot(popup, 'r4-layers-ruler-dialog');
  // Esc in the layers window closes it there
  await popup.locator('[data-tool-window="rulers"] h2').click();
  await popup.keyboard.press('Escape');
  await waitFor(popup, async () => ({ ok: (await popup.locator('[data-tool-window="rulers"]').count()) === 0 }), 5000, 'Esc closes it in the window');

  // 3. Open again and dock the layers window back: the ruler window moves to the app instead of vanishing
  await popup.getByTestId(`layer-ruler-badge-${lineLayer}`).dblclick();
  await popup.locator('[data-tool-window="rulers"]').waitFor({ state: 'visible' });
  const closed = popup.waitForEvent('close', { timeout: 8000 });
  await popup.locator('[data-popout-dock="layers"]').click();
  await closed;
  await page.locator('[data-tool-window="rulers"]').waitFor({ state: 'visible', timeout: 5000 });
  const inApp = await page.evaluate(() => {
    const b = document.querySelector('[data-tool-window="rulers"]').getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), inView: b.right <= innerWidth && b.bottom <= innerHeight };
  });
  assert.ok(inApp.inView, `ruler window inside the app (${JSON.stringify(inApp)})`);
  await page.keyboard.press('Escape');
  page.off('dialog', onAppDialog);
  note('layers panel in its own window: the delete confirmation and the ruler window open in that window; docking back moves an open ruler window to the app',
    { winDialogs, appDialogs: appDialogs.length, ruler: ruler.r, inApp });
}

async function verifySoloTopBar(page) {
  // Solo mode: no P2P room / connect buttons in the top bar (they belong to multiplayer)
  const found = await page.evaluate(() => [...document.querySelectorAll('header button, header .atelier-connect-btn')]
    .filter((b) => b.getBoundingClientRect().width > 0)
    .map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim())
    .filter((label) => /P2P|paint together/i.test(label)));
  assert.deepEqual(found, [], `solo top bar shows no multiplayer buttons (${found})`);
  note('solo mode: the top bar has no P2P room or connect button', { checked: 'header buttons' });
  await shot(page, 'r4-solo-topbar', 'header');
}

async function launch(userDataDir, errors) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  if (!fs.existsSync(launcher)) writeLauncher(userDataDir);
  const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
  delete env.VITE_DEV_SERVER_URL;
  const args = ['--noerrdialogs'];
  if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
  args.push(launcher, `--user-data-dir=${userDataDir}`);
  const app = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });
  const page = await app.firstWindow({ timeout: 25_000 });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.console.push(msg.text()); });
  page.on('pageerror', (error) => errors.page.push(error.message));
  page.setDefaultTimeout(20_000);
  await page.setViewportSize({ width: 1440, height: 900 });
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
  await page.getByRole('spinbutton', { name: /^Width/ }).fill(String(CANVAS_W));
  await page.getByRole('spinbutton', { name: /^Height/ }).fill(String(CANVAS_H));
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
  return { app, page };
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-r4-smoke-'));
  const errors = { console: [], page: [] };
  let run = null;
  try {
    run = await launch(userDataDir, errors);
    const { app, page } = run;
    await page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible' });
    await verifySoloTopBar(page);
    const { lineLayer } = await verifyBigCanvasGapFill(page);
    await verifyLayerWindowDialogs(app, page, lineLayer);
  } catch (err) {
    console.error('[R4 Smoke Diagnostics]', { consoleErrors: errors.console, pageErrors: errors.page, popupErrors, passed: results });
    throw err;
  } finally {
    try {
      if (run) await closeElectron(run.app, run.page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  assert.equal(errors.console.length, 0, `Renderer console errors:\n${errors.console.join('\n')}`);
  assert.equal(errors.page.length, 0, `Uncaught renderer errors:\n${errors.page.join('\n')}`);
  assert.equal(popupErrors.length, 0, `Panel window errors:\n${popupErrors.join('\n')}`);
  console.log(`v1.6 round 4 passed: ${results.length} checks (0 console errors, 0 page errors, 0 window errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
