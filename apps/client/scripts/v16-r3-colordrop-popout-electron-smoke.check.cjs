// Run against a built desktop app: node apps/client/scripts/v16-r3-colordrop-popout-electron-smoke.check.cjs
// v1.6.0 round 3: ColorDrop on open line art (gap closing, auto reference = every visible layer, jelly drop,
// ripple + spread inside the fill area, the gap setting in Settings), the layers panel in its own window,
// a colour dropped from the colour panel window onto the app canvas, and panel windows reopening at the
// same place and size after a restart — in an isolated Electron profile (own APPDATA / LOCALAPPDATA /
// --user-data-dir, PORT=0, Port 3000 blocked). Optional: R3_SHOTS=<folder> saves screenshots.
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
const SHOTS_DIR = process.env.R3_SHOTS || '';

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

/** Every a.click() download becomes { name, bytes } instead of a file */
async function captureDownloads(page) {
  await page.evaluate(() => {
    window.__downloads = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        const name = this.download;
        void fetch(this.href).then((r) => r.arrayBuffer()).then((buf) => window.__downloads.push({ name, bytes: Array.from(new Uint8Array(buf)) }));
        return;
      }
      return click.call(this);
    };
  });
}

async function nextDownload(page, pattern) {
  const got = await waitFor(page, async () => {
    const list = await page.evaluate(() => window.__downloads.map((d) => ({ name: d.name, size: d.bytes.length })));
    const hit = list.find((d) => pattern.test(d.name));
    return { ok: Boolean(hit), hit, list };
  }, 30_000, `download ${pattern}`);
  const bytes = await page.evaluate((name) => window.__downloads.find((d) => d.name === name).bytes, got.hit.name);
  return { name: got.hit.name, bytes: Uint8Array.from(bytes) };
}

// ---------------------------------------------------------------- round 3 sections

const CANVAS_W = 1200;
const CANVAS_H = 900;
const popupErrors = [];
/** An open square of black line art on the first layer: 4 px lines, a 10 px gap in the right side */
const SQ = { x0: 300, y0: 200, x1: 700, y1: 600, t: 4, gapY0: 396, gapY1: 406 };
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

async function fillCount(page, layerId) {
  return page.evaluate(async ({ layerId, W, H }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [{ x: 0, y: 0, w: W, h: H }]);
    let n = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let i = 0; i < W * H; i++) {
      if (px[i * 4 + 3] < 128) continue;
      n++;
      const x = i % W;
      const y = (i - x) / W;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { n, box: [minX, minY, maxX, maxY] };
  }, { layerId, W: CANVAS_W, H: CANVAS_H });
}

/** Watches one ColorDrop: the jelly drop while dragging, the ripple and the spreading fill after release */
async function startDropRecorder(page) {
  await page.evaluate(() => {
    const rec = { blob: [], ripple: 0, spread: [] };
    window.__r3 = rec;
    const overlay = document.querySelector('[data-color-drop-overlay]');
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches?.('[data-color-drop-pending]')) rec.ripple++;
    }).observe(overlay, { childList: true, subtree: true });
    const { viewport } = window.__debugPixi;
    const tick = () => {
      if (window.__r3 !== rec) return;
      const blob = document.querySelector('[data-color-drop-blob]');
      if (blob) rec.blob.push({ s: Number(blob.dataset.jellyStretch || 0), a: Number(blob.dataset.jellyAngle || 0), k: Number(blob.dataset.jellyScale || 1) });
      const findByLabel = (node, label) => {
        if (!node || !node.children) return null;
        for (const child of node.children) {
          if (child.label === label) return child;
          const nested = findByLabel(child, label);
          if (nested) return nested;
        }
        return null;
      };
      const holder = findByLabel(viewport.canvasContainer, 'colorDropSpread');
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
const stopDropRecorder = (page) => page.evaluate(() => { const r = window.__r3; window.__r3 = null; return r; });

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
  await page.getByRole('tab', { name: 'Stylus Test' }).click();
  const section = page.locator('[data-setting-section="colordrop"]');
  await section.scrollIntoViewIfNeeded();
  await section.waitFor({ state: 'visible' });
  await setRange(page.locator('input[data-setting="colordrop-gap"]'), value);
  await waitFor(page, async () => ({ ok: (await section.locator('[data-colordrop-gap-value]').getAttribute('data-colordrop-gap-value')) === String(value) }), 3000, 'gap setting shown');
  const box = await noHorizontalClip(page, '[data-setting-section="colordrop"]', 'ColorDrop settings');
  await shot(page, 'r3-colordrop-settings', '[data-setting-section="colordrop"]');
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  return box;
}

