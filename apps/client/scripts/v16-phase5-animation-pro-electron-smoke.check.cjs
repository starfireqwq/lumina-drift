// Run against a built desktop app: node apps/client/scripts/v16-phase5-animation-pro-electron-smoke.check.cjs
// v1.6.0 Phase 5: the RAM Proxy playback cache (hits, invalidation on edit, idle pre-render, the green
// cache bar and its switch), onion-skin Out-of-Pegs (offset / rotate / scale about a pivot, toggle
// pegs keeping the values, reset), drawing-aware flipping (hold the key + drag / wheel, release to
// return) and vector Simplify / Connect lines — in an isolated Electron profile (own APPDATA /
// LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
// Optional: PHASE5_SECTIONS=vector,ram,pegs,flip,compact runs only those sections;
// PHASE5_SHOTS=<folder> saves screenshots for a visual review.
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
const SHOTS_DIR = process.env.PHASE5_SHOTS || '';
const SECTIONS = new Set((process.env.PHASE5_SECTIONS || 'vector,ram,pegs,flip,compact').split(',').map((s) => s.trim()));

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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase5Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 5 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the Phase 5 smoke renderer:', error);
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

/** Screen pixels (canvas points → device framebuffer), read right after a full render */
function readScreen(page, points) {
  return page.evaluate((points) => {
    const { app, viewport, layerManager } = window.__debugPixi;
    const renderer = app.renderer;
    const gl = renderer.gl;
    layerManager.prepareView(viewport.getState().zoom * renderer.resolution);
    app.render();
    const res = renderer.resolution;
    return points.map(([cx, cy]) => {
      const s = viewport.canvasToScreen(cx, cy);
      const px = new Uint8Array(4);
      gl.readPixels(Math.round(s.x * res), gl.drawingBufferHeight - 1 - Math.round(s.y * res), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Array.from(px);
    });
  }, points);
}

async function paintRect(page, layerId, rect, rgba) {
  await page.evaluate(({ layerId, rect, rgba }) => {
    const lm = window.__debugPixi.layerManager;
    const data = new Uint8Array(rect.w * rect.h * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    lm.writeRegion(layerId, rect.x, rect.y, rect.w, rect.h, data);
    lm.syncPingPong(layerId);
    lm.onStageChange?.();
  }, { layerId, rect, rgba });
}


// ---------------------------------------------------------------- animation setup

const CEL_COLORS = [[230, 30, 30, 255], [20, 160, 40, 255], [30, 60, 230, 255], [240, 160, 0, 255], [150, 30, 220, 255], [0, 190, 200, 255]];
const celRect = (i) => ({ x: 40 + i * 190, y: 360, w: 120, h: 120 });

/** The animation folder and its cels (from the layer models the app synced) */
async function animState(page) {
  return page.evaluate(() => {
    const { layerManager, animationEngine } = window.__debugPixi;
    const ls = layerManager.lastSyncedLayers || [];
    const folder = ls.find((l) => l.layerType === 'group' && l.meta && l.meta.animation);
    const cels = folder ? ls.filter((l) => l.parentId === folder.id) : [];
    return {
      folderId: folder ? folder.id : null,
      cels: cels.map((l) => ({ id: l.id, name: l.name })),
      length: animationEngine.getLength(),
      time: animationEngine.getTime(),
    };
  });
}

async function setupAnimation(page, count) {
  await openTimeline(page);
  const createBtn = page.locator('[data-anim-timeline] button.atelier-btn--primary').first();
  if (await createBtn.waitFor({ timeout: 2000 }).then(() => true, () => false)) await createBtn.click();
  await waitFor(page, async () => { const s = await animState(page); return { ok: Boolean(s.folderId), s }; }, 10_000, 'animation folder');
  for (let guard = 0; guard < count + 4; guard++) {
    const s = await animState(page);
    if (s.cels.length >= count) break;
    await page.evaluate((f) => window.__debugPixi.animationEngine.goTo(f), s.cels.length);
    await blurFields(page);
    await page.keyboard.press('Alt+KeyN');
    await waitFor(page, async () => { const n = await animState(page); return { ok: n.cels.length > s.cels.length, n: n.cels.length }; }, 8000, `cel ${s.cels.length + 1}`);
  }
  const s = await animState(page);
  assert.ok(s.cels.length >= count, `timeline has ${count} cels (${s.cels.length})`);
  return s;
}

/** The cel shown at each frame, then frame f's cel gets colour block f */
async function paintCels(page, cels) {
  const byFrame = await page.evaluate((ids) => {
    const { animationEngine, layerManager } = window.__debugPixi;
    const out = [];
    const original = animationEngine.getTime();
    const onion = animationEngine.getOnionSkinConfig().enabled;
    animationEngine.setOnionSkinConfig({ enabled: false }); // onion neighbours are shown too
    for (let f = 0; f < animationEngine.getLength(); f++) {
      animationEngine.goTo(f);
      const shown = (layerManager.lastSyncedLayers || []).filter((l) => ids.includes(l.id) && l.isVisible).map((l) => l.id);
      out.push(shown.length === 1 ? shown[0] : null);
    }
    animationEngine.setOnionSkinConfig({ enabled: onion });
    animationEngine.goTo(original);
    return out;
  }, cels.map((c) => c.id));
  for (let f = 0; f < byFrame.length; f++) {
    if (!byFrame[f]) continue;
    await paintRect(page, byFrame[f], celRect(f), CEL_COLORS[f % CEL_COLORS.length]);
  }
  return byFrame;
}

async function playFor(page, ms) {
  await page.evaluate(() => window.__debugPixi.animationEngine.play());
  await page.waitForTimeout(ms);
  await page.evaluate(() => window.__debugPixi.animationEngine.pause());
  await page.waitForTimeout(150);
}

/** Pixels of each frame's cached picture at the centre of every colour block */
async function proxyPictures(page, frames) {
  return page.evaluate(({ frames, rects, w, h }) => {
    const { app, ramProxy } = window.__debugPixi;
    return frames.map((f) => {
      const key = ramProxy.frameKey(f);
      const rt = key ? ramProxy.get(key) : undefined;
      if (!rt) return null;
      const { pixels, width, height } = app.renderer.extract.pixels(rt);
      return rects.map((r) => {
        const x = Math.floor(((r.x + r.w / 2) * width) / w);
        const y = Math.floor(((r.y + r.h / 2) * height) / h);
        const i = (y * width + x) * 4;
        return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
      });
    });
  }, { frames, rects: [0, 1, 2, 3, 4, 5].map((i) => celRect(i)), w: 1200, h: 900 });
}

const near = (a, b, tol = 6) => Boolean(a && b && a.every((v, i) => Math.abs(v - b[i]) <= tol));
const WHITE = [255, 255, 255, 255];

// ---------------------------------------------------------------- 5.1 RAM Proxy

async function openRangePanel(page) {
  const btn = page.getByTestId('timeline-range-btn');
  if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
  await page.getByTestId('anim-ram-proxy-switch').waitFor({ state: 'visible' });
}

async function verifyRamProxy(page) {
  const anim = await setupAnimation(page, 6);
  const byFrame = await paintCels(page, anim.cels);
  assert.equal(byFrame.filter(Boolean).length, 6, `one cel per frame (${JSON.stringify(byFrame)})`);
  animReady = { ...anim, byFrame };
  await openRangePanel(page);
  const sw = page.getByTestId('anim-ram-proxy-switch');
  assert.equal(await sw.getAttribute('aria-checked'), 'true', 'RAM preview is on by default');
  const budget = await page.evaluate(() => window.__debugPixi.ramProxy.budgetBytes);
  assert.equal(budget, 256 * 1024 * 1024, 'desktop budget 256 MB');

  // Time every screen draw while playing: the first loop composites, later loops draw the proxy
  await page.evaluate(() => {
    const { app, layerManager, animationEngine } = window.__debugPixi;
    window.__p5Draws = [];
    const render = app.render.bind(app);
    app.render = (...args) => {
      const t0 = performance.now();
      const out = render(...args);
      if (animationEngine.getIsPlaying()) window.__p5Draws.push({ ms: performance.now() - t0, proxy: layerManager.isPlaybackProxyShown() });
      return out;
    };
  });
  // The navigator keeps its picture while playing and redraws for the frame playback stops on
  await page.evaluate(() => {
    const { layerManager } = window.__debugPixi;
    window.__p5Nav = [];
    const draw = layerManager.renderNavigatorPreview.bind(layerManager);
    layerManager.renderNavigatorPreview = (...args) => { window.__p5Nav.push(performance.now()); return draw(...args); };
  });
  const playStart = await page.evaluate(() => { window.__debugPixi.animationEngine.play(); return performance.now(); });
  await page.waitForTimeout(1800); // 12 fps × 6 frames: three loops
  const pauseAt = await page.evaluate(() => { window.__debugPixi.animationEngine.pause(); return performance.now(); });
  await page.waitForTimeout(800);
  const navTimes = await page.evaluate(() => window.__p5Nav);
  const navDuring = navTimes.filter((t) => t > playStart + 100 && t < pauseAt).length;
  const navAfter = navTimes.filter((t) => t > pauseAt).length;
  assert.equal(navDuring, 0, `navigator not redrawn during playback (${navDuring})`);
  assert.ok(navAfter >= 1, `navigator redrawn once playback stops (${navAfter})`);
  const stats = await page.evaluate(() => window.__debugPixi.ramProxy.stats());
  assert.ok(stats.frames >= 6, `every frame cached after playback (${JSON.stringify(stats)})`);
  assert.ok(stats.hits >= 6, `later loops hit the cache (${stats.hits} hits)`);
  assert.ok(stats.bytes <= stats.budgetBytes);
  const draws = await page.evaluate(() => window.__p5Draws);
  const proxied = draws.filter((d) => d.proxy);
  const live = draws.filter((d) => !d.proxy);
  assert.ok(proxied.length >= 6, `playback draws the cached pictures (${proxied.length} of ${draws.length})`);
  const avg = (list) => (list.length ? list.reduce((n, d) => n + d.ms, 0) / list.length : 0);
  // The pictures are right: frame f shows block f and the paper elsewhere
  const pics = await proxyPictures(page, [0, 1, 2, 3, 4, 5]);
  for (let f = 0; f < 6; f++) {
    assert.ok(pics[f], `frame ${f} has a cached picture`);
    for (let b = 0; b < 6; b++) {
      const want = b === f ? CEL_COLORS[b] : WHITE;
      assert.ok(near(pics[f][b], want), `frame ${f} block ${b}: ${pics[f][b]} ≈ ${want}`);
    }
  }
  // The green bar covers the cached frames
  await waitFor(page, async () => {
    const runs = await page.locator('[data-anim-cache-run]').evaluateAll((els) => els.map((e) => e.getAttribute('data-anim-cache-run')));
    return { ok: runs.includes('0-5'), runs };
  }, 4000, 'cache bar 0-5');
  const count = (await page.locator('[data-anim-ram-proxy-count]').textContent()).trim();
  assert.equal(count, '6 cached');
  await shot(page, '51-ram-cache-bar', '[data-anim-timeline]');

  // An edit (a new colour on frame 2's cel) re-renders frame 2 only, on the next pass
  await paintRect(page, byFrame[2], celRect(2), [255, 0, 255, 255]);
  const keysBefore = await page.evaluate(() => [0, 1, 2, 3, 4, 5].map((f) => window.__debugPixi.ramProxy.frameKey(f)));
  await playFor(page, 1200);
  const keysAfter = await page.evaluate(() => [0, 1, 2, 3, 4, 5].map((f) => window.__debugPixi.ramProxy.frameKey(f)));
  assert.notEqual(keysAfter[2], keysBefore[2], 'frame 2 has a new picture key');
  for (const f of [0, 1, 3, 4, 5]) assert.equal(keysAfter[f], keysBefore[f], `frame ${f} kept its picture`);
  const [edited] = await proxyPictures(page, [2]);
  assert.ok(near(edited[2], [255, 0, 255, 255]), `frame 2 now shows the edit (${edited[2]})`);
  const afterEdit = await page.evaluate(() => window.__debugPixi.ramProxy.stats());
  assert.equal(afterEdit.entries, 6, `the stale picture was freed (${JSON.stringify(afterEdit)})`);

  // Off: cache emptied, no bar; on again: idle time pre-renders the frames without playing
  await sw.click();
  await waitFor(page, async () => ({ ok: (await page.locator('[data-anim-cache-run]').count()) === 0 }), 3000, 'bar gone');
  assert.equal(await page.evaluate(() => window.__debugPixi.ramProxy.size), 0, 'off frees every picture');
  await sw.click();
  await page.mouse.move(5, 5);
  const t0 = Date.now();
  const idle = await waitFor(page, async () => {
    const d = await page.evaluate(() => {
      const { animationEngine, layerManager } = window.__debugPixi;
      return {
        frames: animationEngine.getCachedFrames().length, size: window.__debugPixi.ramProxy.size,
        drawing: layerManager.isActivelyDrawing(1500), hydrating: layerManager.isHydrating(), hidden: document.hidden,
        flipping: animationEngine.isFlipping(), on: animationEngine.getRamProxyEnabled(), reason: window.__debugPixi.ramProxyIdle,
      };
    });
    return { ok: d.frames >= 6, ...d };
  }, 15_000, 'idle pre-render');
  const idleMs = Date.now() - t0;
  assert.ok(await page.evaluate(() => !window.__debugPixi.animationEngine.getIsPlaying()), 'pre-rendered while paused');
  const pics2 = await proxyPictures(page, [0, 2, 5]);
  assert.ok(near(pics2[0][0], CEL_COLORS[0]) && near(pics2[1][2], [255, 0, 255, 255]) && near(pics2[2][5], CEL_COLORS[5]), 'idle pictures are right');
  // The frame being edited is still what the layers show (the idle pass puts it back)
  const time = await page.evaluate(() => window.__debugPixi.animationEngine.getTime());
  const far = (time + 3) % 6; // outside the ±1 onion skin
  const screen = await readScreen(page, [[celRect(time).x + 60, celRect(time).y + 60], [celRect(far).x + 60, celRect(far).y + 60]]);
  const ownColor = time === 2 ? [255, 0, 255, 255] : CEL_COLORS[time];
  assert.ok(near(screen[0], ownColor, 40), `edited frame ${time} on screen after idle (${screen[0]})`);
  assert.ok(near(screen[1], WHITE, 40), `frame ${far}'s block not on screen (${screen[1]})`);
  note('RAM Proxy: playback cache, hits, edit invalidation, idle pre-render and switch', {
    cached: stats.frames, hits: stats.hits, MiB: +(stats.bytes / 1048576).toFixed(2),
    proxyDrawMs: +avg(proxied).toFixed(2), liveDrawMs: +avg(live).toFixed(2), proxyDraws: proxied.length, liveDraws: live.length,
    idleFrames: idle.frames, idleMs, navigatorDrawsWhilePlaying: navDuring, navigatorDrawsAfterStop: navAfter,
  });
  await page.getByTestId('timeline-range-btn').click();
}

// ---------------------------------------------------------------- 5.2 Out-of-Pegs & fast flipping

let animReady = null;
async function ensureAnimation(page) {
  if (animReady) return animReady;
  const anim = await setupAnimation(page, 6);
  const byFrame = await paintCels(page, anim.cels);
  animReady = { ...anim, byFrame };
  return animReady;
}

async function lightTableStore(page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('atelier_light_table:'));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  });
}

