// Run against a built desktop app: node apps/client/scripts/v16-phase2-mobile-touch-colordrop-electron-smoke.check.cjs
// v1.6.0 Phase 2: predicted stroke overlay, smart palm rejection, ColorDrop (mouse + touch, live
// threshold), slider bookmarks, left/right-hand flip and Simple Mode, in an isolated Electron
// profile (own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase2Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 2 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the Phase 2 smoke renderer:', error);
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

// ---------------------------------------------------------------- page helpers

const results = [];
const note = (label, detail) => {
  results.push(label);
  console.log(`  ✓ ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

async function topLayerId(page) {
  return page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    const layers = lm.getLayers().filter((l) => l.model?.isVisible && l.model?.layerType === 'raster' && !l.model?.isLocked);
    layers.sort((a, b) => (b.model?.sortOrder ?? 0) - (a.model?.sortOrder ?? 0));
    return layers[0]?.model.id ?? null;
  });
}

async function readPixel(page, layerId, x, y) {
  return page.evaluate(async ({ layerId, x, y }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [{ x, y, w: 1, h: 1 }]);
    return Array.from(px.slice(0, 4));
  }, { layerId, x, y });
}

async function inkInRect(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    let n = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 8) n++;
    return n;
  }, { layerId, rect });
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

async function setView(page, centerX, centerY, zoom) {
  await page.evaluate(({ centerX, centerY, zoom }) => {
    const { app, viewport } = window.__debugPixi;
    // Centre on the visible canvas area (docks and islands may cover parts of the PixiJS canvas):
    // measure where the point lands on screen, then pan by that screen-pixel difference.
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

/** Box with a black border (distance 180 from the base), a base fill and a lighter centre square (distance 50). */
async function paintBox(page, layerId, box) {
  await page.evaluate(({ layerId, box }) => {
    const lm = window.__debugPixi.layerManager;
    const solid = (w, h, v) => {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i += 4) { data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255; }
      return data;
    };
    const { x, y, size } = box;
    const border = 14;
    lm.writeRegion(layerId, x, y, size, size, solid(size, size, 0));
    lm.writeRegion(layerId, x + border, y + border, size - 2 * border, size - 2 * border, solid(size - 2 * border, size - 2 * border, 180));
    const sq = 60;
    const c = Math.round(size / 2 - sq / 2);
    lm.writeRegion(layerId, x + c, y + c, sq, sq, solid(sq, sq, 230));
    lm.syncPingPong(layerId);
  }, { layerId, box });
}

async function assertOnCanvas(page, point, label) {
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const owners = [];
    for (let n = el; n && owners.length < 6; n = n.parentElement) {
      const attrs = Array.from(n.attributes || []).filter((a) => a.name.startsWith('data-') || a.name === 'aria-label' || a.name === 'role');
      if (attrs.length) owners.push(attrs.map((a) => `${a.name}=${a.value}`).join(' ').slice(0, 80));
    }
    const host = document.querySelector('.atelier-canvas-viewport')?.getBoundingClientRect();
    return {
      inside: Boolean(el?.closest('.atelier-canvas-viewport')),
      el: el ? el.tagName + '.' + String(el.className).slice(0, 60) : null,
      owners,
      host: host && [Math.round(host.left), Math.round(host.top), Math.round(host.width), Math.round(host.height)],
    };
  }, point);
  assert.ok(hit.inside, label + ' is over the canvas (' + JSON.stringify({ point, hit }) + ')');
}

const undoCount = (page) => page.evaluate(() => window.__debugPixi.undo.getUndoCount());
const parseRgb = (css) => (css.match(/\d+/g) || []).slice(0, 3).map(Number);
/** RGB comparison (the expected value decides how many channels are compared). */
const near = (actual, expected, tol = 3) => expected.every((v, i) => Math.abs(actual[i] - v) <= tol);

// ---------------------------------------------------------------- 1. settings

async function verifySettings(page) {
  await page.locator('header button[aria-label="Preferences"]').click();
  await page.locator('[data-settings-tab="touch"]').click();
  const palm = page.locator('select[data-setting="touch-palm-rejection"]');
  await palm.waitFor({ state: 'visible' });
  assert.equal(await palm.inputValue(), 'smart', 'smart palm rejection is the default');
  assert.equal(await palm.locator('option').count(), 3);
  const predicted = page.locator('input[data-setting="predicted-stroke"]');
  assert.equal(await predicted.isChecked(), true, 'stroke prediction defaults to on');
  await predicted.uncheck();
  assert.equal(await page.evaluate(() => localStorage.getItem('atelier_predicted_stroke_v1')), '0');
  await predicted.check();
  assert.equal(await page.evaluate(() => localStorage.getItem('atelier_predicted_stroke_v1')), '1');
  await palm.selectOption('stylus-only');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_touch_gestures_v1')).palmRejectionMode), 'stylus-only');
  await palm.selectOption('smart');
  const flip = page.locator('input[data-setting="touch-slider-flip"]');
  await flip.check();
  assert.equal(await page.evaluate(() => localStorage.getItem('atelier_slider_side_flip_v1')), '1');
  assert.equal(await page.locator('input[data-setting="touch-simple-mode"]').isChecked(), false);
  assert.equal(await page.locator('select[data-setting="touch-single-finger-mode"] option[value="ignore"]').count(), 0,
    'legacy "ignore" moved to palm rejection');
  await page.locator('[aria-modal="true"]').getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
  await page.locator('[aria-modal="true"]').waitFor({ state: 'detached' }).catch(() => {});
  note('settings: palm rejection (smart default), prediction toggle, hand flip, simple mode persisted');
}

// ---------------------------------------------------------------- 2. predicted stroke overlay

async function strokeWithMouse(page, from, to, steps = 18) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await page.waitForTimeout(12);
  }
  const during = await page.evaluate(() => {
    const o = window.__debugPixi.predictedStroke;
    return { visible: o.isVisible, dabs: o.dabCount };
  });
  await page.mouse.up();
  return during;
}

async function verifyPredictedStroke(page, layerId) {
  await setView(page, 450, 650, 1);
  await page.evaluate(() => {
    const o = window.__debugPixi.predictedStroke;
    window.__predStats = { shows: 0, maxDabs: 0, visibleSeen: false, lastPts: null };
    const show = o.show.bind(o);
    o.show = (from, pts, style) => {
      show(from, pts, style);
      const s = window.__predStats;
      s.shows++;
      s.maxDabs = Math.max(s.maxDabs, o.dabCount);
      s.visibleSeen = s.visibleSeen || o.isVisible;
      s.lastPts = pts;
    };
  });
  const structure = await page.evaluate(() => {
    const { viewport, layerManager, predictedStroke } = window.__debugPixi;
    const kids = viewport.canvasContainer.children;
    return {
      label: predictedStroke.container.label,
      sameParent: predictedStroke.container.parent === viewport.canvasContainer,
      aboveLayers: kids.indexOf(predictedStroke.container) > kids.indexOf(layerManager.rootContainer),
    };
  });
  assert.equal(structure.label, 'predictedStrokeContainer');
  assert.ok(structure.sameParent && structure.aboveLayers, `overlay placement ${JSON.stringify(structure)}`);

  let mode = 'chromium';
  let a = await toClient(page, 240, 600);
  let b = await toClient(page, 440, 600);
  let during = await strokeWithMouse(page, a, b);
  let stats = await page.evaluate(() => window.__predStats);
  if (!stats.shows) {
    // Synthetic CDP input may carry no browser predictions: feed deterministic ones through the
    // same PointerEvent API so the pipeline → overlay path is still exercised end to end.
    mode = 'patched getPredictedEvents';
    await page.evaluate(() => {
      PointerEvent.prototype.getPredictedEvents = function getPredictedEvents() {
        if (this.type !== 'pointermove' || !(this.buttons & 1)) return [];
        return [1, 2, 3].map((i) => ({ clientX: this.clientX + 12 * i, clientY: this.clientY, timeStamp: this.timeStamp + 8 * i, pressure: this.pressure }));
      };
    });
    a = await toClient(page, 240, 700);
    b = await toClient(page, 440, 700);
    during = await strokeWithMouse(page, a, b);
    stats = await page.evaluate(() => window.__predStats);
  }
  assert.ok(stats.shows > 0, 'predicted overlay drawn during the stroke');
  assert.ok(stats.lastPts.length <= 2, 'at most two predicted samples');
  assert.ok(stats.visibleSeen && stats.maxDabs > 0, `overlay visible with dabs ${JSON.stringify(stats)}`);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => window.__debugPixi.predictedStroke.isVisible), false, 'overlay cleared after the stroke');

  // Nothing of the prediction reaches the layer: the area beyond the stroke end stays empty.
  const endY = mode === 'chromium' ? 600 : 700;
  const size = await page.evaluate(() => window.__debugPixi.brushRenderer.getProperties().size);
  const farthest = Math.max(...stats.lastPts.map((p) => p.x));
  const startX = Math.ceil(440 + size / 2 + 3);
  const endX = Math.floor(farthest + size / 2 - 2);
  const stroke = await inkInRect(page, layerId, { x: 260, y: endY - 2, w: 160, h: 4 });
  assert.ok(stroke > 100, `the real stroke was committed (${stroke})`);
  let leaked = 0;
  if (endX > startX) leaked = await inkInRect(page, layerId, { x: startX, y: endY - 2, w: endX - startX, h: 4 });
  assert.equal(leaked, 0, `predicted dabs never stamped into tiles (checked x ${startX}-${endX})`);
  note('predicted stroke overlay', { mode, shows: stats.shows, maxDabs: stats.maxDabs, duringStroke: during, leakCheck: endX > startX ? `${startX}-${endX}` : 'n/a' });
  return mode;
}

// ---------------------------------------------------------------- 3. ColorDrop (desktop, mouse)

async function verifyColorDropDesktop(page, layerId) {
  const boxA = { x: 80, y: 80, size: 260 };
  const boxB = { x: 420, y: 80, size: 260 };
  await paintBox(page, layerId, boxA);
  await paintBox(page, layerId, boxB);
  await setView(page, 380, 210, 1);
  const swatch = page.locator('[data-color-drop-source="studio"]').first();
  await swatch.waitFor({ state: 'visible' });
  const color = parseRgb(await swatch.evaluate((el) => getComputedStyle(el).backgroundColor));
  // Hovering the dock can show its scrollbar and shift the panel: measure again after hovering.
  const swatchCenter = async () => {
    await swatch.hover();
    await page.waitForTimeout(250);
    const sw = await swatch.boundingBox();
    const point = { x: sw.x + sw.width / 2, y: sw.y + sw.height / 2 };
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-color-drop-source'), point);
    assert.equal(hit, 'studio', 'the press lands on the color swatch');
    await page.mouse.move(point.x, point.y);
    return point;
  };
  let start = await swatchCenter();

  await page.evaluate(() => {
    const cd = window.__debugPixi.colorDrop;
    window.__cdLog = [];
    cd.subscribe(() => {
      const st = cd.getState();
      const last = window.__cdLog.at(-1);
      const entry = `${st.phase}:over=${st.overCanvas}:${st.thresholdPercent}%`;
      if (last !== entry) window.__cdLog.push(entry);
    });
  });
  const cdLog = () => page.evaluate(() => window.__cdLog.slice(-12));

  // Quick drop (no hold): bucket tolerance 32 stops at the lighter square (distance 50).
  const undo0 = await undoCount(page);
  const dropB = await toClient(page, boxB.x + 60, boxB.y + 130);
  await assertOnCanvas(page, dropB, 'drop B');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + (dropB.x - start.x) * i / 8, start.y + (dropB.y - start.y) * i / 8);
  await page.mouse.up();
  await waitFor(page, async () => ({
    ok: near(await readPixel(page, layerId, boxB.x + 60, boxB.y + 130), color),
    pixel: await readPixel(page, layerId, boxB.x + 60, boxB.y + 130), color, log: await cdLog(),
  }), 8000, 'quick ColorDrop fill');
  const bSquare = await readPixel(page, layerId, boxB.x + 130, boxB.y + 130);
  assert.ok(near(bSquare, [230, 230, 230]), `13% threshold keeps the lighter square (${bSquare})`);
  assert.equal(await undoCount(page), undo0 + 1, 'quick drop = one undo step');
  assert.equal(await page.locator('[aria-modal="true"]').count(), 0, 'the trailing click did not open a dialog');

  // Hold > 350 ms: live preview + threshold bar; slide right to 63%, release fills the square too.
  const dropA = await toClient(page, boxA.x + 60, boxA.y + 130);
  await assertOnCanvas(page, dropA, 'drop A');
  start = await swatchCenter();
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + (dropA.x - start.x) * i / 8, start.y + (dropA.y - start.y) * i / 8);
  await page.waitForTimeout(520);
  const bar = page.locator('[data-color-drop-threshold]');
  await waitFor(page, async () => ({ ok: await bar.isVisible(), log: await cdLog() }), 4000, 'threshold bar after holding');
  const startPct = Number(await bar.getAttribute('data-color-drop-threshold'));
  await waitFor(page, async () => ({
    ok: await page.evaluate(() => Boolean(window.__debugPixi.viewport.canvasContainer.children.find((c) => c.label === 'colorDropPreviewContainer')?.visible)),
  }), 6000, 'ColorDrop live preview');
  for (let i = 1; i <= 12; i++) await page.mouse.move(dropA.x + i * 10, dropA.y + 6);
  await page.waitForTimeout(150);
  const slidPct = Number(await bar.getAttribute('data-color-drop-threshold'));
  assert.ok(slidPct >= startPct + 45, `sliding right raised the threshold ${startPct}% → ${slidPct}%`);
  await page.mouse.up();
  await waitFor(page, async () => ({ ok: near(await readPixel(page, layerId, boxA.x + 130, boxA.y + 130), color) }), 8000, 'threshold ColorDrop fills the lighter square');
  assert.ok(near(await readPixel(page, layerId, boxA.x + 60, boxA.y + 130), color), 'fill point (where the pointer rested) filled');
  assert.ok(near(await readPixel(page, layerId, boxA.x + 4, boxA.y + 4), [0, 0, 0]), 'border untouched at 63% (distance 180 > tolerance)');
  assert.equal(await undoCount(page), undo0 + 2, 'held drop = one more undo step');
  assert.equal(await page.evaluate(() => Boolean(window.__debugPixi.viewport.canvasContainer.children.find((c) => c.label === 'colorDropPreviewContainer')?.visible)), false, 'preview removed after release');

  // One undo restores the whole held fill.
  await page.locator('[aria-modal="true"]').waitFor({ state: 'detached', timeout: 2000 }).catch(() => {});
  await page.keyboard.press('Control+z');
  await waitFor(page, async () => ({ ok: near(await readPixel(page, layerId, boxA.x + 130, boxA.y + 130), [230, 230, 230]) }), 6000, 'undo ColorDrop');
  assert.ok(near(await readPixel(page, layerId, boxA.x + 60, boxA.y + 130), [180, 180, 180]), 'single undo restored the base too');
  note('ColorDrop desktop (mouse)', { color, thresholdStart: startPct, thresholdAfterSlide: slidPct });
}

// ---------------------------------------------------------------- 4. slider bookmarks (desktop strip)

async function verifyDesktopBookmarks(page) {
  const strip = page.locator('[role="group"][aria-label="筆刷大小與不透明度"]');
  const sizeBox = strip.getByLabel(/（輸入數值）$/).first();
  const pin = strip.locator('[data-bookmark-toggle="size"]');
  await pin.waitFor({ state: 'visible' });
  const pinnedValue = Number(await sizeBox.inputValue());
  await pin.click();
  assert.equal(await pin.getAttribute('aria-pressed'), 'true');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('atelier_slider_bookmarks_v1')));
  assert.ok(stored.size.includes(pinnedValue), `bookmark persisted ${JSON.stringify(stored)}`);
  await sizeBox.fill(String(pinnedValue + 37));
  await sizeBox.press('Enter');
  await page.waitForTimeout(150);
  assert.equal(Number(await sizeBox.inputValue()), pinnedValue + 37);
  assert.equal(await pin.getAttribute('aria-pressed'), 'false', 'pin reflects the new (unpinned) value');
  await strip.locator(`[data-slider-bookmark="${pinnedValue}"]`).click();
  await page.waitForTimeout(150);
  assert.equal(Number(await sizeBox.inputValue()), pinnedValue, 'tapping the notch jumps back');
  note('slider bookmarks (desktop strip)', { pinnedValue });
}

// ---------------------------------------------------------------- 5. phone layout

async function touch(cdp, type, points) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i, radiusX: p.r ?? 4, radiusY: p.r ?? 4, force: 0.6 })),
  });
}

async function fingerStroke(page, cdp, from, to, r = 4, steps = 10) {
  await touch(cdp, 'touchStart', [{ ...from, r }]);
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, 'touchMove', [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, r }]);
    await page.waitForTimeout(12);
  }
  await touch(cdp, 'touchEnd', []);
}

async function verifyPhoneLayout(page, layerId) {
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const island = page.locator('[data-touch-island="side"]');
  await island.waitFor({ state: 'visible', timeout: 15_000 });

  // Left/right-hand flip (enabled in settings earlier): the side island sits on the right edge.
  const ib = await island.boundingBox();
  assert.ok(ib.x > 390 / 2, `flipped side island on the right (x=${ib.x})`);

  // Bookmark on the touch island.
  const opacityPin = island.locator('[data-bookmark-toggle="opacity"]');
  await opacityPin.click();
  assert.equal(await opacityPin.getAttribute('aria-pressed'), 'true');
  assert.ok(await island.locator('[data-slider-bookmark]').count() >= 1, 'notch drawn on the island track');
  note('touch island: hand flip + opacity bookmark', { islandX: Math.round(ib.x) });

  // Simple Mode: canvas > 90% of the screen.
  await page.locator('[data-simple-mode-toggle="enter"]').click();
  const pill = page.locator('[data-touch-island="simple-pill"]');
  await pill.waitFor({ state: 'visible' });
  await page.waitForTimeout(300);
  const area = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clip = (r) => {
      const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      return { left: Math.max(r.left, 0), top: Math.max(r.top, 0), w, h };
    };
    const host = clip(document.querySelector('.atelier-canvas-viewport').getBoundingClientRect());
    const overlap = (el) => {
      if (!el) return 0;
      const r = clip(el.getBoundingClientRect());
      const w = Math.max(0, Math.min(r.left + r.w, host.left + host.w) - Math.max(r.left, host.left));
      const h = Math.max(0, Math.min(r.top + r.h, host.top + host.h) - Math.max(r.top, host.top));
      return w * h;
    };
    const chrome = overlap(document.querySelector('[data-touch-island="side"]')) +
      overlap(document.querySelector('[data-touch-island="simple-pill"] [role="toolbar"]'));
    return {
      ratio: (host.w * host.h - chrome) / (vw * vh),
      header: document.querySelectorAll('header button[aria-label="Preferences"]').length,
      dock: document.querySelectorAll('[data-touch-island="dock"]').length,
    };
  });
  assert.equal(area.header, 0, 'app header hidden in Simple Mode');
  assert.equal(area.dock, 0, 'tool island replaced by the pill');
  assert.ok(area.ratio > 0.9, `visible canvas ${Math.round(area.ratio * 1000) / 10}% > 90%`);
  note('Simple Mode', { visibleCanvasPercent: Math.round(area.ratio * 1000) / 10 });

  // ColorDrop by finger from the pill.
  const boxC = { x: 760, y: 80, size: 260 };
  await paintBox(page, layerId, boxC);
  await setView(page, boxC.x + 130, boxC.y + 130, 0.8);
  const source = pill.locator('[data-color-drop-source="simple"]');
  const src = await source.boundingBox();
  const color = parseRgb(await source.locator('span').evaluate((el) => getComputedStyle(el).backgroundColor));
  const drop = await toClient(page, boxC.x + 40, boxC.y + 40);
  const from = { x: src.x + src.width / 2, y: src.y + src.height / 2 };
  const undoBefore = await undoCount(page);
  await touch(cdp, 'touchStart', [from]);
  for (let i = 1; i <= 10; i++) {
    await touch(cdp, 'touchMove', [{ x: from.x + (drop.x - from.x) * i / 10, y: from.y + (drop.y - from.y) * i / 10 }]);
    await page.waitForTimeout(10);
  }
  await touch(cdp, 'touchEnd', []);
  await waitFor(page, async () => ({ ok: near(await readPixel(page, layerId, boxC.x + 40, boxC.y + 40), color) }), 8000, 'touch ColorDrop fill');
  assert.equal(await undoCount(page), undoBefore + 1);
  assert.equal(await page.locator('[aria-modal="true"]').count(), 0, 'no color sheet opened by the drag');
  note('ColorDrop touch (Simple Mode pill)', { color });

  // Smart palm rejection on the touch canvas.
  await pill.getByRole('button', { name: /^Brush$/ }).click().catch(() => {});
  await setView(page, 600, 650, 1);
  const stats0 = await page.evaluate(() => ({ ...window.__debugPixi.palmRejector.stats }));
  const strokeArea = async (y) => inkInRect(page, layerId, { x: 520, y: y - 6, w: 160, h: 12 });
  const penHover = async (p) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, pointerType: 'pen' });

  const d1 = await toClient(page, 530, 560);
  const d2 = await toClient(page, 670, 560);
  await penHover(await toClient(page, 600, 520));
  await fingerStroke(page, cdp, d1, d2);
  await page.waitForTimeout(250);
  const rejectedInk = await strokeArea(560);
  const stats1 = await page.evaluate(() => ({ ...window.__debugPixi.palmRejector.stats }));
  assert.equal(rejectedInk, 0, 'finger within 650 ms of pen hover does not paint');
  assert.ok(stats1.stylusRecent > stats0.stylusRecent, `stylus-recent rejection counted ${JSON.stringify(stats1)}`);

  await page.waitForTimeout(800);
  const e1 = await toClient(page, 530, 640);
  const e2 = await toClient(page, 670, 640);
  const undoBeforeFinger = await undoCount(page);
  await fingerStroke(page, cdp, e1, e2);
  await waitFor(page, async () => ({ ok: (await strokeArea(640)) > 40 }), 6000, 'finger paints after the window');
  await waitFor(page, async () => ({ ok: (await undoCount(page)) === undoBeforeFinger + 1 }), 4000, 'finger stroke committed');

  const f1 = await toClient(page, 530, 720);
  const f2 = await toClient(page, 670, 720);
  await fingerStroke(page, cdp, f1, f2, 30); // 60 px wide contact
  await page.waitForTimeout(250);
  const palmInk = await strokeArea(720);
  const stats2 = await page.evaluate(() => ({ ...window.__debugPixi.palmRejector.stats }));
  assert.equal(palmInk, 0, 'large contact (> 38 px) after stylus use does not paint');
  assert.ok(stats2.largeContact > stats1.largeContact, `large-contact rejection counted ${JSON.stringify(stats2)}`);

  // Two-finger tap still undoes, even right after pen activity.
  await penHover(await toClient(page, 600, 520));
  const t1 = await toClient(page, 560, 800);
  const t2 = await toClient(page, 640, 800);
  await touch(cdp, 'touchStart', [{ ...t1, id: 0 }, { ...t2, id: 1 }]);
  await page.waitForTimeout(60);
  await touch(cdp, 'touchEnd', []);
  await waitFor(page, async () => ({ ok: (await strokeArea(640)) === 0 }), 6000, 'two-finger undo removed the finger stroke');
  note('smart palm rejection (touch)', { stats: stats2 });

  // Back to the professional layout.
  await page.locator('[data-simple-mode-toggle="exit"]').click();
  await page.locator('[data-touch-island="dock"]').waitFor({ state: 'visible' });
  note('Simple Mode exit restores the tool island');
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await page.setViewportSize({ width: 1440, height: 900 });
}

// ---------------------------------------------------------------- main

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase2-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;
  let predictionMode;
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
    await electronApp.evaluate(() => globalThis.startPhase2Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1200');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('900');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected && window.__debugPixi?.predictedStroke));
    const layerId = await topLayerId(page);
    assert.ok(layerId, 'an editable raster layer exists');

    await verifySettings(page);
    predictionMode = await verifyPredictedStroke(page, layerId);
    await verifyColorDropDesktop(page, layerId);
    await verifyDesktopBookmarks(page);
    await verifyPhoneLayout(page, layerId);
  } catch (err) {
    console.error('[Phase2 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 Phase 2 passed: ${results.length} checks (prediction source: ${predictionMode}) (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