async function verifyGapFill(page) {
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
    lm.syncPingPong(id);
  }, { id: lineLayer, SQ });
  // Colour on a new layer above the line art: the fill must look at the line art (auto → every visible layer)
  const idsBefore = await layerRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-layer-id')));
  await page.getByTestId('layer-add-raster').click();
  const added = await waitFor(page, async () => {
    const ids = await layerRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-layer-id')));
    const fresh = ids.find((id) => !idsBefore.includes(id));
    return { ok: Boolean(fresh), fresh, ids, active: await activeLayerId(page) };
  }, 5000, 'new colour layer');
  if (added.active !== added.fresh) await page.locator(`[role="listbox"] [data-layer-id="${added.fresh}"]`).first().click({ position: { x: 60, y: 12 } });
  const fillLayer = await waitFor(page, async () => { const id = await activeLayerId(page); return { ok: id === added.fresh, id }; }, 5000, 'colour layer selected');
  // A 10 px gap needs gap closing 6 (it shuts gaps under 2 × the setting); the default 4 stops at 8 px
  const settingsBox = await setGapSetting(page, 6);
  await setView(page, CANVAS_W / 2, CANVAS_H / 2, 0.7);
  const target = await toClient(page, 420, 300);
  // Drag fast from the colour swatch to the square: the drop pops up and stretches along the drag
  await startDropRecorder(page);
  const start = await swatchPoint(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 2);
  await page.waitForTimeout(120);
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(start.x + (target.x - start.x) * i / 10, start.y + (target.y - start.y) * i / 10);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(260);
  await page.mouse.up();
  const filled = await waitFor(page, async () => { const c = await fillCount(page, fillLayer.id); return { ok: c.n > 1000, c }; }, 10_000, 'ColorDrop fill landed');
  await page.waitForTimeout(150);
  const rec = await stopDropRecorder(page);
  const c = filled.c;
  assert.ok(c.n >= INNER * 0.97 && c.n <= INNER * 1.08, `the open square fills without leaking (${c.n} px vs ${INNER} inside)`);
  assert.ok(c.box[2] <= SQ.x1 + 8 && c.box[0] >= SQ.x0 - 2, `stays inside the line art (${c.box})`);
  // Jelly: started small and overshot, stretched while moving fast, along the drag direction
  const maxStretch = Math.max(...rec.blob.map((b) => b.s));
  const minScale = Math.min(...rec.blob.map((b) => b.k));
  const maxScale = Math.max(...rec.blob.map((b) => b.k));
  const fast = rec.blob.reduce((m, b) => (b.s > m.s ? b : m), { s: -1, a: 0 });
  const dragAngle = Math.atan2(target.y - start.y, target.x - start.x);
  let angleDiff = Math.abs(fast.a - dragAngle) % Math.PI;
  angleDiff = Math.min(angleDiff, Math.PI - angleDiff);
  assert.ok(rec.blob.length > 5, 'drop recorded while dragging');
  assert.ok(minScale < 0.9 && maxScale > 1.0, `jelly pop when the drag starts (${minScale.toFixed(2)} → ${maxScale.toFixed(2)})`);
  assert.ok(maxStretch > 0.12, `stretches with speed (${maxStretch})`);
  assert.ok(angleDiff < 0.35, `stretched along the drag (${fast.a.toFixed(2)} vs ${dragAngle.toFixed(2)})`);
  // Ripple while working it out, then a spread that grows and covers only the square's area
  assert.ok(rec.ripple >= 1, 'the ripple showed while the area was worked out');
  assert.ok(rec.spread.length >= 3, `spread animated over several frames (${rec.spread.length})`);
  const radii = rec.spread.map((s) => s.r);
  assert.ok(radii[radii.length - 1] > radii[0], `spread grows from the drop point (${radii[0]} → ${radii[radii.length - 1]})`);
  const area = rec.spread[0].area;
  assert.ok(area[0] >= SQ.x0 - 2 && area[2] <= SQ.x1 + 10 && area[1] >= SQ.y0 - 2 && area[3] <= SQ.y1 + 2, `spread only inside the fill area (${area})`);
  const undo = await page.evaluate(() => window.__debugPixi.undo.getUndoCount());
  note('ColorDrop on open line art (10 px gap, gap closing 6 set in Settings) fills only the square on a new layer, jelly drop + ripple + spread inside the area',
    { settings: { width: settingsBox.width }, filled: c.n, inner: INNER, box: c.box, jelly: { minScale, maxScale, maxStretch }, ripple: rec.ripple, spreadFrames: rec.spread.length, radii: [radii[0], radii[radii.length - 1]], area });
  await shot(page, 'r3-gap-fill');

  // Gap closing 0 (Settings): the same drop now runs out through the gap — the setting really decides
  await page.keyboard.press('Control+z');
  await waitFor(page, async () => ({ ok: (await page.evaluate(() => window.__debugPixi.undo.getUndoCount())) === undo - 1 }), 5000, 'undo');
  await waitFor(page, async () => { const n = (await fillCount(page, fillLayer.id)).n; return { ok: n === 0, n }; }, 5000, 'fill undone');
  const box = await setGapSetting(page, 0);
  const s2 = await swatchPoint(page);
  await page.mouse.move(s2.x, s2.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(s2.x + (target.x - s2.x) * i / 8, s2.y + (target.y - s2.y) * i / 8);
  await page.mouse.up();
  const leaked = await waitFor(page, async () => { const n = (await fillCount(page, fillLayer.id)).n; return { ok: n > INNER * 2, n }; }, 10_000, 'gap closing off leaks');
  note('Settings → Stylus Test → ColorDrop: gap closing 0 lets the fill run out through the gap', { leaked: leaked.n, settings: { width: box.width } });
  await page.keyboard.press('Control+z');
  await waitFor(page, async () => { const n = (await fillCount(page, fillLayer.id)).n; return { ok: n === 0, n }; }, 5000, 'leak undone');
  await setGapSetting(page, 6);
  return { lineLayer, fillLayer: fillLayer.id };
}

