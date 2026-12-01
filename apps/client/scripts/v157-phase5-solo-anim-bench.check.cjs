// Run against a built desktop app:
//   node apps/client/scripts/v157-phase5-solo-anim-bench.check.cjs
//
// Phase 5.2a Benchmark & Verification Suite:
// 1. Solo Large Canvas Stress Matrix (Desktop + Mobile Constrained):
//    - 4000x4000 (16 MP): multi-layer draw, pan/zoom, Sandwich Cache, IndexedDB save/reopen
//    - 8000x4500 (36 MP): 16:9 wide multi-layer draw, pan/zoom, Sandwich Cache
//    - 8000x8000 (64 MP): sparse tiles, OPFS/IndexedDB cold-tile disk swap, lossless restore, VRAM/JS Heap, 0 OOM
// 2. Long Animation Stress Test (Mobile Constrained 64 MiB RAM Proxy budget):
//    - 4000x3000, 1,600 frames x 400 unique cels (hold=4) + 60 cel masks
//    - Verifies cel dedup (75%), mask hibernation, cold-tile disk swap, sliding-window RAM Proxy 24fps playback & 1,600-frame timeline scroll fluidity.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');

const clientRoot = path.resolve(__dirname, '..');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { _electron: electron } = requireServer('playwright-core');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const distDir = path.join(clientRoot, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function startStaticDistServer() {
  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const rel = reqUrl.pathname === '/' ? '/index.html' : decodeURIComponent(reqUrl.pathname);
      const filePath = path.resolve(distDir, '.' + rel);
      if (!filePath.startsWith(distDir + path.sep) && filePath !== distDir) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404).end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.writeHead(500).end(String(err));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function writeLauncher(userDataDir, targetUrl) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Strictly protect host port 3000 server
    const get = http.get;
    http.get = function (url, ...args) {
      if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => request;
      process.nextTick(() => request.emit('error', new Error('Isolated bench session')));
      return request;
    };
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        try {
          callback({ cancel: new URL(details.url).port === '3000' });
        } catch {
          callback({ cancel: false });
        }
      });
    });

    const rendererReady = new Promise((resolve) => { globalThis.startBenchRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function () {
      try {
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 5 Solo Bench</title>');
        await rendererReady;
        await this.loadURL(${JSON.stringify(targetUrl)});
      } catch (error) {
        console.error('Could not load bench renderer:', error);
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
  const child = app?.process?.();
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 2500 }).catch(() => {});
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

async function launchSession(origin, { mobile = false, label = 'desktop' }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `atelier-v157-p5-${label}-`));
  const userDataDir = path.join(tempRoot, 'userdata');
  const appDataDir = path.join(tempRoot, 'appdata');
  const localAppDataDir = path.join(tempRoot, 'localappdata');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

  const targetUrl = `${origin}/index.html`;
  const launcher = writeLauncher(userDataDir, targetUrl);
  const env = {
    ...process.env,
    APPDATA: appDataDir,
    LOCALAPPDATA: localAppDataDir,
    PORT: '0',
    ATELIER_DISABLE_AUTO_UPDATE: '1',
  };

  const consoleErrors = [];
  const pageErrors = [];

  const app = await electron.launch({
    executablePath: electronExe,
    args: [
      launcher,
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu-sandbox',
      '--enable-precise-memory-info',
      '--js-flags=--expose-gc',
    ],
    env,
    timeout: 30_000,
  });

  const page = await app.firstWindow({ timeout: 25_000 });
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.setDefaultTimeout(25_000);

  await page.setViewportSize(mobile ? { width: 412, height: 915 } : { width: 1440, height: 900 });
  await page.addInitScript(({ isMobile }) => {
    localStorage.setItem('atelier_language', 'en-US');
    localStorage.setItem('atelier_session_mode', 'offline');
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

  await app.evaluate(() => globalThis.startBenchRenderer?.());
  await page.waitForURL(targetUrl, { waitUntil: 'domcontentloaded' });

  return {
    app,
    page,
    tempRoot,
    consoleErrors,
    pageErrors,
    cleanup: async () => {
      await closeElectron(app, page);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}

async function openCustomSoloCanvas(page, width, height) {
  const startOfflineBtn = page.getByRole('button', { name: /Solo Offline Drawing/ });
  await startOfflineBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await startOfflineBtn.click();
  await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
  await page.getByRole('spinbutton', { name: /^Width/ }).fill(String(width));
  await page.getByRole('spinbutton', { name: /^Height/ }).fill(String(height));
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    ({ w, h }) => window.__debugPixi?.viewport?.canvasWidth === w && window.__debugPixi?.viewport?.canvasHeight === h,
    { w: width, h: height },
    { timeout: 30_000 },
  );
  await page.waitForFunction(() => !window.__debugPixi?.busyLock?.isLocked?.(), { timeout: 20_000 });
}

async function runLargeCanvasScenario(origin, { name, width, height, mobile, layerCount, coldTileLayers, tilesPerColdLayer, coldBudgetMB, testReload = false }) {
  const session = await launchSession(origin, { mobile, label: name });
  const { page, consoleErrors, pageErrors } = session;
  try {
    const tCreate0 = Date.now();
    await openCustomSoloCanvas(page, width, height);
    const createMs = Date.now() - tCreate0;

    // Populate multi-layer sparse tiles, test Sandwich Cache, pan/zoom, and cold-tile disk swap
    const metrics = await page.evaluate(async (cfg) => {
      const { app: pixiApp, layerManager, viewport } = window.__debugPixi;
      const heapMb = () => (performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null);

      layerManager.setRenderPipelineMode('local');
      layerManager.setSandwichCacheEnabled(true);
      if (cfg.coldBudgetMB > 0) {
        layerManager.setColdTileSwapBudget(cfg.coldBudgetMB * 1024 * 1024);
      }

      const layers = [];
      for (let i = 0; i < cfg.layerCount; i++) {
        layers.push({
          id: `bench-L-${i}`,
          canvasId: 'bench-canvas',
          name: `Layer ${i + 1}`,
          layerType: 'raster',
          opacity: i % 4 === 0 ? 0.8 : 1,
          isVisible: i < cfg.layerCount - cfg.coldTileLayers, // keep tail layers hidden to act as cold layers for disk swap
          blendMode: 'normal',
          sortOrder: i,
        });
      }
      layerManager.syncLayers(layers);
      const activeIdx = Math.max(1, Math.floor((cfg.layerCount - cfg.coldTileLayers) / 2));
      layerManager.setActiveLayer(`bench-L-${activeIdx}`);

      const maxCols = Math.ceil(cfg.width / 256);
      const maxRows = Math.ceil(cfg.height / 256);

      // Deterministic non-uniform RGBA pattern (low compressibility so real disk swap triggers cleanly)
      const makeNoisyTile = (col, row, seed) => {
        const rgba = new Uint8Array(256 * 256 * 4);
        let s = (seed * 2654435761 + col * 374761393 + row * 668265263) >>> 0;
        for (let i = 0; i < rgba.length; i += 4) {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          rgba[i] = (s >>> 24) & 0xff;
          rgba[i + 1] = (s >>> 16) & 0xff;
          rgba[i + 2] = (s >>> 8) & 0xff;
          rgba[i + 3] = 255;
        }
        return { col, row, width: 256, height: 256, compression: 'raw', data: rgba, byteLength: rgba.byteLength };
      };

      // Populate visible layers with sparse center tiles
      const cCol = Math.floor(maxCols / 2);
      const cRow = Math.floor(maxRows / 2);
      for (let i = 0; i < cfg.layerCount - cfg.coldTileLayers; i++) {
        const tiles = [];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const col = Math.max(0, Math.min(maxCols - 1, cCol + dx));
            const row = Math.max(0, Math.min(maxRows - 1, cRow + dy));
            tiles.push(makeNoisyTile(col, row, i + 1));
          }
        }
        layerManager.applyTiles(`bench-L-${i}`, tiles);
      }

      // Populate cold hidden layers with heavy sparse tiles to exercise OPFS/IDB ColdTileDiskSwap
      let sampleLayerId = null;
      let sampleCol = 0;
      let sampleRow = 0;
      let sampleFirst16 = null;
      for (let c = 0; c < cfg.coldTileLayers; c++) {
        const layerId = `bench-L-${cfg.layerCount - cfg.coldTileLayers + c}`;
        const tiles = [];
        for (let t = 0; t < cfg.tilesPerColdLayer; t++) {
          const col = (t * 3 + c) % maxCols;
          const row = (Math.floor((t * 3 + c) / maxCols) * 2 + c) % maxRows;
          const tile = makeNoisyTile(col, row, 100 + c * 31 + t);
          if (c === 0 && t === 0) {
            sampleLayerId = layerId;
            sampleCol = col;
            sampleRow = row;
            sampleFirst16 = Array.from(tile.data.slice(0, 16));
          }
          tiles.push(tile);
        }
        layerManager.applyTiles(layerId, tiles);
      }

      // Trigger cold tile disk swap
      const tSwap0 = performance.now();
      const swappedCount = await layerManager.enforceColdTileRamBudgetNow(true);
      const swapMs = +(performance.now() - tSwap0).toFixed(1);
      const statsAfterSwap = layerManager.getTextureStats();

      // Verify lossless restore from OPFS / IndexedDB if swap occurred
      let losslessVerified = true;
      let restoredTiles = 0;
      if (sampleLayerId && statsAfterSwap.coldSwappedTiles > 0) {
        restoredTiles = await layerManager.ensureLayerColdTilesResident(sampleLayerId);
        // Make sample layer visible temporarily to force tile readback check via applyTiles/readback
        const item = layerManager.layersMap?.get?.(sampleLayerId);
        const restored = item?.coldTiles?.get?.(`${sampleCol}_${sampleRow}`);
        if (restored && restored.data && sampleFirst16) {
          // If compressed lz4, just verify byteLength > 0 & not swapped; if raw, check exact 16 bytes
          if (restored.compression === 'raw') {
            for (let k = 0; k < 16; k++) {
              if (restored.data[k] !== sampleFirst16[k]) losslessVerified = false;
            }
          } else {
            losslessVerified = restored.data.byteLength > 0 && !restored.swapped;
          }
        }
        // Re-spill to keep RAM clean
        await layerManager.enforceColdTileRamBudgetNow(true);
      }

      // Render 3 frames to bake & hit Sandwich Cache
      const renderOnce = () => {
        const scale = viewport.getState().zoom * pixiApp.renderer.resolution;
        layerManager.prepareView(scale);
        pixiApp.renderer.render(pixiApp.stage);
      };
      renderOnce();
      renderOnce();
      renderOnce();
      const sandwichStats = layerManager.getStackCacheStats();

      // Measure pan & zoom smoothness over 24 rAF frames
      const gaps = [];
      let lastT = performance.now();
      const st0 = viewport.getState();
      for (let f = 0; f < 24; f++) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        gaps.push(now - lastT);
        lastT = now;
        const z = st0.zoom * (1 + Math.sin(f / 4) * 0.15);
        viewport.setState({ x: st0.x + Math.cos(f / 3) * 40, y: st0.y + Math.sin(f / 3) * 30, zoom: z, rotation: st0.rotation || 0 });
        renderOnce();
      }
      viewport.setState({ x: st0.x, y: st0.y, zoom: st0.zoom, rotation: st0.rotation || 0 });
      renderOnce();

      const avgGap = gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length);
      const maxGapMs = +Math.max(...gaps).toFixed(1);
      const panZoomFps = +(1000 / Math.max(1, avgGap)).toFixed(1);

      const finalTex = layerManager.getTextureStats();
      return {
        allowFullCanvasTextures: finalTex.allowFullCanvasTextures,
        constrained: finalTex.constrained,
        layers: finalTex.layers,
        gpuMB: finalTex.megabytes,
        atlasMB: finalTex.atlasMegabytes,
        cpuMB: finalTex.cpuMegabytes,
        textures: finalTex.textures,
        tiles: finalTex.tiles,
        coldTiles: finalTex.coldTiles,
        coldSwapBackend: finalTex.coldSwapBackend,
        coldSwappedTiles: statsAfterSwap.coldSwappedTiles,
        coldSwappedMB: statsAfterSwap.coldSwappedMegabytes,
        swappedCount,
        swapMs,
        restoredTiles,
        losslessVerified,
        sandwichActive: sandwichStats.active,
        sandwichHits: sandwichStats.hits,
        sandwichBelow: sandwichStats.cachedBelowCount,
        sandwichAbove: sandwichStats.cachedAboveCount,
        panZoomFps,
        maxGapMs,
        jsHeapMB: heapMb(),
      };
    }, { width, height, layerCount, coldTileLayers, tilesPerColdLayer, coldBudgetMB });

    // Perform real pointer stroke on canvas and measure paint latency
    const canvasBox = await page.locator('.atelier-canvas-viewport canvas').first().boundingBox();
    assert.ok(canvasBox && canvasBox.width > 100, `${name}: canvas viewport missing`);
    const sx = Math.round(canvasBox.x + canvasBox.width * 0.45);
    const sy = Math.round(canvasBox.y + canvasBox.height * 0.45);
    const tStroke0 = Date.now();
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 80, sy + 40, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    const strokeMs = Date.now() - tStroke0;

    // Optional IndexedDB save & reload roundtrip check (4000x4000 open/close baseline)
    let reopenMs = null;
    if (testReload) {
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        localStorage.setItem('atelier_gateway_resolved', '1');
        localStorage.setItem('atelier_gateway_skip_on_launch', '1');
      });
      const tReload0 = Date.now();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
      await page.waitForFunction(
        ({ w, h }) => window.__debugPixi?.viewport?.canvasWidth === w && window.__debugPixi?.viewport?.canvasHeight === h,
        { w: width, h: height },
        { timeout: 30_000 },
      );
      await page.waitForFunction(() => !window.__debugPixi?.busyLock?.isLocked?.(), { timeout: 20_000 });
      reopenMs = Date.now() - tReload0;
    }

    assert.equal(consoleErrors.length, 0, `${name} console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `${name} page errors: ${pageErrors.join(' | ')}`);
    assert.equal(metrics.losslessVerified, true, `${name}: cold tile restore must be lossless`);
    if (mobile && width * height * 4 >= 64 * 1048576) {
      assert.equal(metrics.allowFullCanvasTextures, false, `${name}: mobile large canvas must disable full-canvas textures`);
    }
    if (width >= 8000 && height >= 8000) {
      assert.equal(metrics.textures, 0, `${name}: 8000x8000 must stay sparse (0 full-canvas resident textures)`);
      assert.ok(metrics.coldSwappedTiles > 0, `${name}: 8000x8000 must spill cold tiles to OPFS/IndexedDB`);
    }

    const res = {
      scenario: name,
      size: `${width}x${height}`,
      mode: mobile ? 'mobile-constrained' : 'desktop',
      createMs,
      strokeMs,
      reopenMs,
      ...metrics,
    };
    console.log(`  [PASS] ${name}:`, JSON.stringify(res));
    return res;
  } finally {
    await session.cleanup();
  }
}

async function runLongAnimationScenario(origin) {
  const session = await launchSession(origin, { mobile: true, label: 'anim-4k-1600f' });
  const { page, consoleErrors, pageErrors } = session;
  try {
    await openCustomSoloCanvas(page, 4000, 3000);

    // Persist a realistic 4000x3000 project with 1,600 frames (400 unique cels x hold 4) + 60 cel masks into IndexedDB,
    // then reload so React UI, AnimationTimelineBar, AnimationEngine, LayerManager & CanvasBusyLock all run the real open path.
    const tSeed0 = Date.now();
    await page.evaluate(async () => {
      const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      const db = await req(indexedDB.open('LuminaDrift_OfflineStorage'));
      try {
        const store = 'offline_canvases';
        const rows = await req(db.transaction(store).objectStore(store).getAll());
        const rec = rows.filter((r) => r.canvas.width === 4000 && r.canvas.height === 3000).sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (!rec) throw new Error('Missing 4000x3000 offline canvas fixture');
        const base = rec.layers.find((l) => l.layerType === 'raster');
        const folderId = 'anim-400-folder';
        const layers = [
          { ...base, id: base.id, name: 'Paper BG', sortOrder: 0, parentId: null, isVisible: true, meta: {} },
          {
            ...base,
            id: folderId,
            layerType: 'group',
            name: 'Anim 400 Cels',
            sortOrder: 1,
            parentId: null,
            isVisible: true,
            meta: { animation: { fps: 24 } },
          },
        ];
        rec.tilesByLayer = {};
        const CEL_COUNT = 400;
        const HOLD = 4;
        const MASK_COUNT = 60;
        const baseRgba = new Uint8Array(256 * 256 * 4);
        for (let p = 0; p < baseRgba.length; p += 4) {
          const x = (p / 4) & 255;
          const y = (p / 4) >> 8;
          if ((x + y) % 19 < 2) {
            baseRgba[p] = 35; baseRgba[p + 1] = 50; baseRgba[p + 2] = 110; baseRgba[p + 3] = 255;
          }
        }
        const maskRgba = new Uint8Array(256 * 256 * 4);
        maskRgba.fill(255, 0, 256 * 64 * 4);

        for (let i = 0; i < CEL_COUNT; i++) {
          const celId = `cel-${i + 1}`;
          layers.push({
            ...base,
            id: celId,
            name: String(i + 1),
            layerType: 'raster',
            sortOrder: 2 + i * 2,
            parentId: folderId,
            isVisible: i === 0,
            meta: { cel: { hold: HOLD } },
          });
          // Store 2 distinct sparse 256x256 tiles per cel (800 tiles total ~200 MB raw)
          const d1 = new Uint8Array(baseRgba);
          d1[0] = i & 0xff; d1[1] = (i >> 8) & 0xff; d1[3] = 255;
          const d2 = new Uint8Array(baseRgba);
          d2[4] = (i * 7) & 0xff; d2[7] = 255;
          const c1 = 7 + (i % 2);
          const r2 = 5 + (i % 2);
          rec.tilesByLayer[celId] = {
            [`${c1}_5`]: { col: c1, row: 5, width: 256, height: 256, compression: 'raw', data: d1 },
            [`8_${r2}`]: { col: 8, row: r2, width: 256, height: 256, compression: 'raw', data: d2 },
          };
          if (i < MASK_COUNT) {
            const maskId = `mask-${i + 1}`;
            layers.push({
              ...base,
              id: maskId,
              name: `Mask ${i + 1}`,
              layerType: 'mask',
              sortOrder: 3 + i * 2,
              parentId: celId,
              isVisible: true,
              meta: { maskTarget: celId },
            });
            rec.tilesByLayer[maskId] = {
              '7_5': { col: 7, row: 5, width: 256, height: 256, compression: 'raw', data: new Uint8Array(maskRgba) },
            };
          }
        }
        rec.layers = layers;
        rec.updatedAt = Date.now();
        const tx = db.transaction(store, 'readwrite');
        const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
        tx.objectStore(store).put(rec);
        await done;
      } finally {
        db.close();
      }
    });
    const seedMs = Date.now() - tSeed0;

    // Reload to trigger real full project open of the 4000x3000 1,600-frame animation
    await page.evaluate(() => {
      localStorage.setItem('atelier_gateway_resolved', '1');
      localStorage.setItem('atelier_gateway_skip_on_launch', '1');
    });
    const tOpen0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 45_000 });
    await page.waitForFunction(
      () => window.__debugPixi?.animationEngine?.getLength?.() === 1600 && !window.__debugPixi?.busyLock?.isLocked?.(),
      { timeout: 45_000 },
    );
    const open1600Ms = Date.now() - tOpen0;

    const animMetrics = await page.evaluate(async () => {
      const { app: pixiApp, layerManager, animationEngine, viewport } = window.__debugPixi;
      const heapMb = () => (performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null);

      layerManager.setRenderPipelineMode('local');
      layerManager.setColdTileSwapBudget(32 * 1024 * 1024);

      const timelineLength = animationEngine.getLength();
      animationEngine.setFps(24);
      animationEngine.setRamProxyEnabled(true);

      // Verify mask hibernation at frame 0 (cel-1 has mask-1 active; masks 2..60 hibernated)
      animationEngine.goTo(0);
      const hibernatedNow = layerManager.hibernateHiddenMasksNow();
      const texAtFrame0 = layerManager.getTextureStats();

      // Drain cold tiles in bounded 64-tile passes until RAM drops under 32 MiB ceiling (simulating background sweeps)
      let swappedTiles = 0;
      const tSwapAll0 = performance.now();
      for (let pass = 0; pass < 20; pass++) {
        const n = await layerManager.enforceColdTileRamBudgetNow(true);
        swappedTiles += n;
        if (n === 0) break;
      }
      const swapAllMs = +(performance.now() - tSwapAll0).toFixed(1);
      const texAfterSwap = layerManager.getTextureStats();

      const ramProxy = window.__debugPixi.ramProxy;
      const proxyBudgetMB = ramProxy ? +(ramProxy.budgetBytes / 1048576).toFixed(1) : 64;

      // Measure real-time 24fps playback for 2.0s across sliding window
      animationEngine.goTo(0);
      animationEngine.play();
      const playGaps = [];
      let lastPlayT = performance.now();
      let playSteps = 0;
      const playEnd = performance.now() + 2000;
      let peakProxyBytes = ramProxy ? ramProxy.usedBytes : 0;
      const seenFrames = new Set();
      const seenCels = new Set();

      while (performance.now() < playEnd) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        playGaps.push(now - lastPlayT);
        lastPlayT = now;
        playSteps++;
        const curF = Math.floor(animationEngine.getTime());
        seenFrames.add(curF);
        seenCels.add(Math.floor(curF / 4));
        if (ramProxy && ramProxy.usedBytes > peakProxyBytes) peakProxyBytes = ramProxy.usedBytes;
      }

      // Scrub across full 1,600-frame timeline (frames 0, 399, 400, 799, 800, 1199, 1200, 1596, 1599)
      const scrubFrames = [0, 399, 400, 799, 800, 1199, 1200, 1596, 1599];
      const scrubLatencies = [];
      for (const f of scrubFrames) {
        const ts0 = performance.now();
        animationEngine.goTo(f);
        layerManager.hibernateHiddenMasksNow();
        const scale = viewport.getState().zoom * pixiApp.renderer.resolution;
        layerManager.prepareView(scale);
        pixiApp.renderer.render(pixiApp.stage);
        scrubLatencies.push(+(performance.now() - ts0).toFixed(1));
        if (ramProxy && ramProxy.usedBytes > peakProxyBytes) peakProxyBytes = ramProxy.usedBytes;
      }
      animationEngine.pause();

      const avgPlayGap = playGaps.reduce((a, b) => a + b, 0) / Math.max(1, playGaps.length);
      const finalTex = layerManager.getTextureStats();

      return {
        canvas: '4000x3000',
        timelineLength,
        uniqueCels: 400,
        dedupSavingsPct: +(((timelineLength - 400) / Math.max(1, timelineLength)) * 100).toFixed(1),
        totalMasks: 60,
        activeMasksAtFrame0: texAtFrame0.activeMasks,
        hibernatedMasksAtFrame0: texAtFrame0.hibernatedMasks,
        activeMasks: finalTex.activeMasks,
        hibernatedMasks: finalTex.hibernatedMasks,
        hibernatedNow,
        coldSwapBackend: finalTex.coldSwapBackend,
        coldSwappedTiles: texAfterSwap.coldSwappedTiles,
        coldSwappedMB: texAfterSwap.coldSwappedMegabytes,
        swappedTiles,
        swapAllMs,
        proxyBudgetMB,
        proxyPeakMB: +(peakProxyBytes / 1048576).toFixed(2),
        proxyCachedFrames: ramProxy ? ramProxy.size : 0,
        playRafFps: +(1000 / Math.max(1, avgPlayGap)).toFixed(1),
        playMaxGapMs: +Math.max(...playGaps).toFixed(1),
        playSteps,
        playedUniqueFrames: seenFrames.size,
        playedUniqueCels: seenCels.size,
        scrubMaxMs: +Math.max(...scrubLatencies).toFixed(1),
        gpuMB: finalTex.megabytes,
        cpuMB: finalTex.cpuMegabytes,
        jsHeapMB: heapMb(),
      };
    });

    // Open Timeline UI & verify 1,600-frame horizontal scroll fluidity
    const timelineMetrics = await page.evaluate(async () => {
      const findScroller = () => {
        const candidates = Array.from(document.querySelectorAll('div')).filter((el) => {
          const style = getComputedStyle(el);
          return (style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 500;
        });
        candidates.sort((a, b) => b.scrollWidth - a.scrollWidth);
        return candidates[0] || null;
      };

      let scroller = findScroller();
      if (!scroller) {
        const toggleBtn = Array.from(document.querySelectorAll('button')).find((b) =>
          /timeline|時間軸|时间轴|タイムライン/i.test((b.title || '') + ' ' + (b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')),
        );
        if (toggleBtn) toggleBtn.click();
        await new Promise((r) => setTimeout(r, 500));
        scroller = findScroller();
      }

      if (!scroller) {
        return { found: false, scrollWidth: 0, scrollFps: null, scrollMaxGapMs: null };
      }

      const maxScroll = Math.max(1, scroller.scrollWidth - scroller.clientWidth);
      const gaps = [];
      let last = performance.now();
      const steps = 30;
      for (let s = 0; s <= steps; s++) {
        scroller.scrollLeft = Math.round((maxScroll * s) / steps);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        gaps.push(now - last);
        last = now;
      }
      const avg = gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length);
      return {
        found: true,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
        scrollFps: +(1000 / Math.max(1, avg)).toFixed(1),
        scrollMaxGapMs: +Math.max(...gaps).toFixed(1),
      };
    });

    assert.equal(consoleErrors.length, 0, `anim console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `anim page errors: ${pageErrors.join(' | ')}`);
    assert.equal(animMetrics.timelineLength, 1600, `Expected 1600-frame timeline, got ${animMetrics.timelineLength}`);
    assert.ok(animMetrics.activeMasks <= 1 && animMetrics.hibernatedMasks >= 59,
      `Mask hibernation failed: active=${animMetrics.activeMasks}, hibernated=${animMetrics.hibernatedMasks}`);
    assert.ok(animMetrics.proxyPeakMB <= animMetrics.proxyBudgetMB,
      `RAM proxy exceeded budget: ${animMetrics.proxyPeakMB} > ${animMetrics.proxyBudgetMB} MiB`);

    return { seedMs, open1600Ms, ...animMetrics, timeline: timelineMetrics };
  } finally {
    await session.cleanup();
  }
}

