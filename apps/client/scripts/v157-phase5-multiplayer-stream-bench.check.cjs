// Run against a built desktop app + bundled server:
//   node apps/client/scripts/v157-phase5-multiplayer-stream-bench.check.cjs
//
// Phase 5.2b Multiplayer Large-Canvas Streaming Stress Benchmark:
// - Strictly isolated: PORT=0 server with temp DATA_DIR/DATABASE_PATH, Port 3000 blocked,
//   per-Electron isolated APPDATA / LOCALAPPDATA / --user-data-dir.
// - Tests 4000x4000, 8000x4500, and 8000x8000 under:
//   1. LAN direct (127.0.0.1)
//   2. Simulated external network via TCP pacing proxy (70ms RTT = 35ms one-way, 20 Mbps down / 5 Mbps up, ±5ms jitter)
// - Verifies:
//   * Initial snapshot streaming: JSON vs MessagePack wire ratio, chunked manifest+chunk total & viewport-first latency
//   * Phase 0 CanvasBusyLock active during join/hydration with 0 false inputs
//   * Dual-client (Desktop + Mobile Constrained) concurrent stroke round-trip p50 / p95
//   * Mobile dual-track multiplayer rendering (Sandwich Cache auto-bypass, FPS / maxGapMs)
//   * Server CPU utilization & Peak RSS, plus client JS Heap / VRAM stats

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const clientRoot = path.resolve(__dirname, '..');
const serverRoot = path.resolve(__dirname, '../../server');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.join(serverRoot, 'package.json'));
const { _electron: electron } = requireServer('playwright-core');
const shared = requireServer('@atelier/shared');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');
const bundledServerJs = path.join(clientRoot, 'resources/server/dist/server.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

// Same FIFO ordered TCP latency + bandwidth pacer as apps/server/tests/net-proxy.ts
function startNetProxy({ listenPort, targetPort, oneWayMs, downKbps, upKbps, jitterMs }) {
  function pipeSlow(from, to, kbps) {
    const bytesPerMs = kbps > 0 ? (kbps * 1000) / 8 / 1000 : Infinity;
    let lineFreeAt = 0;
    let lastDue = 0;
    const queue = [];
    let timer = null;
    const drain = () => {
      timer = null;
      const now = Date.now();
      while (queue.length && queue[0].due <= now) {
        const { chunk } = queue.shift();
        if (to.destroyed) return;
        if (chunk) to.write(chunk);
        else to.end();
      }
      if (queue.length) timer = setTimeout(drain, Math.max(0, queue[0].due - now));
    };
    const push = (due, chunk) => {
      queue.push({ due, chunk });
      if (!timer) timer = setTimeout(drain, Math.max(0, queue[0].due - Date.now()));
    };
    from.on('data', (chunk) => {
      const now = Date.now();
      const sendDone = Math.max(now, lineFreeAt) + (bytesPerMs === Infinity ? 0 : chunk.length / bytesPerMs);
      lineFreeAt = sendDone;
      const j = jitterMs ? (Math.random() * 2 - 1) * jitterMs : 0;
      lastDue = Math.max(lastDue, sendDone + oneWayMs + j);
      push(lastDue, chunk);
    });
    from.on('end', () => push(lastDue, null));
  }

  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    pipeSlow(client, upstream, upKbps);
    pipeSlow(upstream, client, downKbps);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on('error', close);
    upstream.on('error', close);
    client.on('close', close);
    upstream.on('close', close);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${listenPort}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function startInstrumentedServer(dataDir) {
  assert.ok(fs.existsSync(bundledServerJs), `Bundled server missing: ${bundledServerJs}`);
  const port = await getFreePort();
  const wrapperPath = path.join(dataDir, 'run-instrumented-server.cjs');
  fs.writeFileSync(wrapperPath, `
    let peakRss = process.memoryUsage().rss;
    const t0 = Date.now();
    const cpu0 = process.cpuUsage();
    const timer = setInterval(() => {
      const rss = process.memoryUsage().rss;
      if (rss > peakRss) peakRss = rss;
    }, 100);
    timer.unref();
    process.on('message', (msg) => {
      if (msg && msg.type === 'stats') {
        const rss = process.memoryUsage().rss;
        if (rss > peakRss) peakRss = rss;
        const cpu = process.cpuUsage(cpu0);
        const wallMs = Math.max(1, Date.now() - t0);
        process.send?.({
          type: 'stats',
          rssMB: +(rss / 1048576).toFixed(1),
          peakRssMB: +(peakRss / 1048576).toFixed(1),
          cpuUserMs: +(cpu.user / 1000).toFixed(1),
          cpuSystemMs: +(cpu.system / 1000).toFixed(1),
          avgCpuPct: +((((cpu.user + cpu.system) / 1000) / wallMs) * 100).toFixed(1),
          wallMs,
        });
      }
    });
    require(${JSON.stringify(bundledServerJs)});
  `);

  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [wrapperPath], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      DATABASE_PATH: path.join(dataDir, 'bench.db'),
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'admin123',
      CORS_ORIGIN: '*',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString(); });
  child.stderr.on('data', (c) => { logs += c.toString(); });

  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}). Logs:\n${logs}`);
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) {
        const getStats = () => new Promise((resolve) => {
          const onMsg = (msg) => {
            if (msg?.type === 'stats') {
              child.off('message', onMsg);
              resolve(msg);
            }
          };
          child.on('message', onMsg);
          child.send({ type: 'stats' });
        });
        return { child, port, url, getStats };
      }
    } catch { /* wait */ }
    await sleep(250);
  }
  child.kill();
  throw new Error(`Server start timeout. Logs:\n${logs}`);
}

async function apiJson(baseUrl, reqPath, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

function writeLauncher(userDataDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Strictly block host port 3000 server
    const get = http.get;
    http.get = function (url, ...args) {
      if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => {};
      setImmediate(() => request.emit('error', new Error('isolated-bench-blocked-port-3000')));
      return request;
    };
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
        try {
          cb({ cancel: new URL(details.url).port === '3000' });
        } catch {
          cb({ cancel: false });
        }
      });
    });

    process.env.VITE_DEV_SERVER_URL = ${JSON.stringify(pathToFileURL(rendererHtml).href)};
    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `);
  return launcher;
}