async function verifyLayersPopout(app, page) {
  const popup = await waitPopup(app, async () => (await openPanelMenu(page, 'layers')).click());
  await popup.locator('[data-panel-popout="layers"]').waitFor({ state: 'visible', timeout: 10_000 });
  const rows = popup.locator('[data-panel-popout="layers"] [data-layer-id]');
  await waitFor(popup, async () => ({ ok: (await rows.count()) >= 2 }), 8000, 'layer rows in the window');
  assert.equal(await page.locator('[role="listbox"] [data-layer-id]').count(), 0, 'the layers panel left the app');
  // Selecting a row in the window changes the active layer in the app
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-layer-id')));
  const before = await page.evaluate(() => window.__debugPixi && document.querySelector('[data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id'));
  const other = ids.find((id) => id !== before) ?? ids[ids.length - 1];
  await popup.locator(`[data-panel-popout="layers"] [data-layer-id="${other}"]`).first().click({ position: { x: 60, y: 12 } });
  await waitFor(popup, async () => {
    const sel = await popup.evaluate(() => document.querySelector('[data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id'));
    return { ok: sel === other, sel };
  }, 5000, 'row selected in the window');
  // The add button works from the window
  const count0 = await rows.count();
  await popup.locator('[data-testid="layer-add-raster"]').click();
  await waitFor(popup, async () => ({ ok: (await rows.count()) === count0 + 1 }), 5000, 'layer added from the window');
  // Right-click menu opens inside the window, not in the app
  await rows.first().click({ button: 'right', position: { x: 60, y: 12 } });
  const menu = await waitFor(popup, async () => {
    const m = await popup.evaluate(() => {
      const el = [...document.querySelectorAll('[role="menu"]')].find((e) => e.getBoundingClientRect().width > 0);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, w: Math.round(r.width), h: Math.round(r.height) };
    });
    return { ok: Boolean(m), m };
  }, 5000, 'layer context menu in the window');
  assert.ok(menu.m.inWindow, `menu fits the window (${JSON.stringify(menu.m)})`);
  const appMenus = await page.evaluate(() => [...document.querySelectorAll('[role="menu"]')].filter((e) => e.getBoundingClientRect().width > 0).length);
  assert.equal(appMenus, 0, 'no menu popped up in the app window');
  await popup.keyboard.press('Escape');
  note('layers panel in its own window: rows select, add works, the right-click menu opens in that window', { rows: count0 + 1, menu: menu.m });
  await shot(popup, 'r3-layers-popout');
  return popup;
}