/** Presses on an on-canvas handle (checks nothing covers it), then drags by (dx, dy) screen px */
async function dragHandle(page, testId, dx, dy, at) {
  const handle = page.getByTestId(testId);
  const box = await handle.boundingBox();
  assert.ok(box, `${testId} is on screen`);
  const x = at ? at.x : box.x + box.width / 2;
  const y = at ? at.y : box.y + box.height / 2;
  const hit = await page.evaluate(({ x, y, testId }) => {
    const el = document.elementFromPoint(x, y);
    return Boolean(el && el.closest(`[data-testid="${testId}"]`));
  }, { x, y, testId });
  assert.ok(hit, `${testId} receives the pointer at ${Math.round(x)},${Math.round(y)}`);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await page.mouse.up();
  await page.waitForTimeout(200);
}

async function verifyOutOfPegs(page) {
  const anim = await ensureAnimation(page);
  await page.evaluate(() => {
    const e = window.__debugPixi.animationEngine;
    e.setOnionSkinConfig({ enabled: true, prevFramesCount: 1, nextFramesCount: 1, mode: 'tint' });
    e.goTo(2);
  });
  await setView(page, 600, 450, 0.42);
  const btn = page.getByTestId('timeline-onion-btn');
  if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
  const edit = page.getByTestId('anim-pegs-edit');
  await edit.waitFor({ state: 'visible' });
  assert.equal(await edit.getAttribute('aria-checked'), 'false', 'off by default');
  await edit.click();
  await page.getByTestId('onion-pegs-handles').waitFor({ state: 'visible' });
  const pegCel = await page.getByTestId('onion-pegs-handles').getAttribute('data-peg-cel');
  assert.equal(pegCel, anim.byFrame[1], 'handles on the previous drawing (frame 1)');
  assert.equal(await page.getByTestId('anim-pegs-prev').getAttribute('aria-checked'), 'true');
  await shot(page, '52-pegs-handles');

  // Frame 1's block shows as onion skin in place; move it 200 canvas px down
  const b1 = celRect(1);
  const home = [b1.x + 60, b1.y + 60];
  const away = [b1.x + 60, b1.y + 260];
  const before = await readScreen(page, [home, away]);
  assert.ok(!near(before[0], WHITE, 12), `onion skin of frame 1 in place (${before[0]})`);
  assert.ok(near(before[1], WHITE, 12), `nothing below it yet (${before[1]})`);
  const p0 = await toClient(page, 600, 150);
  const p1 = await toClient(page, 600, 350);
  await dragHandle(page, 'onion-pegs-move', p1.x - p0.x, p1.y - p0.y, p0);
  let store = await lightTableStore(page);
  const moved = store.pegs.offsets[pegCel];
  assert.ok(Math.abs(moved.x) < 2 && Math.abs(moved.y - 200) < 3, `offset ≈ (0, 200): ${JSON.stringify(moved)}`);
  const after = await readScreen(page, [home, away]);
  assert.ok(near(after[0], WHITE, 12), `old place empty (${after[0]})`);
  assert.ok(!near(after[1], WHITE, 12), `onion skin drawn 200 px lower (${after[1]})`);
  assert.equal((await page.locator('[data-anim-pegs-count]').first().textContent()).trim(), '1 off pegs');

  // Toggle Pegs (Shift+O): back in place with the values kept, then off pegs again
  await blurFields(page);
  await page.keyboard.press('Shift+KeyO');
  await page.waitForTimeout(250);
  const paused = await readScreen(page, [home, away]);
  store = await lightTableStore(page);
  assert.equal(store.pegs.enabled, false);
  assert.equal(store.pegs.offsets[pegCel].y, moved.y, 'values kept while paused');
  assert.ok(!near(paused[0], WHITE, 12) && near(paused[1], WHITE, 12), `paused: on its pegs (${paused})`);
  assert.equal(await page.getByTestId('onion-pegs-handles').count(), 0, 'no handles while paused');
  await page.keyboard.press('Shift+KeyO');
  await page.getByTestId('onion-pegs-handles').waitFor({ state: 'visible' });
  const resumed = await readScreen(page, [home, away]);
  assert.ok(near(resumed[0], WHITE, 12) && !near(resumed[1], WHITE, 12), `resumed (${resumed})`);

  // Pivot dragged onto the moved block, then a quarter turn about it: the block's centre stays put
  const blockCentreNow = await toClient(page, away[0], away[1]);
  const pivotBox = await page.getByTestId('onion-pegs-pivot').boundingBox();
  await dragHandle(page, 'onion-pegs-pivot', blockCentreNow.x - (pivotBox.x + pivotBox.width / 2), blockCentreNow.y - (pivotBox.y + pivotBox.height / 2));
  store = await lightTableStore(page);
  const pivoted = store.pegs.offsets[pegCel];
  assert.ok(Math.abs(pivoted.pivotX - home[0]) < 4 && Math.abs(pivoted.pivotY - home[1]) < 4, `pivot on the block (${JSON.stringify(pivoted)})`);
  const samePlace = await readScreen(page, [home, away]);
  assert.ok(near(samePlace[1], resumed[1], 8), 'moving the pivot did not move the drawing');
  const rot = await page.getByTestId('onion-pegs-rotate').boundingBox();
  const centre = await toClient(page, away[0], away[1]);
  const rx = rot.x + rot.width / 2;
  const ry = rot.y + rot.height / 2;
  // Swing the rotate dot a quarter turn clockwise around the pivot
  const r = Math.hypot(rx - centre.x, ry - centre.y);
  const a0 = Math.atan2(ry - centre.y, rx - centre.x);
  await page.mouse.move(rx, ry);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    const a = a0 + (Math.PI / 2) * (i / 12);
    await page.mouse.move(centre.x + r * Math.cos(a), centre.y + r * Math.sin(a));
  }
  await page.mouse.up();
  await page.waitForTimeout(200);
  store = await lightTableStore(page);
  const turned = store.pegs.offsets[pegCel];
  assert.ok(Math.abs(turned.rotation - 90) < 6, `quarter turn (${turned.rotation})`);
  const spun = await readScreen(page, [away]);
  assert.ok(!near(spun[0], WHITE, 12), `the block still covers the pivot after turning (${spun[0]})`);

  // Its own frame and playback ignore the offset
  await page.evaluate(() => window.__debugPixi.animationEngine.goTo(1));
  await page.waitForTimeout(150);
  const own = await readScreen(page, [home, away]);
  assert.ok(near(own[0], CEL_COLORS[1], 30), `frame 1 on its own frame: in place, full colour (${own[0]})`);
  assert.ok(near(own[1], WHITE, 12), 'and nothing below');
  await page.evaluate(() => window.__debugPixi.animationEngine.goTo(2));
  await page.waitForTimeout(150);

  // Next drawing, then back on pegs for everything
  await page.getByTestId('anim-pegs-next').click();
  await waitFor(page, async () => ({ ok: (await page.getByTestId('onion-pegs-handles').getAttribute('data-peg-cel')) === anim.byFrame[3] }), 3000, 'handles on frame 3');
  await page.getByTestId('anim-pegs-reset').click();
  await page.waitForTimeout(200);
  store = await lightTableStore(page);
  assert.equal(store.pegs, undefined, 'every offset cleared');
  const reset = await readScreen(page, [home, away]);
  assert.ok(!near(reset[0], WHITE, 12) && near(reset[1], WHITE, 12), `back on its pegs (${reset})`);
  await edit.click();
  await page.getByTestId('onion-pegs-handles').waitFor({ state: 'detached' });
  note('Out-of-Pegs: move, Toggle Pegs keeps values, pivot drag, quarter turn, own frame in place, next side, reset', {
    moved: { x: moved.x, y: moved.y }, pivot: [pivoted.pivotX, pivoted.pivotY], rotation: turned.rotation,
  });
}