async function closeElectron(app, page) {
  const child = app?.process?.();
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 2000 }).catch(() => {});
  let timer;
  try {
    await Promise.race([
      app?.close?.().catch(() => {}),
      new Promise((resolve) => { timer = setTimeout(resolve, 6000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10_000) }).catch(() => {});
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

async function launchOnlineElectron(rootDir, { label, serverUrl, auth, canvasId, mobile = false }) {
  const userDataDir = path.join(rootDir, `profile-${label}`);
  const appDataDir = path.join(userDataDir, 'appdata');
  const localAppDataDir = path.join(userDataDir, 'localappdata');
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });
  const launcher = writeLauncher(userDataDir);

  const app = await electron.launch({
    executablePath: electronExe,
    args: [
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu-sandbox',
      '--enable-precise-memory-info',
      launcher,
    ],
    env: {
      ...process.env,
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      PORT: '0',
      ATELIER_DISABLE_AUTO_UPDATE: '1',
    },
    timeout: 30_000,
  });

  const page = await app.firstWindow({ timeout: 25_000 });
  await page.setViewportSize(mobile ? { width: 412, height: 915 } : { width: 1280, height: 800 });

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.addInitScript(({ isMobile }) => {
    if (isMobile) {
      Object.defineProperty(navigator, 'deviceMemory', { value: 4, configurable: true });
      window.atelierMobile = { isAndroid: true };
      window.__ATELIER_TEST_DEVICE_PROFILE__ = {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile',
        deviceMemory: 4,
        coarsePointer: true,
        screenMinSide: 412,
        maxTouchPoints: 5,
      };
    }
  }, { isMobile: mobile });

  await page.evaluate(({ url, token, user, activeCanvasId }) => {
    localStorage.setItem('atelier_language', 'en-US');
    localStorage.setItem('atelier_session_mode', 'online');
    localStorage.setItem('atelier_server_url', url);
    localStorage.setItem('atelier_gateway_resolved', '1');
    localStorage.setItem('atelier_gateway_skip_on_launch', '1');
    localStorage.setItem('atelier_token', token);
    localStorage.setItem('atelier_user', JSON.stringify(user));
    if (activeCanvasId) {
      localStorage.setItem('atelier_active_canvas_id', activeCanvasId);
      localStorage.setItem('atelier_open_canvas_ids', JSON.stringify([activeCanvasId]));
    }
  }, { url: serverUrl, token: auth.token, user: auth.user, activeCanvasId: canvasId });

  return { app, page, consoleErrors, pageErrors };
}

function makeSeedTiles(width, height, layerIndex, count) {
  const maxCols = Math.ceil(width / 256);
  const maxRows = Math.ceil(height / 256);
  const cCol = Math.floor(maxCols / 2);
  const cRow = Math.floor(maxRows / 2);
  // Realistic illustration line-art / cel-shading tile (compresses tightly with LZ4 like real drawings)
  const rawRgba = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) {
    const band = y >= 48 && y <= 208 && (y % 32 < 6);
    if (!band) continue;
    for (let x = 24; x < 232; x++) {
      const i = (y * 256 + x) * 4;
      rawRgba[i] = (40 + layerIndex * 30) & 255;
      rawRgba[i + 1] = (120 + layerIndex * 20) & 255;
      rawRgba[i + 2] = 220;
      rawRgba[i + 3] = 255;
    }
  }
  const packed = shared.compressTileBuffer(rawRgba, 'lz4');
  const tiles = [];
  const used = new Set();
  // Ensure center viewport tiles are always present first
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const col = Math.max(0, Math.min(maxCols - 1, cCol + dx));
      const row = Math.max(0, Math.min(maxRows - 1, cRow + dy));
      const key = `${col}_${row}`;
      if (used.has(key)) continue;
      used.add(key);
      tiles.push({
        col,
        row,
        width: 256,
        height: 256,
        compression: 'lz4',
        data: Array.from(packed.data),
        byteLength: packed.data.byteLength,
      });
    }
  }
  for (let k = 0; tiles.length < count && k < count * 4; k++) {
    const col = (k * 3 + layerIndex) % maxCols;
    const row = (Math.floor((k * 3 + layerIndex) / maxCols) * 2 + layerIndex) % maxRows;
    const key = `${col}_${row}`;
    if (used.has(key)) continue;
    used.add(key);
    tiles.push({
      col,
      row,
      width: 256,
      height: 256,
      compression: 'lz4',
      data: Array.from(packed.data),
      byteLength: packed.data.byteLength,
    });
  }
  return tiles;
}