async function verifyColorDropFromPanelWindow(app, page, fillLayer) {
  const popup = await waitPopup(app, async () => (await openPanelMenu(page, 'color')).click());
  await popup.locator('[data-panel-popout="color"]').waitFor({ state: 'visible', timeout: 10_000 });
  // Learn this page's screen offset the same way the app does
  await page.evaluate(() => { window.addEventListener('pointermove', (e) => { window.__origin = { x: e.screenX - e.clientX, y: e.screenY - e.clientY }; }, { once: true }); });
  const host = await page.locator('.atelier-canvas-viewport').boundingBox();
  await page.mouse.move(host.x + 20, host.y + 20);
  await page.mouse.move(host.x + 30, host.y + 24);
  const origin = await page.evaluate(() => window.__origin);
  await page.evaluate((id) => { window.__debugPixi.layerManager; window.__r3fill = id; }, fillLayer);
  // Outside the square, on the empty part of the colour layer: a full-layer fill would need the dialog, so drop inside the square
  const target = await toClient(page, 560, 500);
  const swatch = popup.locator('[data-color-drop-source="studio"]').first();
  await swatch.waitFor({ state: 'visible' });
  const sb = await swatch.boundingBox();
  await popup.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await popup.mouse.down();
  // Past the edge of the panel window the pointer keeps reporting to it; send those moves with screen positions
  await popup.evaluate(async ({ target, origin }) => {
    const send = (type, sx, sy) => window.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true, screenX: sx, screenY: sy, clientX: -50, clientY: -50, buttons: type === 'pointerup' ? 0 : 1 }));
    const from = { x: window.screenX + 40, y: window.screenY + 40 };
    const to = { x: target.x + origin.x, y: target.y + origin.y };
    for (let i = 1; i <= 12; i++) {
      send('pointermove', from.x + (to.x - from.x) * i / 12, from.y + (to.y - from.y) * i / 12);
      await new Promise((r) => setTimeout(r, 16));
    }
    await new Promise((r) => setTimeout(r, 120));
    send('pointerup', to.x, to.y);
  }, { target, origin });
  await popup.mouse.up().catch(() => {});
  const filled = await waitFor(page, async () => {
    const px = await page.evaluate(async (id) => Array.from((await window.__debugPixi.layerManager.readAsync(id, [{ x: 560, y: 500, w: 1, h: 1 }]))[0]), fillLayer);
    return { ok: px[3] > 200, px };
  }, 10_000, 'colour dropped from the panel window filled the canvas');
  const c = await fillCount(page, fillLayer);
  assert.ok(c.n >= INNER * 0.97 && c.n <= INNER * 1.08, `filled the square (${c.n})`);
  note('ColorDrop from the colour panel in its own window fills the square on the app canvas', { origin, pixel: filled.px, filled: c.n });
  await page.bringToFront();
  await page.keyboard.press('Control+z');
  return popup;
}

/** Puts a panel window at an exact place and size (its resize saves where it is) */
async function placeWindow(app, title, bounds) {
  await app.evaluate(({ BrowserWindow }, { title, bounds }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getParentWindow() && x.getTitle().startsWith(title));
    w.setBounds(bounds);
  }, { title, bounds });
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
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
  return { app, page };
}