async function verifyFlipping(page) {
  const anim = await ensureAnimation(page);
  await page.evaluate(() => {
    const e = window.__debugPixi.animationEngine;
    e.pause();
    e.goTo(3);
  });
  await setView(page, 600, 450, 0.42);
  await blurFields(page);
  const start = await toClient(page, 600, 120);
  await page.mouse.move(start.x, start.y);
  await page.keyboard.down('Shift');
  await page.keyboard.down('Backquote');
  await page.waitForTimeout(100);
  const scrub = await page.evaluate(() => ({ active: window.__debugPixi.flipScrub.isActive(), stops: window.__debugPixi.flipScrub.stops() }));
  assert.equal(scrub.active, true, 'fast flip held');
  assert.deepEqual(scrub.stops, [0, 1, 2, 3, 4, 5, 6].filter((f) => f < 6), 'stops on the drawings ±3');
  const time = () => page.evaluate(() => window.__debugPixi.animationEngine.getTime());
  const seen = [];
  await page.mouse.move(start.x + 50, start.y, { steps: 5 }); // 2 drawings right
  seen.push(await time());
  await page.mouse.move(start.x - 200, start.y, { steps: 10 }); // far left: clamped to the first
  seen.push(await time());
  await page.mouse.wheel(0, 120); // one drawing on
  await page.waitForTimeout(80);
  seen.push(await time());
  // Pressing and dragging while flipping draws nothing
  const strip = { x: 300, y: 150, w: 600, h: 40 };
  const p = await toClient(page, strip.x + 20, strip.y + 20);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 120, p.y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Backquote');
  await page.keyboard.up('Shift');
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => ({ t: window.__debugPixi.animationEngine.getTime(), flipping: window.__debugPixi.animationEngine.isFlipping(), active: window.__debugPixi.flipScrub.isActive() }));
  assert.deepEqual(seen, [5, 0, 1], `flipped 3 → 5 → 0 → 1 (${seen})`);
  assert.deepEqual(after, { t: 3, flipping: false, active: false }, 'release: back on frame 3');
  const ink = await page.evaluate(async ({ cels, strip }) => {
    let n = 0;
    for (const cel of cels) {
      const [px] = await window.__debugPixi.layerManager.readAsync(cel, [strip]);
      for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++;
    }
    return n;
  }, { cels: anim.byFrame.filter(Boolean), strip });
  assert.equal(ink, 0, 'no stroke while flipping');

  // The timeline Flip button: held, then dragged sideways = drawing by drawing; let go = back
  const flipBtn = page.locator('[data-flip-btn]');
  await flipBtn.scrollIntoViewIfNeeded();
  const fb = await flipBtn.boundingBox();
  const onBtn = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el && el.closest('[data-flip-btn]') ? null : (el ? `${el.tagName} ${String(el.className).slice(0, 60)}` : 'nothing');
  }, { x: fb.x + fb.width / 2, y: fb.y + fb.height / 2 });
  assert.equal(onBtn, null, `the Flip button is under the pointer (covered by ${onBtn})`);
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(120);
  const looping = await page.evaluate(() => window.__debugPixi.animationEngine.isFlipping());
  await page.mouse.move(fb.x + fb.width / 2 + 60, fb.y + fb.height / 2, { steps: 6 });
  await page.waitForTimeout(60);
  const dragged = await time();
  await page.mouse.up();
  await page.waitForTimeout(150);
  assert.equal(looping, true, 'holding the button flips');
  assert.equal(dragged, 5, `dragged 60 px right: two drawings on (${dragged})`);
  assert.equal(await time(), 3, 'released: back on frame 3');
  note('Fast flipping: Shift+` with pointer / wheel over drawings ±3, no stroke, release returns; Flip button drag', { seen, buttonDrag: dragged });
}