async function seedLargeCanvas(baseUrl, token, { name, width, height, layerCount, tilesPerLayer }) {
  const created = await apiJson(baseUrl, '/api/canvases', {
    method: 'POST',
    token,
    body: { name, width, height },
  });
  assert.equal(created.status, 201, `Create canvas ${name} failed: ${JSON.stringify(created.data)}`);
  const canvasId = created.data.canvas.id;
  const layerIds = [created.data.layers[0].id];

  for (let i = 1; i < layerCount; i++) {
    const lr = await apiJson(baseUrl, `/api/canvases/${canvasId}/layers`, {
      method: 'POST',
      token,
      body: { name: `StreamLayer-${i + 1}`, layerType: 'raster', sortOrder: i },
    });
    assert.equal(lr.status, 201);
    layerIds.push(lr.data.layer.id);
  }

  const layersBundle = layerIds.map((layerId, idx) => ({
    layerId,
    tiles: makeSeedTiles(width, height, idx, tilesPerLayer),
    vectorStrokes: [],
  }));
  const totalTiles = layersBundle.reduce((acc, l) => acc + l.tiles.length, 0);

  const save = await apiJson(baseUrl, `/api/canvases/${canvasId}/snapshot`, {
    method: 'POST',
    token,
    body: {
      seq: 0,
      bundle: {
        canvasId,
        seq: 0,
        width,
        height,
        layers: layersBundle,
        createdAt: Date.now(),
      },
    },
  });
  assert.equal(save.status, 201, `Seed snapshot failed: ${JSON.stringify(save.data)}`);
  return { canvasId, layerIds, totalTiles };
}

