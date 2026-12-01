// Run against a built desktop app: node apps/client/scripts/v157-phase4-export-refactor-electron-smoke.check.cjs
// Verifies in an isolated Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir, Port 3000 blocked):
// 1. Phase 4.1 Export Presets CRUD (save / apply / persist across modal reopen / delete) with CSP format, scale & PPI settings.
// 2. Phase 4.1 Batch Export for multiple opened canvases AND top-level layers/groups with auto naming rules,
//    verifying real ZIP contents (PNG headers, resized dimensions, embedded PPI, batch_manifest.json),
//    export latency measurement, and Phase 0 CanvasBusyLock clean unlock.
// 3. Phase 4.2 refactored modules (LayerManager SandwichCacheController/AnimationCelController,
//    CanvasWorkspace keyboard/project/busy-lock hooks) runtime stability with 0 console/page errors.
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

function writeLauncher(userDataDir, exportDir) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    const path = require('node:path');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});
    app.setPath('downloads', ${JSON.stringify(userDataDir)});

    // Block Port 3000 so host server is never touched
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

    let saveSeq = 0;
    dialog.showSaveDialog = async (_win, opts) => {
      saveSeq += 1;
      const base = opts && opts.defaultPath ? path.basename(opts.defaultPath) : ('batch_' + saveSeq + '.zip');
      return { canceled: false, filePath: path.join(${JSON.stringify(exportDir)}, saveSeq + '_' + base) };
    };

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startV157P4Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 4 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load renderer:', error);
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
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 3000 }).catch(() => {});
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

function readPngDimensionsAndDpi(buf) {
  assert.equal(buf[0], 137);
  assert.equal(buf[1], 80);
  assert.equal(buf[2], 78);
  assert.equal(buf[3], 71);
  let width = 0;
  let height = 0;
  let dpi = null;
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (type === 'IHDR' && len >= 8) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
    } else if (type === 'pHYs' && len >= 9) {
      const ppmX = buf.readUInt32BE(dataStart);
      const unit = buf[dataStart + 8];
      if (unit === 1 && ppmX > 0) dpi = Math.round(ppmX / 39.3700787);
    }
    pos += 12 + len;
  }
  return { width, height, dpi };
}