/** Every text control inside is fully shown (no ellipsis) and can be scrolled into the window */
async function controlsFit(page, selector, label) {
  const res = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const bad = [];
    for (const el of root.querySelectorAll('button, [role="switch"], span')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') bad.push((el.textContent || '').trim().slice(0, 30));
    }
    const r = root.getBoundingClientRect();
    return { bad, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight };
  }, selector);
  assert.ok(res, `${label} is on screen`);
  assert.equal(res.bad.length, 0, `${label}: nothing truncated (${JSON.stringify(res)})`);
  assert.ok(res.left >= -1 && res.right <= res.vw + 1 && res.bottom <= res.vh + 1, `${label} inside the window (${JSON.stringify(res)})`);
  return res;
}

async function verifyCompact(page) {
  await ensureAnimation(page);
  await openTimeline(page);
  await page.locator('header button[aria-label="Preferences"]').click();
  await page.getByRole('button', { name: /日本語/ }).first().click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.waitForTimeout(300);
  const checks = {};
  // Range panel with the RAM preview switch
  await openRangePanel(page);
  checks.ram = await controlsFit(page, '[data-anim-ram-proxy]', 'ja-JP RAM preview switch');
  await shot(page, '53-ram-ja-1024', '[data-anim-timeline]');
  await page.getByTestId('timeline-range-btn').click();
  // Onion panel with the Out-of-Pegs controls (edit on: the side chooser too)
  await page.getByTestId('timeline-onion-btn').click();
  await page.getByTestId('anim-pegs-edit').click();
  await page.getByTestId('anim-pegs-prev').waitFor();
  checks.pegs = await controlsFit(page, '[data-anim-pegs]', 'ja-JP Out-of-Pegs controls');
  await shot(page, '53-pegs-ja-1024', '[data-anim-timeline]');
  await page.getByTestId('anim-pegs-edit').click();
  await page.getByTestId('timeline-onion-btn').click();
  // Phone: the drawer's onion section wraps instead of clipping
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await page.locator('[data-phone-more]').click();
  await page.locator('[data-anim-pegs-phone]').waitFor({ state: 'visible' });
  checks.phone = await noHorizontalClip(page, '[data-anim-pegs-phone]', 'ja-JP Out-of-Pegs at 390 px');
  await shot(page, '53-pegs-ja-390');
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  note('ja-JP 1024×700 and 390×844: RAM preview switch and Out-of-Pegs controls unclipped', checks);
}