const windowGeometry = (popup) => popup.evaluate(() => ({ x: screenX, y: screenY, w: innerWidth, h: innerHeight }));

async function panelPage(app, id) {
  for (const p of app.windows()) {
    try {
      if (p.url() === 'about:blank' && await p.locator(`[data-panel-popout="${id}"]`).count()) return p;
    } catch { /* closing */ }
  }
  return null;
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-r3-smoke-'));
  const errors = { console: [], page: [] };
  let run = null;
  try {
    run = await launch(userDataDir, errors);
    const { app, page } = run;
    await page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible' });
    const { fillLayer } = await verifyGapFill(page);
    const layersWin = await verifyLayersPopout(app, page);
    // Back on the colour layer (picked in the layers window) for the drop from the colour window
    await layersWin.locator(`[data-panel-popout="layers"] [data-layer-id="${fillLayer}"]`).first().click({ position: { x: 60, y: 12 } });
    await waitFor(layersWin, async () => ({ ok: (await layersWin.evaluate(() => document.querySelector('[data-layer-id][aria-selected="true"]')?.getAttribute('data-layer-id'))) === fillLayer }), 5000, 'colour layer active');
    const colorWin = await verifyColorDropFromPanelWindow(app, page, fillLayer);

    // Both windows somewhere specific, then close the app with them still out
    await placeWindow(app, 'Layers', { x: 60, y: 90, width: 380, height: 560 });
    await placeWindow(app, 'Colo', { x: 980, y: 130, width: 360, height: 520 });
    await page.waitForTimeout(900);
    const before = { layers: await windowGeometry(layersWin), color: await windowGeometry(colorWin) };
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_popout_open') || '[]'));
    assert.deepEqual([...saved].sort(), ['color', 'layers'], `windows remembered as open (${saved})`);
    await closeElectron(app, page);
    run = null;

    // Start again: the two windows come back where they were, at the same size
    run = await launch(userDataDir, errors);
    const back = await waitFor(run.page, async () => {
      const l = await panelPage(run.app, 'layers');
      const c = await panelPage(run.app, 'color');
      return { ok: Boolean(l && c), l: Boolean(l), c: Boolean(c) };
    }, 15_000, 'windows reopened after restart');
    const layersAgain = await panelPage(run.app, 'layers');
    const colorAgain = await panelPage(run.app, 'color');
    await layersAgain.locator('[data-panel-popout="layers"] [data-layer-id]').first().waitFor({ state: 'visible', timeout: 10_000 });
    const after = { layers: await windowGeometry(layersAgain), color: await windowGeometry(colorAgain) };
    for (const id of ['layers', 'color']) {
      const a = before[id];
      const b = after[id];
      assert.ok(Math.abs(a.x - b.x) <= 3 && Math.abs(a.y - b.y) <= 3 && Math.abs(a.w - b.w) <= 3 && Math.abs(a.h - b.h) <= 3,
        `${id} window back at the same place and size (${JSON.stringify(a)} → ${JSON.stringify(b)})`);
    }
    assert.equal(await run.page.getByTestId('popout-restore').count(), 0, 'no restore card needed in the desktop app');
    note('after a restart the layers and colour windows reopen at the same place and size', { before, after, back: back.ok });
    await shot(run.page, 'r3-restored-app');
    // Docking one back takes it off the list for next time
    const closed = layersAgain.waitForEvent('close', { timeout: 8000 });
    await layersAgain.locator('[data-popout-dock="layers"]').click();
    await closed;
    const list = await run.page.evaluate(() => JSON.parse(localStorage.getItem('atelier_popout_open') || '[]'));
    assert.deepEqual(list, ['color'], `docked back = not reopened next time (${list})`);
    await run.page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible' });
    note('docking the layers window back removes it from the restart list');
  } catch (err) {
    console.error('[R3 Smoke Diagnostics]', { consoleErrors: errors.console, pageErrors: errors.page, popupErrors, passed: results });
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
  console.log(`v1.6 round 3 passed: ${results.length} checks (0 console errors, 0 page errors, 0 window errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