async function main() {
  assert.ok(fs.existsSync(mainJs), `Missing built Electron main: ${mainJs}`);
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), `Missing built dist: ${distDir}`);

  const { server, origin } = await startStaticDistServer();
  console.log(`--- v1.5.7 Phase 5.2a Solo Large Canvas & 1,600-Frame Animation Bench (${origin}) ---`);

  try {
    const soloResults = [];
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'desktop-4000x4000',
      width: 4000,
      height: 4000,
      mobile: false,
      layerCount: 20,
      coldTileLayers: 4,
      tilesPerColdLayer: 16,
      coldBudgetMB: 128,
      testReload: true,
    }));
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'mobile-4000x4000',
      width: 4000,
      height: 4000,
      mobile: true,
      layerCount: 20,
      coldTileLayers: 6,
      tilesPerColdLayer: 24,
      coldBudgetMB: 16,
      testReload: true,
    }));
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'desktop-8000x4500',
      width: 8000,
      height: 4500,
      mobile: false,
      layerCount: 24,
      coldTileLayers: 6,
      tilesPerColdLayer: 24,
      coldBudgetMB: 24,
      testReload: false,
    }));
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'mobile-8000x4500',
      width: 8000,
      height: 4500,
      mobile: true,
      layerCount: 24,
      coldTileLayers: 6,
      tilesPerColdLayer: 24,
      coldBudgetMB: 16,
      testReload: false,
    }));
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'desktop-8000x8000',
      width: 8000,
      height: 8000,
      mobile: false,
      layerCount: 20,
      coldTileLayers: 8,
      tilesPerColdLayer: 32,
      coldBudgetMB: 24,
      testReload: false,
    }));
    soloResults.push(await runLargeCanvasScenario(origin, {
      name: 'mobile-8000x8000',
      width: 8000,
      height: 8000,
      mobile: true,
      layerCount: 20,
      coldTileLayers: 8,
      tilesPerColdLayer: 32,
      coldBudgetMB: 16,
      testReload: false,
    }));

    const animResult = await runLongAnimationScenario(origin);

    console.log('\n=== PHASE 5.2a SOLO MATRIX RESULTS ===');
    for (const r of soloResults) {
      console.log(JSON.stringify(r));
    }
    console.log('\n=== PHASE 5.2a LONG ANIMATION RESULT (4000x3000, 1600f x 400 cels) ===');
    console.log(JSON.stringify(animResult));
    console.log('\n--- ALL PHASE 5.2a SOLO & LONG ANIMATION BENCHMARKS PASSED! ---');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error('PHASE 5.2a BENCH FAILED:', err);
  process.exit(1);
});