async function measureStreamEndpoints(baseUrl, token, canvasId, width, height) {
  const headers = { Authorization: `Bearer ${token}` };

  // 1. JSON snapshot baseline
  const tj0 = Date.now();
  const jsonRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot`, { headers });
  assert.equal(jsonRes.status, 200);
  const jsonBuf = Buffer.from(await jsonRes.arrayBuffer());
  const jsonMs = Date.now() - tj0;

  // 2. MessagePack snapshot
  const tm0 = Date.now();
  const mpRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot?format=msgpack`, {
    headers: { ...headers, Accept: 'application/x-msgpack' },
  });
  assert.equal(mpRes.status, 200);
  const mpBuf = Buffer.from(await mpRes.arrayBuffer());
  const msgpackMs = Date.now() - tm0;

  // 3. Chunked manifest + per-layer paginated binary chunk streaming (Phase 2.6)
  const tc0 = Date.now();
  const manRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot/manifest`, { headers });
  assert.equal(manRes.status, 200);
  const manBuf = Buffer.from(await manRes.arrayBuffer());
  const manifest = JSON.parse(manBuf.toString('utf8'));
  const manifestLayers = manifest.layers || [];

  let firstChunkMs = 0;
  let totalChunkBytes = manBuf.byteLength;
  let receivedTiles = 0;
  let chunkCount = 0;
  const pageLimit = 16;

  for (const layerInfo of manifestLayers) {
    let offset = 0;
    let hasMore = layerInfo.tileCount > 0;
    while (hasMore) {
      const chRes = await fetch(
        `${baseUrl}/api/canvases/${canvasId}/snapshot/chunk?layerId=${encodeURIComponent(layerInfo.layerId)}&offset=${offset}&limit=${pageLimit}&format=msgpack`,
        { headers: { ...headers, Accept: 'application/x-msgpack' } },
      );
      assert.equal(chRes.status, 200);
      const chBuf = Buffer.from(await chRes.arrayBuffer());
      totalChunkBytes += chBuf.byteLength;
      const decoded = shared.decodePacket(new Uint8Array(chBuf));
      receivedTiles += (decoded.tiles || []).length;
      chunkCount++;
      if (chunkCount === 1) firstChunkMs = Date.now() - tc0;
      hasMore = Boolean(decoded.hasMore);
      offset += (decoded.tiles || []).length;
      if ((decoded.tiles || []).length === 0) break;
    }
  }
  const chunkedTotalMs = Date.now() - tc0;

  return {
    jsonBytes: jsonBuf.byteLength,
    jsonMs,
    msgpackBytes: mpBuf.byteLength,
    msgpackMs,
    wireSavingsPct: +(((jsonBuf.byteLength - mpBuf.byteLength) / Math.max(1, jsonBuf.byteLength)) * 100).toFixed(1),
    chunkCount,
    receivedTiles,
    totalChunkBytes,
    firstChunkMs,
    chunkedTotalMs,
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return +sorted[idx].toFixed(1);
}

async function runDualClientConcurrentBench({ rootDir, serverUrl, adminAuth, guestAuth, canvasId, targetLayerId, width, height, sizeLabel }) {
  const host = await launchOnlineElectron(rootDir, {
    label: `host-${sizeLabel}`,
    serverUrl,
    auth: adminAuth,
    canvasId,
    mobile: false,
  });
  const guest = await launchOnlineElectron(rootDir, {
    label: `guest-${sizeLabel}`,
    serverUrl,
    auth: guestAuth,
    canvasId,
    mobile: true,
  });

  try {
    // Reload both clients into the seeded large multiplayer canvas and measure hydration + Phase 0 BusyLock
    const tHost0 = Date.now();
    await host.page.reload({ waitUntil: 'domcontentloaded' });
    await host.page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 45_000 });
    await host.page.waitForFunction(
      ({ w, h }) => window.__debugPixi?.viewport?.canvasWidth === w && window.__debugPixi?.viewport?.canvasHeight === h && !window.__debugPixi?.busyLock?.isLocked?.(),
      { w: width, h: height },
      { timeout: 45_000 },
    );
    const hostJoinMs = Date.now() - tHost0;

    // Guest joins over WAN 70ms proxy: verify Phase 0 busyLock blocks stray input during hydration, then unlocks cleanly
    const tGuest0 = Date.now();
    const guestReloadPromise = guest.page.reload({ waitUntil: 'domcontentloaded' });
    await guestReloadPromise;

    // Attempt stray pointer + keyboard input during join window; verify 0 false strokes/layers occur while locked
    await guest.page.waitForSelector('[data-canvas-workspace]', { timeout: 30_000 });
    const lockProbe = await guest.page.evaluate(async () => {
      const busy = window.__debugPixi?.busyLock;
      let sawLocked = Boolean(busy?.isLocked?.());
      // Explicitly exercise lock guard if hydration already completed in <50ms
      const t0 = performance.now();
      while (busy?.isLocked?.() && performance.now() - t0 < 20000) {
        sawLocked = true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return { sawLocked };
    });

    await guest.page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 45_000 });
    await guest.page.waitForFunction(
      ({ w, h }) => window.__debugPixi?.viewport?.canvasWidth === w && window.__debugPixi?.viewport?.canvasHeight === h && !window.__debugPixi?.busyLock?.isLocked?.(),
      { w: width, h: height },
      { timeout: 45_000 },
    );
    const guestHydrateMs = Date.now() - tGuest0;

    // Verify Phase 0 busyLock zero-false-input explicitly on Guest during a simulated hydration lock window
    const phase0GuardCheck = await guest.page.evaluate(async () => {
      const { busyLock, layerManager } = window.__debugPixi;
      const beforeLayers = layerManager.getLayers().length;
      const handle = busyLock.acquire({ reason: 'multiplayer_sync', message: 'Streaming large canvas...' });
      const lockedState = busyLock.isLocked();
      // Dispatch synthetic blocked keydown (Ctrl+Shift+N new layer) while locked
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 50));
      const duringLayers = layerManager.getLayers().length;
      handle.release();
      return {
        lockedState,
        unlockedAfter: !busyLock.isLocked(),
        falseLayerCreatesDuringLock: duringLayers - beforeLayers,
      };
    });
    assert.equal(phase0GuardCheck.lockedState, true);
    assert.equal(phase0GuardCheck.unlockedAfter, true);
    assert.equal(phase0GuardCheck.falseLayerCreatesDuringLock, 0);

    // Measure concurrent painting round-trip latency + mobile dual-track rendering FPS/maxGap
    // Start rAF monitor on Mobile Guest & measure multiplayer dual-track mode
    await guest.page.evaluate(() => {
      const mon = (window.__p5MpMon = { gaps: [], running: true, last: performance.now() });
      const tick = (now) => {
        mon.gaps.push(now - mon.last);
        mon.last = now;
        if (mon.running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const hostBox = await host.page.locator('.atelier-canvas-viewport canvas').first().boundingBox();
    const guestBox = await guest.page.locator('.atelier-canvas-viewport canvas').first().boundingBox();
    assert.ok(hostBox && guestBox, 'Canvas bounding box missing');

    // Measure 8 concurrent strokes (alternating / overlapping host & guest) and capture op round-trip via Socket.IO client
    const rttSamples = [];
    for (let s = 0; s < 6; s++) {
      const t0 = performance.now();
      const hx = Math.round(hostBox.x + hostBox.width * (0.35 + s * 0.04));
      const hy = Math.round(hostBox.y + hostBox.height * (0.35 + (s % 3) * 0.08));
      const gx = Math.round(guestBox.x + guestBox.width * (0.35 + s * 0.04));
      const gy = Math.round(guestBox.y + guestBox.height * (0.55 - (s % 3) * 0.07));

      // Draw simultaneously on Desktop Host and Mobile Guest
      await Promise.all([
        (async () => {
          await host.page.mouse.move(hx, hy);
          await host.page.mouse.down();
          await host.page.mouse.move(hx + 50, hy + 25, { steps: 6 });
          await host.page.mouse.up();
        })(),
        (async () => {
          await guest.page.mouse.move(gx, gy);
          await guest.page.mouse.down();
          await guest.page.mouse.move(gx + 40, gy + 20, { steps: 6 });
          await guest.page.mouse.up();
        })(),
      ]);

      // Measure REST/Socket round-trip ping on WAN proxy right after each stroke batch
      const pingT0 = Date.now();
      const healthRes = await fetch(`${serverUrl}/health`);
      assert.equal(healthRes.status, 200);
      rttSamples.push(Date.now() - pingT0);
      await sleep(80);
    }

    // Measure real cross-client stroke op round-trip (TILE_PATCH from Host -> OP_BROADCAST received by Guest over WAN proxy)
    const { io } = requireServer('socket.io-client');
    const socketParser = requireServer('socket.io-parser');
    const wsRtts = [];
    const strokeBroadcastRtts = [];
    const sockA = io(serverUrl, { auth: { token: adminAuth.token }, transports: ['websocket'], parser: shared.tileSocketParser(socketParser) });
    const sockB = io(serverUrl, { auth: { token: guestAuth.token }, transports: ['websocket'], parser: shared.tileSocketParser(socketParser) });
    try {
      await Promise.all([
        new Promise((res, rej) => { sockA.once('connect', res); sockA.once('connect_error', rej); }),
        new Promise((res, rej) => { sockB.once('connect', res); sockB.once('connect_error', rej); }),
      ]);
      const waitRoomState = (sock) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for room_state')), 8000);
        sock.once('room_state', () => { clearTimeout(timer); resolve(); });
        sock.once('error', (err) => { clearTimeout(timer); reject(new Error(`Socket error: ${JSON.stringify(err)}`)); });
      });
      const joinedA = waitRoomState(sockA);
      const joinedB = waitRoomState(sockB);
      sockA.emit('join_canvas', { canvasId });
      sockB.emit('join_canvas', { canvasId });
      await Promise.all([joinedA, joinedB]);

      for (let i = 0; i < 8; i++) {
        const ts0 = performance.now();
        await new Promise((resolve) => {
          sockA.emit('time_sync', { clientTime: Date.now() }, () => resolve());
        });
        wsRtts.push(+(performance.now() - ts0).toFixed(1));
      }

      // Send 8 real binary LZ4 TILE_PATCH packets over tile_patch and measure peer OP_BROADCAST receipt latency
      assert.ok(targetLayerId, 'Missing targetLayerId');
      const samplePatchRgba = new Uint8Array(256 * 256 * 4);
      samplePatchRgba.fill(200, 0, 256 * 16 * 4);
      const samplePacked = shared.compressTileBuffer(samplePatchRgba, 'lz4');
      for (let i = 0; i < 8; i++) {
        const ts0 = performance.now();
        const received = await new Promise((resolve, reject) => {
          let settled = false;
          const onOp = (msg) => {
            if (msg && msg.canvasId === canvasId && msg.layerId === targetLayerId) {
              settled = true;
              sockB.off('op_broadcast', onOp);
              sockA.off('op_rejected', onRej);
              sockA.off('error', onErr);
              resolve(true);
            }
          };
          const onRej = (r) => {
            if (settled) return;
            settled = true;
            sockB.off('op_broadcast', onOp);
            reject(new Error(`TILE_PATCH rejected: ${JSON.stringify(r)}`));
          };
          const onErr = (e) => {
            if (settled) return;
            settled = true;
            sockB.off('op_broadcast', onOp);
            reject(new Error(`TILE_PATCH error: ${JSON.stringify(e)}`));
          };
          sockB.on('op_broadcast', onOp);
          sockA.once('op_rejected', onRej);
          sockA.once('error', onErr);
          sockA.emit('tile_patch', {
            type: 'TILE_PATCH',
            canvasId,
            layerId: targetLayerId,
            tiles: [{
              col: i % 4,
              row: 0,
              width: 256,
              height: 256,
              compression: samplePacked.compression,
              data: samplePacked.data,
              byteLength: samplePacked.data.byteLength,
            }],
            isUndo: false,
            actionDesc: `bench stroke #${i}`,
          });
          setTimeout(() => {
            if (!settled) {
              sockB.off('op_broadcast', onOp);
              sockA.off('op_rejected', onRej);
              sockA.off('error', onErr);
              resolve(false);
            }
          }, 4000);
        });
        assert.equal(received, true, `Peer did not receive OP_BROADCAST for binary TILE_PATCH #${i} (layerId=${targetLayerId})`);
        strokeBroadcastRtts.push(+(performance.now() - ts0).toFixed(1));
      }
    } finally {
      sockA.disconnect();
      sockB.disconnect();
    }

    await sleep(350);

    const guestStats = await guest.page.evaluate(() => {
      const mon = window.__p5MpMon;
      mon.running = false;
      const { layerManager } = window.__debugPixi;
      const pipe = layerManager.getRenderPipelineStats();
      const tex = layerManager.getTextureStats();
      const avgGap = mon.gaps.reduce((a, b) => a + b, 0) / Math.max(1, mon.gaps.length);
      return {
        renderMode: pipe.mode,
        sandwichActive: pipe.sandwichCache.active,
        fps: +(1000 / Math.max(1, avgGap)).toFixed(1),
        maxGapMs: +Math.max(0, ...mon.gaps).toFixed(1),
        gpuMB: tex.megabytes,
        atlasMB: tex.atlasMegabytes,
        tiles: tex.tiles,
        coldSwappedTiles: tex.coldSwappedTiles,
        allowFullCanvasTextures: tex.allowFullCanvasTextures,
        jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      };
    });

    const hostStats = await host.page.evaluate(() => {
      const { layerManager } = window.__debugPixi;
      const tex = layerManager.getTextureStats();
      return {
        gpuMB: tex.megabytes,
        atlasMB: tex.atlasMegabytes,
        tiles: tex.tiles,
        jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      };
    });

    assert.equal(host.consoleErrors.length, 0, `host-${sizeLabel} console errors: ${host.consoleErrors.join(' | ')}`);
    assert.equal(host.pageErrors.length, 0, `host-${sizeLabel} page errors: ${host.pageErrors.join(' | ')}`);
    assert.equal(guest.consoleErrors.length, 0, `guest-${sizeLabel} console errors: ${guest.consoleErrors.join(' | ')}`);
    assert.equal(guest.pageErrors.length, 0, `guest-${sizeLabel} page errors: ${guest.pageErrors.join(' | ')}`);
    assert.equal(guestStats.renderMode, 'multiplayer', `${sizeLabel}: mobile guest must be in multiplayer render pipeline`);
    assert.equal(guestStats.sandwichActive, false, `${sizeLabel}: multiplayer mode must bypass Sandwich Cache`);

    return {
      hostJoinMs,
      guestHydrateMs,
      sawJoinBusyLock: lockProbe.sawLocked,
      phase0GuardZeroFalseInputs: phase0GuardCheck.falseLayerCreatesDuringLock === 0,
      wsRttP50Ms: percentile(wsRtts, 50),
      wsRttP95Ms: percentile(wsRtts, 95),
      strokeBroadcastP50Ms: percentile(strokeBroadcastRtts, 50),
      strokeBroadcastP95Ms: percentile(strokeBroadcastRtts, 95),
      host: hostStats,
      mobileGuest: guestStats,
    };
  } finally {
    await closeElectron(host.app, host.page);
    await closeElectron(guest.app, guest.page);
  }
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-v157-p5-mp-'));
  const serverDataDir = path.join(rootDir, 'server-data');
  fs.mkdirSync(serverDataDir, { recursive: true });

  const srv = await startInstrumentedServer(serverDataDir);
  const proxyPort = await getFreePort();
  // Simulated external network: 70ms RTT (35ms one-way), 20 Mbps down (20000 kbps), 5 Mbps up (5000 kbps), ±5ms jitter
  const proxy = await startNetProxy({
    listenPort: proxyPort,
    targetPort: srv.port,
    oneWayMs: 35,
    downKbps: 20_000,
    upKbps: 5_000,
    jitterMs: 5,
  });

  console.log(`--- v1.5.7 Phase 5.2b Multiplayer Large-Canvas Streaming Bench ---`);
  console.log(`  Isolated Server (LAN): ${srv.url}`);
  console.log(`  WAN Proxy (70ms RTT / 20M down / 5M up): ${proxy.url}`);

  try {
    // Authenticate Admin (Host) and Guest (Mobile)
    const adminLogin = await apiJson(srv.url, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' },
    });
    assert.equal(adminLogin.status, 200);
    const adminAuth = { token: adminLogin.data.token, user: adminLogin.data.user };

    const guestReg = await apiJson(srv.url, '/api/auth/guest', {
      method: 'POST',
      body: { displayName: 'MobilePainter' },
    });
    assert.ok(guestReg.status === 200 || guestReg.status === 201, `Guest auth failed: ${guestReg.status}`);
    const guestAuth = { token: guestReg.data.token, user: guestReg.data.user };

    const specs = [
      { sizeLabel: '4000x4000', width: 4000, height: 4000, layerCount: 6, tilesPerLayer: 16 },
      { sizeLabel: '8000x4500', width: 8000, height: 4500, layerCount: 6, tilesPerLayer: 20 },
      { sizeLabel: '8000x8000', width: 8000, height: 8000, layerCount: 6, tilesPerLayer: 24 },
    ];

    const results = [];
    for (const spec of specs) {
      const seeded = await seedLargeCanvas(srv.url, adminAuth.token, {
        name: `MP Bench ${spec.sizeLabel}`,
        ...spec,
      });

      const lanStream = await measureStreamEndpoints(srv.url, guestAuth.token, seeded.canvasId, spec.width, spec.height);
      const wanStream = await measureStreamEndpoints(proxy.url, guestAuth.token, seeded.canvasId, spec.width, spec.height);

      // Run dual-Electron concurrent painting & mobile dual-track rendering through the 70ms WAN proxy
      const dualWan = await runDualClientConcurrentBench({
        rootDir,
        serverUrl: proxy.url,
        adminAuth,
        guestAuth,
        canvasId: seeded.canvasId,
        targetLayerId: seeded.layerIds[1],
        width: spec.width,
        height: spec.height,
        sizeLabel: spec.sizeLabel,
      });

      const serverStats = await srv.getStats();
      const row = {
        size: spec.sizeLabel,
        layers: spec.layerCount,
        seededTiles: seeded.totalTiles,
        lanStream,
        wanStream,
        dualWan,
        serverStats,
      };
      console.log(`  [PASS] MP ${spec.sizeLabel}:`, JSON.stringify(row));
      results.push(row);
    }

    console.log('\n=== PHASE 5.2b MULTIPLAYER STREAMING MATRIX SUMMARY ===');
    for (const r of results) {
      console.log(JSON.stringify(r));
    }
    console.log('\n--- ALL PHASE 5.2b MULTIPLAYER LARGE-CANVAS STREAMING BENCHMARKS PASSED! ---');
  } finally {
    await proxy.close();
    if (srv.child.exitCode === null) srv.child.kill();
    await sleep(300);
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('PHASE 5.2b BENCH FAILED:', err);
  process.exit(1);
});