// ---------------------------------------------------------------- 5.3 vector Simplify / Connect

/** Canvas → client coordinates for many points at once (one round trip) */
async function clientMapper(page) {
  const m = await page.evaluate(() => {
    const { app, viewport } = window.__debugPixi;
    const r = app.canvas.getBoundingClientRect();
    const o = viewport.canvasToScreen(0, 0);
    const ex = viewport.canvasToScreen(1, 0);
    const ey = viewport.canvasToScreen(0, 1);
    return { a: ex.x - o.x, b: ex.y - o.y, c: ey.x - o.x, d: ey.y - o.y, tx: r.left + o.x, ty: r.top + o.y };
  });
  return (x, y) => ({ x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty });
}

async function drawPath(page, pts) {
  const map = await clientMapper(page);
  const first = map(pts[0][0], pts[0][1]);
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el && el.closest('.atelier-canvas-viewport') ? null : (el ? `${el.tagName}.${String(el.className).slice(0, 80)} ${el.getAttribute('data-testid') || ''}` : 'nothing');
  }, first);
  assert.equal(hit, null, `the stroke starts on the canvas (covered by ${hit})`);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [x, y] of pts.slice(1)) {
    const p = map(x, y);
    await page.mouse.move(p.x, p.y);
  }
  await page.mouse.up();
  await page.waitForTimeout(300);
}