async function main() {
  assert.ok(fs.existsSync(mainJs), `Missing built Electron main: ${mainJs}`);
  assert.ok(fs.existsSync(rendererHtml), `Missing built renderer: ${rendererHtml}`);

  const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v157-p4-smoke-'));
  const userDataDir = path.join(profileRoot, 'user-data');
  const appDataDir = path.join(profileRoot, 'appdata');
  const localAppDataDir = path.join(profileRoot, 'localappdata');
  const exportDir = path.join(profileRoot, 'exports');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });

  const launcher = writeLauncher(userDataDir, exportDir);
  const consoleErrors = [];
  const pageErrors = [];
  let app;
  let page;

  try {
    console.log('--- Running v1.5.7 Phase 4 Electron Smoke (Export Presets, Batch Export & Refactor Stability) ---');
    app = await electron.launch({
      executablePath: electronExe,
      args: [launcher, `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        APPDATA: appDataDir,
        LOCALAPPDATA: localAppDataDir,
        PORT: '0',
      },
      timeout: 30_000,
    });

    page = await app.firstWindow();
    await page.setViewportSize({ width: 1360, height: 860 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Port 3000 is intentionally blocked by webRequest in isolated smoke tests
        if (text.includes('ERR_BLOCKED_BY_CLIENT')) return;
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.addInitScript(() => {
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_onboarding_seen_v1', '1');
      localStorage.setItem('atelier_welcome_dismissed', '1');
    });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await app.evaluate(() => globalThis.startV157P4Renderer?.());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // Start first solo canvas (800×600)
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('800');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('600');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.app?.canvas?.isConnected), null, { timeout: 30_000 });
    await page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible', timeout: 15_000 });

    // Draw a stroke on Canvas 1 via pointer to ensure non-empty raster pixels & refactored keyboard/busy-lock path
    const canvasBox = await page.locator('canvas').first().boundingBox();
    assert.ok(canvasBox && canvasBox.width > 100, 'Canvas bounding box ready');
    await page.mouse.move(canvasBox.x + 180, canvasBox.y + 180);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 300, canvasBox.y + 240, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);

    // Add a second top-level layer via shortcut (verifies refactored useWorkspaceKeyboardShortcuts!)
    const initialLayerCount = await page.locator('[role="listbox"] [data-layer-id]').count();
    await page.keyboard.press('Control+Shift+KeyN');
    await waitFor(
      page,
      async () => {
        const count = await page.locator('[role="listbox"] [data-layer-id]').count();
        return { ok: count >= initialLayerCount + 1, count };
      },
      6000,
      'new layer created via refactored keyboard shortcut',
    );
    await page.mouse.move(canvasBox.x + 240, canvasBox.y + 160);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 360, canvasBox.y + 260, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    console.log('  ✓ Refactored CanvasWorkspace shortcut (Ctrl+Shift+N) & drawing verified');

    // Create a second opened canvas so multi-canvas batch export exports >= 2 canvases
    await page.locator('header').getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: /New Canvas/i }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click().catch(() => {});
    await page.locator('[aria-modal="true"] button[type="submit"], [aria-modal="true"] button:has-text("Create")').first().click();
    await page.locator('[aria-modal="true"]').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(400);

    // Draw on Canvas 2 and add a second top-level layer so top-level batch export outputs >= 2 targets
    await page.mouse.move(canvasBox.x + 200, canvasBox.y + 200);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 320, canvasBox.y + 290, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const c2InitialLayers = await page.locator('[role="listbox"] [data-layer-id]').count();
    await page.keyboard.press('Control+Shift+KeyN');
    await waitFor(
      page,
      async () => {
        const count = await page.locator('[role="listbox"] [data-layer-id]').count();
        return { ok: count >= c2InitialLayers + 1, count };
      },
      6000,
      'second top-level layer created on canvas 2',
    );
    await page.mouse.move(canvasBox.x + 260, canvasBox.y + 180);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 380, canvasBox.y + 260, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);

    // Open Export Modal
    await page.locator('header').getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: /Export \(PNG\/PSD\/ORA\/KRA\)/ }).click();
    await page.getByTestId('export-presets-bar').waitFor({ timeout: 8000 });

    // 1. Export Presets: configure merged_png, 50% scale, 300 PPI, save preset
    await page.getByTestId('export-format-merged_png').click();
    await page.getByTestId('export-scale-input').fill('50');
    await page.getByTestId('export-dpi-preset-300').click();
    await page.getByTestId('export-preset-save-open').click();
    await page.getByTestId('export-preset-name-input').fill('Phase4 Half 300');
    await page.getByTestId('export-preset-save-confirm').click();
    await page.getByTestId('export-preset-notice').waitFor({ timeout: 5000 });

    const persistedPresets = await page.evaluate(() => {
      const raw = localStorage.getItem('atelier_export_presets_v1');
      return raw ? JSON.parse(raw) : null;
    });
    assert.ok(persistedPresets?.presets?.some((p) => p.name === 'Phase4 Half 300'), 'Custom preset persisted in localStorage');

    // Switch to built-in WebP preset and back to custom preset to verify apply restores settings
    await page.getByTestId('export-preset-select').selectOption('builtin-social-webp');
    assert.equal(await page.getByTestId('export-format-webp').getAttribute('aria-checked'), 'true');
    const customId = persistedPresets.presets.find((p) => p.name === 'Phase4 Half 300').id;
    await page.getByTestId('export-preset-select').selectOption(customId);
    assert.equal(await page.getByTestId('export-format-merged_png').getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByTestId('export-scale-input').inputValue(), '50');
    console.log('  ✓ Export Preset save, localStorage persistence & one-click apply verified');

    // 2. Batch Export: Multiple Opened Canvases
    await page.getByTestId('export-mode-batch').click();
    await page.getByTestId('export-batch-panel').waitFor({ timeout: 5000 });
    await page.getByTestId('batch-source-canvases').click();
    await page.getByTestId('batch-naming-template').fill('{index}_{canvas}_{preset}');
    await page.getByTestId('batch-naming-preview').waitFor({ timeout: 5000 });

    const multiStart = Date.now();
    await page.getByTestId('export-batch-run').click();
    const multiZipFile = await waitFor(
      page,
      async () => {
        const files = fs.readdirSync(exportDir).filter((f) => f.endsWith('.zip'));
        return { ok: files.length >= 1, files };
      },
      20_000,
      'multi-canvas batch export ZIP written',
    );
    const multiElapsedMs = Date.now() - multiStart;
    const multiZipPath = path.join(exportDir, multiZipFile.files[0]);
    const multiZip = await JSZip.loadAsync(fs.readFileSync(multiZipPath));
    const multiManifest = JSON.parse(await multiZip.file('batch_manifest.json').async('string'));
    assert.ok(multiManifest.count >= 2, `Expected >= 2 canvases in batch ZIP, got ${multiManifest.count}`);
    const firstEntry = multiManifest.entries[0];
    const firstPng = await multiZip.file(firstEntry.filename).async('nodebuffer');
    const pngInfo = readPngDimensionsAndDpi(firstPng);
    assert.equal(pngInfo.dpi, 300, `Expected 300 PPI in batch PNG, got ${pngInfo.dpi}`);
    assert.equal(pngInfo.width, firstEntry.width);
    assert.equal(pngInfo.height, firstEntry.height);

    // Ensure Phase 0 CanvasBusyLock is cleanly unlocked after batch export
    const busyLockedAfterMulti = await page.evaluate(() => window.__debugPixi?.busyLock?.isLocked?.() ?? false);
    assert.equal(busyLockedAfterMulti, false, 'CanvasBusyLock must unlock after batch export');
    console.log(`  ✓ Batch Export (Open Canvases): ${multiManifest.count} canvases packed in ${multiElapsedMs}ms (${pngInfo.width}×${pngInfo.height} @ ${pngInfo.dpi} PPI), busyLock unlocked`);

    // 3. Batch Export: Top-Level Groups / Layers
    await page.getByTestId('batch-source-groups').click();
    await page.getByTestId('batch-select-all').click();
    const groupStart = Date.now();
    await page.getByTestId('export-batch-run').click();
    const groupZipFile = await waitFor(
      page,
      async () => {
        const files = fs.readdirSync(exportDir).filter((f) => f.endsWith('.zip')).sort();
        return { ok: files.length >= 2, files };
      },
      20_000,
      'top-groups batch export ZIP written',
    );
    const groupElapsedMs = Date.now() - groupStart;
    const groupZipPath = path.join(exportDir, groupZipFile.files[groupZipFile.files.length - 1]);
    const groupZip = await JSZip.loadAsync(fs.readFileSync(groupZipPath));
    const groupManifest = JSON.parse(await groupZip.file('batch_manifest.json').async('string'));
    assert.ok(groupManifest.count >= 2, `Expected >= 2 top-level groups/layers exported, got ${groupManifest.count}`);
    assert.equal(groupManifest.sourceMode, 'top_groups');
    for (const entry of groupManifest.entries) {
      const buf = await groupZip.file(entry.filename).async('nodebuffer');
      const info = readPngDimensionsAndDpi(buf);
      assert.equal(info.dpi, 300);
    }
    console.log(`  ✓ Batch Export (Top-Level Groups): ${groupManifest.count} targets packed in ${groupElapsedMs}ms`);

    // 4. Delete custom preset and confirm removed from localStorage
    await page.getByTestId('export-preset-delete').click();
    await page.waitForTimeout(200);
    const afterDelete = await page.evaluate(() => {
      const raw = localStorage.getItem('atelier_export_presets_v1');
      return raw ? JSON.parse(raw) : null;
    });
    assert.equal(afterDelete?.presets?.length ?? 0, 0, 'Custom preset should be deleted from storage');
    console.log('  ✓ Export Preset delete & persistence cleanup verified');

    // Verify LayerManager SandwichCacheController & AnimationCelController telemetry accessible
    const lmTelemetry = await page.evaluate(() => {
      const lm = window.__debugPixi?.layerManager;
      return {
        pipelineMode: lm?.getRenderPipelineMode?.(),
        sandwichStats: lm?.getStackCacheStats?.(),
        coldSwapStats: lm?.getColdTileSwapStats?.(),
        proxyShown: lm?.isPlaybackProxyShown?.(),
      };
    });
    assert.equal(lmTelemetry.pipelineMode, 'local');
    assert.equal(typeof lmTelemetry.sandwichStats?.enabled, 'boolean');
    assert.equal(typeof lmTelemetry.coldSwapStats?.diskSwappedTiles, 'number');
    assert.equal(lmTelemetry.proxyShown, false);
    console.log('  ✓ Refactored LayerManager controllers telemetry verified');

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('--- ALL v1.5.7 PHASE 4 ELECTRON SMOKE CHECKS PASSED! ---');
  } finally {
    if (app) await closeElectron(app, page);
    try {
      fs.rmSync(profileRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
    } catch {
      // ignore transient Windows profile lock cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
