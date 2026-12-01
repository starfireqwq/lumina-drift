// Run against a built desktop app: node apps/client/scripts/v16-phase4-feel-color-electron-smoke.check.cjs
// v1.6.0 Phase 4: start / end taper + post-correction, the non-destructive paper texture (and its
// export bake), the gamut mask with snapping, live channel histograms and the before | after filter
// split, and artwork protection (watermark + Noise Shield) on export — in an isolated Electron profile
// (own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked).
// Optional: PHASE4_SECTIONS=taper,paper,gamut,filters,protect,compact runs only those sections;
// PHASE4_SHOTS=<folder> saves screenshots for a visual review.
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
const SHOTS_DIR = process.env.PHASE4_SHOTS || '';
const SECTIONS = new Set((process.env.PHASE4_SECTIONS || 'taper,paper,gamut,filters,protect,compact').split(',').map((s) => s.trim()));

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
    const rendererReady = new Promise((resolve) => { globalThis.startPhase4Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Phase 4 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the Phase 4 smoke renderer:', error);
        app.exit(1);
      }
    };

    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
    ipcMain.removeHandler('atelier:export-save-file');
    ipcMain.handle('atelier:export-save-file', async (event, payload) => {
      const b64 = Buffer.from(payload.data.buffer, payload.data.byteOffset, payload.data.byteLength).toString('base64');
      const name = String(payload.defaultName || 'export.png');
      await event.sender.executeJavaScript(\`(() => {
        const bin = atob(\${JSON.stringify(b64)});
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        window.__p4Downloads = window.__p4Downloads || [];
        window.__p4Downloads.push({ name: \${JSON.stringify(name)}, blob: Promise.resolve(new Blob([arr], { type: 'image/png' })) });
      })()\`);
      return { saved: true, filePath: ${JSON.stringify(userDataDir)} + '/' + name };
    });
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

/** Ink column profile of a stroke band: thickness (rows with ink) and centre per column */
async function strokeProfile(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [px] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    const cols = [];
    for (let x = 0; x < rect.w; x++) {
      let n = 0;
      let sy = 0;
      for (let y = 0; y < rect.h; y++) {
        const a = px[(y * rect.w + x) * 4 + 3];
        if (a > 16) { n++; sy += y; }
      }
      cols.push({ n, cy: n ? sy / n : null });
    }
    return cols;
  }, { layerId, rect });
}

async function drawStroke(page, from, to, jitter) {
  const steps = 40;
  const a = await toClient(page, from.x, from.y);
  const b = await toClient(page, to.x, to.y);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const wobble = i < steps ? (i % 2 ? jitter : -jitter) : 0;
    await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps + wobble, { steps: 1 });
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
}

function installDownloadTrap(page) {
  return page.addInitScript(() => {
    window.__p4Downloads = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        window.__p4Downloads.push({ name: this.download, blob: fetch(this.href).then((r) => r.blob()) });
        return;
      }
      return click.call(this);
    };
  });
}

/** Decodes the newest captured download into window.__p4Images[key] (pixels stay in the page) */
async function captureDownload(page, key) {
  await waitFor(page, async () => ({ ok: await page.evaluate(() => (window.__p4Downloads || []).length > 0) }), 30_000, `download for ${key}`);
  return page.evaluate(async (key) => {
    const { name, blob } = window.__p4Downloads.shift();
    const bitmap = await createImageBitmap(await blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    window.__p4Images = window.__p4Images || {};
    window.__p4Images[key] = { w: bitmap.width, h: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
    return { name, w: bitmap.width, h: bitmap.height };
  }, key);
}

async function openExport(page, format) {
  await waitForModalsClosed(page);
  await page.locator('header').getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: /Export \(PNG\/PSD\/ORA\/KRA\)/ }).click();
  await page.getByTestId(`export-format-${format}`).click();
}

async function closeExport(page) {
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await waitForModalsClosed(page);
}

// ---------------------------------------------------------------- 4.1 taper & post-correction

async function setBrushTaper(page, on, values) {
  await blurFields(page);
  await page.keyboard.press('KeyB');
  await page.locator('button[title="Brush Details"]').first().click();
  const panel = page.getByTestId('brush-engine-panel');
  await panel.waitFor({ state: 'visible' });
  const toggle = page.getByTestId('brush-taper-toggle');
  const before = await toggle.getAttribute('aria-checked');
  const previewBefore = await panel.locator('img').first().getAttribute('src');
  if ((before === 'true') !== on) await toggle.click();
  if (on) {
    const options = page.getByTestId('brush-taper-options');
    await options.waitFor();
    await setRange(options.getByRole('slider', { name: 'Start', exact: true }), values.start);
    await setRange(options.getByRole('slider', { name: 'End', exact: true }), values.end);
    await setRange(options.getByRole('slider', { name: 'Tip size', exact: true }), values.tip);
    await setRange(options.getByRole('slider', { name: 'Correction', exact: true }), values.correction);
  } else {
    await page.getByTestId('brush-taper-options').waitFor({ state: 'detached' });
  }
  await page.waitForTimeout(300);
  const previewAfter = await panel.locator('img').first().getAttribute('src');
  await shot(page, on ? '41-taper-on' : '41-taper-off', '[data-testid="brush-engine-panel"]');
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  return { before, previewChanged: previewBefore !== previewAfter };
}

async function verifyTaper(page) {
  const layerId = await activeLayerId(page);
  const first = await setBrushTaper(page, true, { start: 40, end: 60, tip: 0.05, correction: 6 });
  assert.equal(first.before, 'false', 'taper is off by default');
  assert.ok(first.previewChanged, 'the brush preview shows the taper');
  await page.evaluate(() => {
    const lm = window.__debugPixi.layerManager;
    window.__p4Reverts = 0;
    const revert = lm.revertToPingPong.bind(lm);
    lm.revertToPingPong = (id) => { window.__p4Reverts++; return revert(id); };
  });
  await setView(page, 600, 450, 0.75);
  await drawStroke(page, { x: 250, y: 120 }, { x: 950, y: 120 }, 4);
  const reverts = await page.evaluate(() => window.__p4Reverts);
  assert.equal(reverts, 1, 'the finished stroke was redrawn once from the ping-pong before-state');
  const band = { x: 230, y: 70, w: 740, h: 100 };
  const tapered = await waitFor(page, async () => {
    const cols = await strokeProfile(page, layerId, band);
    return { ok: cols.some((c) => c.n > 0), cols };
  }, 5000, 'tapered stroke on the layer');

  await setBrushTaper(page, false);
  await setView(page, 600, 450, 0.75);
  await drawStroke(page, { x: 250, y: 330 }, { x: 950, y: 330 }, 4);
  await shot(page, '41-strokes');
  assert.equal(await page.evaluate(() => window.__p4Reverts), 1, 'switch off: no redraw');
  const plain = (await waitFor(page, async () => {
    const cols = await strokeProfile(page, layerId, { x: 230, y: 280, w: 740, h: 100 });
    return { ok: cols.some((c) => c.n > 0), cols };
  }, 5000, 'plain stroke on the layer')).cols;

  const measure = (cols) => {
    const at = (cx) => cols[cx - 230]?.n ?? 0;
    const middle = Math.max(...[560, 600, 640].map(at));
    const centres = cols.slice(400 - 230, 800 - 230).map((c) => c.cy).filter((v) => v !== null);
    const mean = centres.reduce((s, v) => s + v, 0) / centres.length;
    const wobble = Math.sqrt(centres.reduce((s, v) => s + (v - mean) ** 2, 0) / centres.length);
    return { start: Number((at(258) / middle).toFixed(3)), end: Number((at(942) / middle).toFixed(3)), middle, wobble: Number(wobble.toFixed(3)) };
  };
  const t = measure(tapered.cols);
  const p = measure(plain);
  assert.ok(t.start < 0.6 && t.end < 0.6, `tapered ends are thin (${JSON.stringify(t)})`);
  assert.ok(p.start > 0.75 && p.end > 0.75, `untapered ends keep full width (${JSON.stringify(p)})`);
  assert.ok(t.wobble < p.wobble * 0.6, `post-correction straightens the wobble (${t.wobble} < ${p.wobble})`);
  note('4.1 taper & post-correction: one switch, off by default; redraw from ping-pong once; ends thin; wobble smoothed', { tapered: t, plain: p });
}

// ---------------------------------------------------------------- 4.2 paper texture

const PAPER_POINTS = [[1060, 300], [1100, 340], [1140, 380], [1080, 460], [1160, 520], [1120, 580], [1070, 620], [1150, 650]];

async function openPaperPopover(page) {
  await page.getByTestId('layer-paper-color-btn').click();
  await page.getByTestId('layer-paper-popover').waitFor();
}

async function verifyPaperTexture(page) {
  await setView(page, 1110, 470, 1);
  const plain = await readScreen(page, PAPER_POINTS);
  assert.ok(plain.every((px) => px[0] === 255 && px[1] === 255), `white paper before the texture ${JSON.stringify(plain)}`);
  await openPaperPopover(page);
  const toggle = page.getByTestId('paper-texture-toggle');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'paper texture is off by default');
  await toggle.click();
  await page.getByTestId('paper-texture-options').waitFor();
  await page.getByTestId('paper-texture-kind-coldPress').click();
  await setRange(page.getByTestId('paper-texture-scale'), 400);
  await setRange(page.getByTestId('paper-texture-strength'), 90);
  await page.getByTestId('paper-texture-blend').selectOption('multiply');
  await shot(page, '42-paper-popover', '[data-testid="layer-paper-popover"]');
  const settings = await page.evaluate(() => window.__debugPixi.layerManager.getPaperTexture());
  assert.deepEqual(settings, { enabled: true, kind: 'coldPress', scale: 4, strength: 0.9, blendMode: 'multiply' });
  await page.keyboard.press('Escape');
  await page.getByTestId('layer-paper-texture-badge').waitFor();
  const textured = await readScreen(page, PAPER_POINTS);
  const greys = textured.map((px) => px[0]);
  const spread = Math.max(...greys) - Math.min(...greys);
  assert.ok(Math.max(...greys) < 255 && spread >= 6, `the grain shows on screen ${JSON.stringify(greys)}`);
  // Never in the composite the app reads for colour picking, thumbnails and exports
  const composite = await page.evaluate(async (points) => {
    const lm = window.__debugPixi.layerManager;
    const { width } = lm.getCanvasDimensions();
    const px = await lm.readVisibleCompositeAsync(true);
    return points.map(([x, y]) => px[(y * width + x) * 4]);
  }, PAPER_POINTS);
  assert.ok(composite.every((v) => v === 255), `the layer composite has no grain ${JSON.stringify(composite)}`);

  // Export: baked (on by default when a grain shows), the CPU bake matches the screen; off = clean
  await openExport(page, 'merged_png');
  await page.getByTestId('export-paper-bake').waitFor();
  assert.equal(await page.getByTestId('export-paper-bake-toggle').getAttribute('aria-checked'), 'true');
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'paperBaked');
  await page.getByTestId('export-paper-bake-toggle').click();
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'paperClean');
  await closeExport(page);
  const exported = await page.evaluate((points) => {
    const pick = (key) => points.map(([x, y]) => window.__p4Images[key].data[(y * window.__p4Images[key].w + x) * 4]);
    return { baked: pick('paperBaked'), clean: pick('paperClean') };
  }, PAPER_POINTS);
  const maxDiff = Math.max(...exported.baked.map((v, i) => Math.abs(v - greys[i])));
  assert.ok(maxDiff <= 10, `exported bake matches the GPU overlay within 10 levels (${JSON.stringify({ screen: greys, baked: exported.baked })})`);
  assert.ok(exported.clean.every((v) => v === 255), 'bake off: the export has no grain');

  // Off again: the screen is plain white
  await openPaperPopover(page);
  await page.getByTestId('paper-texture-toggle').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('layer-paper-texture-badge').waitFor({ state: 'detached' });
  const after = await readScreen(page, PAPER_POINTS);
  assert.ok(after.every((px) => px[0] === 255), 'switching it off restores the white paper');
  note('4.2 paper texture: popover switch / grain / 400 % / 90 % / multiply; grain on screen only, not in the composite; export bake = screen ±10', { screen: greys, baked: exported.baked, maxDiff });
}

// ---------------------------------------------------------------- 4.3a gamut mask

const wheelCanvasJs = `document.querySelector('[data-testid="gamut-mask-section"]').closest('[data-panel]').querySelector('canvas.cursor-crosshair')`;

/** Docked colour wheel (embedded: 148 px, ring 58–75) */
async function wheelPixel(page, hueDeg, radius = 66.5) {
  return page.evaluate(({ hueDeg, radius, js }) => {
    const canvas = eval(js);
    const k = canvas.width / 148;
    const a = (hueDeg * Math.PI) / 180;
    const x = Math.round((74 + Math.cos(a) * radius) * k);
    const y = Math.round((74 + Math.sin(a) * radius) * k);
    return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
  }, { hueDeg, radius, js: wheelCanvasJs });
}

async function clickWheel(page, lx, ly) {
  const measure = () => page.evaluate(({ lx, ly, js }) => {
    const canvas = eval(js);
    const r = canvas.getBoundingClientRect();
    const x = r.left + (lx / 148) * r.width;
    const y = r.top + (ly / 148) * r.height;
    const el = document.elementFromPoint(x, y);
    return { x, y, hit: el === canvas, at: el ? `${el.tagName}.${String(el.className).slice(0, 60)}` : null, rect: [r.left, r.top, r.width, r.height].map(Math.round) };
  }, { lx, ly, js: wheelCanvasJs });
  // Clicking the mask switch may have scrolled the colour panel: bring the wheel back into view.
  // Hovering the dock shows its scrollbar and shifts the content: measure again once it settled.
  await page.evaluate((js) => eval(js).scrollIntoView({ block: 'center' }), wheelCanvasJs);
  await page.waitForTimeout(150);
  const first = await measure();
  await page.mouse.move(first.x, first.y);
  await page.waitForTimeout(250);
  const pos = await measure();
  assert.ok(pos.hit, `the wheel is under the pointer at ${lx},${ly} ${JSON.stringify(pos)}`);
  await page.mouse.click(pos.x, pos.y);
  await page.waitForTimeout(150);
}

async function currentHsv(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-testid="gamut-mask-section"]').closest('[data-panel]');
    const hex = [...panel.querySelectorAll('input[type="text"]')].map((i) => i.value).find((v) => /^#[0-9A-F]{6}$/i.test(v));
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { hex, h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
  });
}

/** Triad (rotation 0): edge normals at 60° / 180° / 300°, inradius 0.475 → 0.475 / cos(angle off the nearest normal) */
const triadMaxSat = (h) => {
  const x = ((((h - 60) % 120) + 120) % 120);
  const off = x > 60 ? x - 120 : x;
  return 0.475 / Math.cos((off * Math.PI) / 180);
};

async function verifyGamutMask(page) {
  const section = page.getByTestId('gamut-mask-section');
  await section.waitFor();
  const off60 = await wheelPixel(page, 60);
  const off0 = await wheelPixel(page, 0);
  await page.getByTestId('gamut-mask-toggle').click();
  await page.getByTestId('gamut-mask-options').waitFor();
  await page.getByTestId('gamut-mask-preset').selectOption('triad');
  await setRange(page.getByTestId('gamut-mask-rotation'), 0);
  assert.equal(await page.getByTestId('gamut-mask-snap').getAttribute('aria-checked'), 'true', 'snapping is on by default');
  await page.waitForTimeout(150);
  const on60 = await wheelPixel(page, 60);
  const on0 = await wheelPixel(page, 0);
  const lum = (px) => px[0] + px[1] + px[2];
  assert.ok(lum(on60) < lum(off60) * 0.75, `hue 60° (outside the triad at full saturation) is dimmed ${JSON.stringify({ off60, on60 })}`);
  assert.ok(lum(on0) > lum(off0) * 0.9, `hue 0° (a triad corner) stays bright ${JSON.stringify({ off0, on0 })}`);
  // S/V square top right (embedded square 72 px): saturation clamps on the current hue
  await clickWheel(page, 74 + 34, 74 - 34);
  const square = await currentHsv(page);
  assert.ok(square.s <= triadMaxSat(square.h) + 0.03, `square pick stays inside the mask ${JSON.stringify(square)}`);
  // Ring at 60°: pulled to the nearest colour on the mask
  await clickWheel(page, 74 + Math.cos(Math.PI / 3) * 66.5, 74 + Math.sin(Math.PI / 3) * 66.5);
  const snapped = await currentHsv(page);
  assert.ok(snapped.s <= triadMaxSat(snapped.h) + 0.03 && snapped.s > 0.3, `ring pick snapped onto the mask ${JSON.stringify(snapped)}`);
  assert.equal(await page.getByTestId('gamut-mask-outside').count(), 0);
  await page.getByTestId('gamut-mask-map').waitFor();
  await shot(page, '43-gamut-mask', '[data-testid="gamut-mask-section"]');
  // Snap off: the same pick lands outside and the panel says so
  await page.getByTestId('gamut-mask-snap').click();
  await clickWheel(page, 74 + 34, 74 - 34);
  await clickWheel(page, 74 + Math.cos(Math.PI / 3) * 66.5, 74 + Math.sin(Math.PI / 3) * 66.5);
  const free = await currentHsv(page);
  assert.ok(free.s > triadMaxSat(free.h) + 0.1, `snap off: the pick is free ${JSON.stringify(free)}`);
  await page.getByTestId('gamut-mask-outside').waitFor();
  await page.getByTestId('gamut-mask-snap').click();
  await page.getByTestId('gamut-mask-toggle').click();
  await page.getByTestId('gamut-mask-options').waitFor({ state: 'detached' });
  note('4.3 gamut mask: triad dims the ring by allowed saturation, square and ring picks snap inside, snap off is free', { square, snapped, free });
}

// ---------------------------------------------------------------- 4.3b histograms & split

const filterWindow = (page) => page.locator('[data-tool-window="layer-filter"]');

async function verifyFiltersCompare(page) {
  const layerId = await activeLayerId(page);
  await paintRect(page, layerId, { x: 200, y: 250, w: 800, h: 400 }, [128, 128, 128, 255]);
  await paintRect(page, layerId, { x: 200, y: 250, w: 800, h: 60 }, [200, 60, 40, 255]);
  await setView(page, 600, 450, 0.6);
  await blurFields(page);
  await page.getByRole('button', { name: 'Layer Filters', exact: true }).click();
  const filters = filterWindow(page);
  await filters.getByRole('button', { name: 'Color', exact: true }).first().click();
  await filters.locator('button.atelier-filter-item').and(filters.getByRole('button', { name: 'Levels', exact: true })).click();
  const histogram = page.getByTestId('filter-histogram-canvas');
  await histogram.waitFor();
  const first = await waitFor(page, async () => {
    const ms = await histogram.getAttribute('data-histogram-ms');
    const samples = Number(await histogram.getAttribute('data-histogram-samples'));
    return { ok: Boolean(ms) && samples > 1000, ms: Number(ms), samples };
  }, 10_000, 'live histogram');
  assert.ok(first.ms < 3, `histogram recount ${first.ms} ms < 3 ms`);
  await page.getByTestId('filter-histogram-r').click();
  assert.equal(await page.getByTestId('filter-histogram-r').getAttribute('aria-pressed'), 'true');
  const white = filters.getByRole('spinbutton', { name: 'White point', exact: true }).first();
  await white.fill('128');
  await white.press('Tab');
  const second = await waitFor(page, async () => {
    const ms = Number(await histogram.getAttribute('data-histogram-ms'));
    return { ok: Number.isFinite(ms), ms };
  }, 5000, 'histogram after moving the white point');
  assert.ok(second.ms < 3, `histogram recount after the change ${second.ms} ms < 3 ms`);
  // Preview: grey 128 becomes white
  const left = [400, 500];
  const right = [800, 500];
  await waitFor(page, async () => {
    const [, r] = await readScreen(page, [left, right]);
    return { ok: r[0] >= 250, r };
  }, 10_000, 'levels preview on the canvas');

  // Split on: left before (grey), right after (white)
  await filters.getByTestId('filter-split-toggle').click();
  const handle = page.getByTestId('filter-split-handle');
  await handle.waitFor();
  assert.equal(await handle.getAttribute('aria-valuenow'), '50');
  await page.getByTestId('filter-split-before-label').waitFor();
  const split = await waitFor(page, async () => {
    const [l, r] = await readScreen(page, [left, right]);
    return { ok: Math.abs(l[0] - 128) <= 3 && r[0] >= 250, l, r };
  }, 8000, 'split: before left, after right');
  await shot(page, '43-filter-split');
  await handle.focus();
  await page.keyboard.press('Home');
  const all = await waitFor(page, async () => {
    const [l, r] = await readScreen(page, [left, right]);
    return { ok: l[0] >= 250 && r[0] >= 250, l, r };
  }, 5000, 'line at the left edge: all after');
  await page.keyboard.press('End');
  const none = await waitFor(page, async () => {
    const [l, r] = await readScreen(page, [left, right]);
    return { ok: Math.abs(l[0] - 128) <= 3 && Math.abs(r[0] - 128) <= 3, l, r };
  }, 5000, 'line at the right edge: all before');
  assert.equal(await handle.getAttribute('aria-valuenow'), '100');
  await filters.getByTestId('filter-split-toggle').click();
  await page.getByTestId('filter-split-overlay').waitFor({ state: 'detached' });
  await waitFor(page, async () => {
    const [l] = await readScreen(page, [left]);
    return { ok: l[0] >= 250, l };
  }, 5000, 'split off: the preview everywhere again');
  await filters.getByRole('button', { name: 'Cancel', exact: true }).click();
  await filters.waitFor({ state: 'hidden' });
  await waitFor(page, async () => {
    const [l, r] = await readScreen(page, [left, right]);
    return { ok: Math.abs(l[0] - 128) <= 3 && Math.abs(r[0] - 128) <= 3, l, r };
  }, 8000, 'cancel leaves the layer untouched');
  note('4.3 levels: live L/R/G/B histogram < 3 ms; split shows before | after on the canvas, Home / End move it, off restores', {
    samples: first.samples, ms: [first.ms, second.ms], split: { l: split.l[0], r: split.r[0] }, home: all.l[0], end: none.r[0],
  });
}

// ---------------------------------------------------------------- 4.4 artwork protection

async function verifyProtection(page) {
  // A mid-grey block: Noise Shield's zero mean is measured where nothing clips at 0 / 255
  await paintRect(page, await activeLayerId(page), { x: 60, y: 60, w: 340, h: 160 }, [120, 130, 140, 255]);
  // Baseline: protection off
  await openExport(page, 'merged_png');
  const panel = page.getByTestId('export-protect');
  await panel.waitFor();
  assert.equal(await page.getByTestId('export-watermark-toggle').getAttribute('aria-checked'), 'false', 'watermark off by default');
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'base');
  // Noise Shield alone (medium)
  await page.getByTestId('export-noise-medium').click();
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'noise');

  // Tiled text watermark + medium Noise Shield
  await page.getByTestId('export-watermark-toggle').click();
  await page.getByTestId('export-watermark-options').waitFor();
  await page.getByTestId('export-watermark-text').fill('LUMINA P4');
  await page.getByTestId('export-watermark-layout-tile').click();
  assert.equal(await page.getByTestId('export-watermark-angle').inputValue(), '-30', 'tiles start diagonal');
  await setRange(page.getByTestId('export-watermark-opacity'), 60);
  await setRange(page.getByTestId('export-watermark-size'), 8);
  await page.getByTestId('export-noise-medium').click();
  const previewInk = await waitFor(page, async () => {
    const spread = await page.evaluate(() => {
      const c = document.querySelector('[data-testid="export-watermark-preview"]');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      // The same stand-in gradient without the watermark: count the pixels the marks changed
      const ref = new OffscreenCanvas(c.width, c.height).getContext('2d');
      const grad = ref.createLinearGradient(0, 0, c.width, c.height);
      grad.addColorStop(0, '#3b4a6b');
      grad.addColorStop(0.55, '#c08a5b');
      grad.addColorStop(1, '#f1e6d2');
      ref.fillStyle = grad;
      ref.fillRect(0, 0, c.width, c.height);
      const r = ref.getImageData(0, 0, c.width, c.height).data;
      let changed = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - r[i]) + Math.abs(d[i + 1] - r[i + 1]) + Math.abs(d[i + 2] - r[i + 2]) > 25) changed++;
      return changed;
    });
    return { ok: spread > 50, spread };
  }, 5000, 'the preview shows the watermark');
  await shot(page, '44-protect', '[data-testid="export-protect"]');
  await page.getByTestId('export-watermark-preset-name').fill('Tile test');
  await page.getByTestId('export-watermark-preset-save').click();
  assert.equal(await page.getByTestId('export-watermark-preset').locator('option', { hasText: 'Tile test' }).count(), 1, 'preset saved');
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'tiled');

  // One corner, no noise: only the bottom-right corner changes
  await page.getByTestId('export-watermark-layout-corner').click();
  await page.getByTestId('export-watermark-corner-bottom-right').click();
  await setRange(page.getByTestId('export-watermark-angle'), 0);
  await page.getByTestId('export-noise-off').click();
  await page.getByTestId('export-download').click();
  await captureDownload(page, 'corner');
  // The preset brings the tiled settings back
  await page.getByTestId('export-watermark-preset').selectOption('Tile test');
  assert.equal(await page.getByTestId('export-watermark-layout-tile').getAttribute('aria-checked'), 'true', 'preset applied');
  await closeExport(page);

  const stats = await page.evaluate(() => {
    const { base, noise, tiled, corner } = window.__p4Images;
    const w = base.w, h = base.h;
    const quadrant = [0, 0, 0, 0];
    let marked = 0, noisy = 0, maxNoise = 0, sumNoise = 0, signedNoise = 0, unclipped = 0, cornerOutside = 0, cornerInside = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let d = 0;
      let dc = 0;
      for (let c = 0; c < 3; c++) {
        d = Math.max(d, Math.abs(tiled.data[i + c] - base.data[i + c]));
        dc = Math.max(dc, Math.abs(corner.data[i + c] - base.data[i + c]));
        const dn = noise.data[i + c] - base.data[i + c];
        maxNoise = Math.max(maxNoise, Math.abs(dn));
        sumNoise += Math.abs(dn);
        noisy++;
        if (base.data[i + c] >= 8 && base.data[i + c] <= 247) {
          signedNoise += dn;
          unclipped++;
        }
      }
      if (d > 12) {
        marked++;
        quadrant[(y < h / 2 ? 0 : 2) + (x < w / 2 ? 0 : 1)]++;
      }
      if (dc > 0) {
        if (x > w * 0.6 && y > h * 0.75) cornerInside++;
        else cornerOutside++;
      }
    }
    return { w, h, marked, quadrant, maxNoise, meanNoise: sumNoise / noisy, meanSigned: signedNoise / Math.max(1, unclipped), unclipped, cornerInside, cornerOutside };
  });
  assert.ok(stats.quadrant.every((n) => n > 200), `tiles reach every quadrant ${JSON.stringify(stats.quadrant)}`);
  assert.ok(stats.unclipped > 100_000, `enough unclipped channels to judge the mean (${stats.unclipped})`);
  assert.ok(stats.maxNoise <= 4 && stats.meanNoise > 0.5 && Math.abs(stats.meanSigned) < 0.3,
    `Noise Shield medium: ≤ 4 levels, present, zero-mean (${stats.maxNoise}, |mean| ${stats.meanNoise.toFixed(2)}, mean ${stats.meanSigned.toFixed(3)})`);
  assert.ok(stats.cornerInside > 200 && stats.cornerOutside === 0, `corner watermark only in the corner (${stats.cornerInside} in, ${stats.cornerOutside} out)`);
  note('4.4 protection: tiled text watermark in all quadrants, medium noise ≤ 4 levels, corner mark only bottom right, preset saved and re-applied', {
    previewChanged: previewInk.spread, quadrants: stats.quadrant, maxNoise: stats.maxNoise, meanAbsNoise: Number(stats.meanNoise.toFixed(2)),
    meanNoise: Number(stats.meanSigned.toFixed(3)), corner: stats.cornerInside,
  });
}

// ---------------------------------------------------------------- compact layouts

async function verifyCompact(page) {
  await page.locator('header button[aria-label="Preferences"]').click();
  await page.getByRole('button', { name: /日本語/ }).first().click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.waitForTimeout(300);
  const checks = {};
  // Brush engine: taper block
  await blurFields(page);
  await page.keyboard.press('KeyB');
  await page.locator('button[title="サブツール詳細"]').first().click();
  await page.getByTestId('brush-taper-toggle').click();
  await page.getByTestId('brush-taper-options').waitFor();
  checks.taper = await noHorizontalClip(page, '[data-testid="brush-taper-section"]', 'ja-JP taper block');
  await shot(page, '41-taper-ja-1024', '[data-testid="brush-taper-section"]');
  await page.getByTestId('brush-taper-toggle').click();
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  // Paper popover with the texture options
  await openPaperPopover(page);
  await page.getByTestId('paper-texture-toggle').click();
  await page.getByTestId('paper-texture-options').waitFor();
  checks.paper = await noHorizontalClip(page, '[data-testid="paper-texture-controls"]', 'ja-JP paper texture controls');
  await shot(page, '42-paper-ja-1024', '[data-testid="layer-paper-popover"]');
  await page.getByTestId('paper-texture-toggle').click();
  await page.keyboard.press('Escape');
  // Gamut mask block in the docked colour panel
  await page.getByTestId('gamut-mask-toggle').click();
  await page.getByTestId('gamut-mask-options').waitFor();
  checks.gamut = await noHorizontalClip(page, '[data-testid="gamut-mask-section"]', 'ja-JP gamut mask block');
  await shot(page, '43-gamut-ja-1024', '[data-testid="gamut-mask-section"]');
  await page.getByTestId('gamut-mask-toggle').click();
  // Export dialog with the protection panel open
  await page.locator('header').getByRole('button', { name: 'ファイル', exact: true }).click();
  await page.getByRole('menuitem', { name: /PNG\/PSD\/ORA\/KRA/ }).click();
  await page.getByTestId('export-format-merged_png').click();
  await page.getByTestId('export-watermark-options').waitFor();
  checks.protect = await noHorizontalClip(page, '[data-testid="export-protect"]', 'ja-JP protection panel');
  const modal = await page.evaluate(() => {
    const m = document.querySelector('.atelier-modal').getBoundingClientRect();
    const out = [...document.querySelectorAll('.atelier-modal button')].map((b) => b.getBoundingClientRect())
      .filter((r) => r.width > 0 && (r.left < m.left - 0.5 || r.right > m.right + 0.5)).length;
    return { w: Math.round(m.width), bottom: Math.round(m.bottom), vh: innerHeight, out };
  });
  assert.equal(modal.out, 0, `export dialog buttons inside (${JSON.stringify(modal)})`);
  assert.ok(modal.bottom <= modal.vh, 'export dialog fits the window height');
  checks.exportModal = modal;
  await shot(page, '44-protect-ja-1024');
  // Phone width: the protection panel still fits
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  checks.phone = await noHorizontalClip(page, '[data-testid="export-protect"]', 'ja-JP protection panel at 390 px');
  await shot(page, '44-protect-ja-390');
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await waitForModalsClosed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  note('ja-JP 1024×700 and 390×844: taper block, paper texture controls, gamut mask block and protection panel unclipped', checks);
}

// ---------------------------------------------------------------- main

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v16-phase4-smoke-'));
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
    await installDownloadTrap(page);
    await electronApp.evaluate(() => globalThis.startPhase4Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1200');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('900');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));
    await layerRows(page).first().waitFor({ state: 'visible' });

    if (SECTIONS.has('taper')) await verifyTaper(page);
    if (SECTIONS.has('paper')) await verifyPaperTexture(page);
    if (SECTIONS.has('gamut')) await verifyGamutMask(page);
    if (SECTIONS.has('filters')) await verifyFiltersCompare(page);
    if (SECTIONS.has('protect')) await verifyProtection(page);
    if (SECTIONS.has('compact')) await verifyCompact(page);
  } catch (err) {
    console.error('[Phase4 Smoke Diagnostics]', { consoleErrors, pageErrors, passed: results });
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
  console.log(`v1.6 Phase 4 passed: ${results.length} checks (0 console errors, 0 page errors).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