const vectorStrokes = (page, layerId) => page.evaluate((id) => window.__debugPixi.vectorEngine.getStrokes(id)
  .map((s) => ({ id: s.id, closed: Boolean(s.closed), baseWidth: s.baseWidth, anchors: s.anchors.map((a) => ({ ...a })) })), layerId);

/** Points along a stroke's Bézier segments (as drawn) */
function sampleAnchors(anchors, steps = 24) {
  const out = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const p1 = [a.cp2x ?? a.x, a.cp2y ?? a.y];
    const p2 = [b.cp1x ?? b.x, b.cp1y ?? b.y];
    for (let k = i ? 1 : 0; k <= steps; k++) {
      const t = k / steps;
      const u = 1 - t;
      out.push([
        u * u * u * a.x + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * b.x,
        u * u * u * a.y + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * b.y,
      ]);
    }
  }
  return out;
}

function maxDeviation(from, to) {
  const A = sampleAnchors(from);
  const B = sampleAnchors(to, 48);
  let worst = 0;
  for (const [px, py] of A) {
    let best = Infinity;
    for (let i = 0; i < B.length - 1; i++) {
      const [ax, ay] = B[i];
      const [bx, by] = B[i + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const l = dx * dx + dy * dy;
      const t = l > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
      best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}


/** The vector pen itself (V is also the vector group key: it brings back the group's last tool) */
async function pickVectorPen(page) {
  await blurFields(page);
  await page.keyboard.press('KeyV');
  const auto = page.getByTestId('vector-auto-connect');
  if (await auto.isVisible().catch(() => false) && (await page.locator('[data-subtool-id="vector_pen"][aria-pressed="true"], [data-tool-id="vector_pen"][aria-pressed="true"]').count()) > 0) return;
  const btn = page.locator('[data-subtool-id="vector_pen"], [data-tool-id="vector_pen"]').filter({ visible: true }).first();
  await btn.click();
  await auto.waitFor({ state: 'visible', timeout: 4000 });
}

async function verifyVector(page) {
  await setView(page, 600, 300, 0.6);
  await page.getByRole('button', { name: 'New Vector Layer' }).first().click();
  await waitFor(page, async () => {
    const id = await activeLayerId(page);
    const type = id ? await page.evaluate((lid) => window.__debugPixi.layerManager.getLayerItem(lid)?.model.layerType, id) : null;
    return { ok: type === 'vector', id, type };
  }, 8000, 'vector layer');
  const layerId = await activeLayerId(page);
  await blurFields(page);
  await page.keyboard.press('KeyV');
  const auto = page.getByTestId('vector-auto-connect');
  await auto.waitFor({ state: 'visible' });
  assert.equal(await auto.getAttribute('aria-checked'), 'false', 'auto-connect off by default');

  // 1. A freehand wave, then Simplify (medium) with the node tool
  const wave = [];
  for (let i = 0; i <= 140; i++) wave.push([150 + i * 4, 140 + Math.sin((i / 140) * Math.PI * 3) * 50]);
  await drawPath(page, wave);
  const [drawn] = await vectorStrokes(page, layerId);
  assert.ok(drawn && drawn.anchors.length >= 8, `a vector line was drawn (${drawn && drawn.anchors.length} anchors)`);
  await page.keyboard.press('KeyA');
  await page.locator('[data-vector-cleanup]').waitFor({ state: 'visible' });
  await shot(page, '54-vector-options');
  const t0 = Date.now();
  await page.getByTestId('vector-simplify').click();
  const simplified = await waitFor(page, async () => {
    const list = await vectorStrokes(page, layerId);
    return { ok: list.length === 1 && list[0].id !== drawn.id, list };
  }, 5000, 'simplified line');
  const simplifyMs = Date.now() - t0;
  const after = simplified.list[0];
  const reduction = 1 - after.anchors.length / drawn.anchors.length;
  const deviation = maxDeviation(drawn.anchors, after.anchors);
  const tolerance = Math.max(0.8, Math.min(3, (drawn.baseWidth || 4) * 0.2)); // medium
  assert.ok(reduction >= 0.4, `${drawn.anchors.length} → ${after.anchors.length} anchors (${(reduction * 100).toFixed(0)}%)`);
  assert.ok(deviation <= tolerance * 1.1, `line moved at most ${deviation.toFixed(2)} px (tolerance ${tolerance})`);
  // One undo step brings the original back
  await blurFields(page);
  await page.keyboard.press('Control+KeyZ');
  await waitFor(page, async () => {
    const list = await vectorStrokes(page, layerId);
    return { ok: list.length === 1 && list[0].anchors.length === drawn.anchors.length, n: list.map((s) => s.anchors.length) };
  }, 5000, 'undo simplify');

  // 2. Two lines whose ends are 5 px apart: Connect joins them into one
  await pickVectorPen(page);
  await drawPath(page, Array.from({ length: 30 }, (_, i) => [200 + i * 7, 330]));
  await drawPath(page, Array.from({ length: 30 }, (_, i) => [407 + i * 7, 333]));
  const beforeConnect = await vectorStrokes(page, layerId);
  assert.equal(beforeConnect.length, 3);
  await page.keyboard.press('KeyA');
  await page.getByTestId('vector-connect').click();
  const joined = await waitFor(page, async () => {
    const list = await vectorStrokes(page, layerId);
    return { ok: list.length === 2, list };
  }, 5000, 'connected lines');
  const line = joined.list.find((s) => s.anchors.some((a) => Math.abs(a.y - 330) < 4));
  const xs = line.anchors.map((a) => a.x);
  assert.ok(Math.min(...xs) < 205 && Math.max(...xs) > 600, `one line from x≈200 to x≈610 (${Math.min(...xs).toFixed(0)}–${Math.max(...xs).toFixed(0)})`);

  // 3. Auto-connect: a new line ending near that line's end joins it (its own undo step)
  await pickVectorPen(page);
  await auto.click();
  assert.equal(await auto.getAttribute('aria-checked'), 'true');
  await drawPath(page, Array.from({ length: 20 }, (_, i) => [760 - i * 7.5, 400 - i * 3.5]));
  const autoJoined = await waitFor(page, async () => {
    const list = await vectorStrokes(page, layerId);
    return { ok: list.length === 2, n: list.length };
  }, 5000, 'auto-connected');
  await blurFields(page);
  await page.keyboard.press('Control+KeyZ');
  const undone = await waitFor(page, async () => {
    const list = await vectorStrokes(page, layerId);
    return { ok: list.length === 3, n: list.length };
  }, 5000, 'undo auto-connect');
  await auto.click();
  await page.keyboard.press('KeyB');
  note('Vector: Simplify (one undo step), Connect, Auto-connect', {
    anchors: `${drawn.anchors.length}→${after.anchors.length}`, reduction: +(reduction * 100).toFixed(0), deviationPx: +deviation.toFixed(2),
    simplifyMs, connected: beforeConnect.length - joined.list.length, autoJoined: autoJoined.n, afterUndo: undone.n,
  });
}

async function openTimeline(page) {
  if (await page.locator('[data-anim-timeline]').isVisible().catch(() => false)) return;
  await blurFields(page);
  await page.keyboard.press('Control+Shift+KeyA');
  try {
    await page.locator('[data-anim-timeline]').waitFor({ state: 'visible', timeout: 6000 });
  } catch (err) {
    const why = await page.evaluate(() => ({ modal: document.querySelector('[aria-modal="true"]')?.outerHTML?.slice(0, 200) ?? null, focus: document.activeElement?.tagName, timelineInDom: Boolean(document.querySelector('[data-anim-timeline]')) }));
    await shot(page, '99-timeline-not-open');
    throw new Error(`timeline did not open: ${JSON.stringify(why)}`);
  }
}

// ---------------------------------------------------------------- main

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase5-smoke-'));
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
    await electronApp.evaluate(() => globalThis.startPhase5Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1200');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('900');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected && window.__debugPixi?.ramProxy));
    await layerRows(page).first().waitFor({ state: 'visible' });

    // Vector first (a fresh canvas, its layer outside any animation folder), then the timeline
    const sections = { vector: verifyVector, ram: verifyRamProxy, pegs: verifyOutOfPegs, flip: verifyFlipping, compact: verifyCompact };
    for (const [name, run] of Object.entries(sections)) if (SECTIONS.has(name)) await run(page);
  } catch (err) {
    console.error('[Phase5 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 Phase 5 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
