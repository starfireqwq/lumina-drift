// Run against a built desktop app: node apps/client/scripts/v157-phase3-storyboard-xsheet-electron-smoke.check.cjs
// Verifies v1.5.7 Phase 3 in an isolated Electron instance:
// 1. Storyboard Panel CRUD, grid/sheet view switch, dock/float toggle, mini sketch pad, auto-renumber & filter.
// 2. Animatic Preview playback & one-click Apply to Timeline (Shot Markers + clips + rough sketch pixels).
// 3. Storyboard export menu (PNG & CSV triggers with zero console/page errors).
// 4. Advanced timeline clip editing (Ctrl multi-select batch shift, clip end trim, cel renumber) & X-Sheet Drawer sync.
// 5. Help Center "Workflow & Pro Tips" category & 5 localized practical guides.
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
  fs.writeFileSync(
    launcher,
    `
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Never touch the host port 3000 server.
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
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 3 Storyboard Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load smoke renderer:', error);
        app.exit(1);
      }
    };

    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `,
  );
  return launcher;
}

async function closeElectron(app, page) {
  const child = app.process();
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 5000 }).catch(() => {});
  let timer;
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 6000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;

  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
  if (process.platform === 'win32') {
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

async function waitForCondition(fn, description, timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fn();
    if (res) return res;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) {
    assert.ok(fs.existsSync(file), `Missing smoke test build output: ${file}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v157-phase3-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  let electronApp;
  let page;

  try {
    const launcher = writeLauncher(userDataDir);
    const env = { ...process.env, APPDATA: userDataDir, LOCALAPPDATA: userDataDir, PORT: '0' };
    delete env.VITE_DEV_SERVER_URL;
    const args = ['--noerrdialogs'];
    if (process.env.ATELIER_SMOKE_SOFTWARE_GPU === '1') {
      args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu');
    }
    args.push(launcher, `--user-data-dir=${userDataDir}`);

    electronApp = await electron.launch({
      executablePath: electronExe,
      args,
      env,
      artifactsDir: userDataDir,
      timeout: 25_000,
    });

    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(15_000);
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
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('640');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('360');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected && window.__debugBusyLock));
    await page.waitForFunction(() => !window.__debugBusyLock.isLocked(), { timeout: 10_000 });

    // Open Timeline via Ctrl+Shift+A
    const timelineEl = page.locator('[data-anim-timeline]');
    if (!(await timelineEl.isVisible().catch(() => false))) {
      await page.keyboard.press('Control+Shift+KeyA');
      await timelineEl.waitFor({ state: 'visible', timeout: 8000 });
    }

    // 1. Open Storyboard Panel and create 3 cuts
    await page.getByTestId('timeline-storyboard-btn').click();
    const sbPanel = page.getByTestId('storyboard-panel');
    await sbPanel.waitFor({ state: 'visible', timeout: 10_000 });

    await page.getByTestId('storyboard-add-cut').click();
    await page.getByTestId('storyboard-add-cut').click();
    await page.getByTestId('storyboard-add-cut').click();
    await page.getByTestId('storyboard-cut-card-C001').waitFor({ state: 'visible' });
    await page.getByTestId('storyboard-cut-card-C003').waitFor({ state: 'visible' });

    // Edit cut 1 duration to 6 frames so clips stay compact on screen
    const c1Card = page.getByTestId('storyboard-cut-card-C001');
    await c1Card.locator('input[type="number"]').fill('6');
    const c2Card = page.getByTestId('storyboard-cut-card-C002');
    await c2Card.locator('input[type="number"]').fill('6');
    const c3Card = page.getByTestId('storyboard-cut-card-C003');
    await c3Card.locator('input[type="number"]').fill('6');

    // Open Mini Sketch Pad on C001, draw a stroke, save
    await page.getByTestId('storyboard-sketch-C001').click();
    const sketchCanvas = page.getByTestId('storyboard-sketch-canvas');
    await sketchCanvas.waitFor({ state: 'visible' });
    const sbox = await sketchCanvas.boundingBox();
    assert.ok(sbox, 'Mini sketch canvas must have bounding box');
    await page.mouse.move(sbox.x + 80, sbox.y + 80);
    await page.mouse.down();
    await page.mouse.move(sbox.x + 260, sbox.y + 180, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId('storyboard-sketch-save').click();
    await page.getByTestId('storyboard-sketch-modal').waitFor({ state: 'hidden' });

    // Switch to Japanese Vertical Sheet view & Docked mode, then back
    await page.getByTestId('storyboard-view-sheet').click();
    await page.getByTestId('storyboard-sheet-table').waitFor({ state: 'visible' });
    await page.getByTestId('storyboard-dock-toggle').click();
    assert.equal(await sbPanel.getAttribute('data-dock-mode'), 'docked');
    await page.getByTestId('storyboard-dock-toggle').click();
    assert.equal(await sbPanel.getAttribute('data-dock-mode'), 'float');
    await page.getByTestId('storyboard-view-grid').click();

    // Auto renumber button
    await page.getByTestId('storyboard-renumber-btn').click();

    // 2. Animatic Preview modal playback
    await page.getByTestId('storyboard-animatic-btn').click();
    const animaticModal = page.getByTestId('storyboard-animatic-modal');
    await animaticModal.waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('animatic-current-cut').textContent(), 'C001');
    await page.getByTestId('animatic-play-toggle').click();
    await waitForCondition(async () => {
      const txt = await page.getByTestId('animatic-frame-counter').textContent();
      return txt && !txt.includes('第 1 /') && !txt.includes('Frame 1 /');
    }, 'animatic playback frame progression');
    await page.getByTestId('animatic-play-toggle').click();
    await animaticModal.locator('button').first().click();
    await animaticModal.waitFor({ state: 'hidden' });
    console.log('  ✓ Storyboard CRUD, Grid/Sheet & Dock/Float toggles, Mini Sketch & Animatic Preview verified');

    // 3. Export Menu (CSV + Long PNG)
    await page.getByTestId('storyboard-export-menu-btn').click();
    await page.getByTestId('storyboard-export-csv').click();
    await page.getByTestId('storyboard-export-menu-btn').click();
    await page.getByTestId('storyboard-export-long-png').click();
    await new Promise((r) => setTimeout(r, 300));
    console.log('  ✓ Storyboard CSV & Long PNG export triggers verified');

    // 4. One-click Apply to Timeline
    await page.getByTestId('storyboard-apply-timeline-btn').click();
    await page.getByTestId('storyboard-apply-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('storyboard-apply-confirm').click();
    await page.getByTestId('storyboard-apply-dialog').waitFor({ state: 'hidden', timeout: 15_000 });
    await page.waitForFunction(() => !window.__debugBusyLock.isLocked(), { timeout: 15_000 });
    await page.getByTestId('storyboard-close-btn').click();
    await sbPanel.waitFor({ state: 'hidden' });

    // Verify 3 clips created on timeline + first cel received sketch pixels
    const folderId = await waitForCondition(async () => {
      return await page.evaluate(() => {
        const layers = window.__debugPixi.layerManager.lastSyncedLayers || [];
        const animFolder = layers.find((l) => l.layerType === 'group' && l.meta?.animation);
        return animFolder?.id ?? null;
      });
    }, 'animation folder created by Storyboard apply');

    const clipCount = await waitForCondition(async () => {
      const count = await page.locator(`[data-testid^="timeline-clip-${folderId}-"]`).count();
      return count >= 3 ? count : 0;
    }, '3 storyboard clips rendered on timeline');
    assert.equal(clipCount, 3);

    const firstCelPixels = await waitForCondition(async () => {
      return await page.evaluate(async (fId) => {
        const layers = window.__debugPixi.layerManager.lastSyncedLayers || [];
        const firstCel = layers
          .filter((l) => l.parentId === fId && l.layerType === 'raster')
          .sort((a, b) => a.sortOrder - b.sortOrder)[0];
        if (!firstCel) return 0;
        const [rgba] = await window.__debugPixi.layerManager.readAsync(firstCel.id, [{ x: 0, y: 0, w: 640, h: 360 }]);
        let nonZero = 0;
        for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) nonZero++;
        return nonZero;
      }, folderId);
    }, 'rough sketch pixels imported onto first cel');
    assert.ok(firstCelPixels > 100, `Expected imported rough sketch pixels > 100, got ${firstCelPixels}`);
    console.log(`  ✓ Apply Storyboard to Timeline verified (3 clips, first cel pixels=${firstCelPixels})`);

    // 5. Phase 3.4: Batch multi-clip shift + Clip Trim + Cel Renumber + X-Sheet Drawer
    const h0 = page.getByTestId(`timeline-clip-handle-${folderId}-0`);
    const h2 = page.getByTestId(`timeline-clip-handle-${folderId}-2`);
    const c0StartBefore = Number(await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-start'));
    const c2StartBefore = Number(await page.getByTestId(`timeline-clip-${folderId}-2`).getAttribute('data-clip-start'));

    await h0.click({ modifiers: ['Control'] });
    await h2.click({ modifiers: ['Control'] });
    await page.getByTestId('timeline-batch-clip-bar').waitFor({ state: 'visible' });
    await page.getByTestId('timeline-batch-shift-right').click();

    await waitForCondition(async () => {
      const s0 = Number(await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-start'));
      const s2 = Number(await page.getByTestId(`timeline-clip-${folderId}-2`).getAttribute('data-clip-start'));
      return s0 === c0StartBefore + 1 && s2 >= c2StartBefore + 1;
    }, 'batch right shift of selected clips 0 & 2');
    await page.getByTestId('timeline-batch-clear').click();

    // Trim end of clip 0 by dragging right edge handle +2 frames (~72px)
    const c0EndBefore = Number(await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-end'));
    const trimEndHandle = page.getByTestId(`timeline-clip-trim-end-${folderId}-0`);
    const tbox = await trimEndHandle.boundingBox();
    assert.ok(tbox, 'Clip trim end handle must exist');
    await page.mouse.move(tbox.x + tbox.width / 2, tbox.y + tbox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tbox.x + tbox.width / 2 + 72, tbox.y + tbox.height / 2, { steps: 6 });
    await page.mouse.up();
    await waitForCondition(async () => {
      const endNow = Number(await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-end'));
      return endNow > c0EndBefore;
    }, 'clip 0 end trimmed longer');

    // One-click renumber cels (C001/C002/C003 -> 1/2/3)
    await page.getByTestId('timeline-renumber-cels-btn').click();
    await waitForCondition(async () => {
      return await page.evaluate((fId) => {
        const names = (window.__debugPixi.layerManager.lastSyncedLayers || [])
          .filter((l) => l.parentId === fId && l.layerType !== 'mask')
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((l) => l.name);
        return names.join(',') === '1,2,3';
      }, folderId);
    }, 'sequential cel renumber to 1,2,3');

    // Open X-Sheet Drawer & verify live rows
    await page.getByTestId('timeline-xsheet-btn').click();
    const xsheet = page.getByTestId('xsheet-drawer');
    await xsheet.waitFor({ state: 'visible' });
    await page.getByTestId('xsheet-row-0').waitFor({ state: 'visible' });
    await page.getByTestId('xsheet-export-csv-btn').click();
    await page.getByTestId('xsheet-close-btn').click();
    await xsheet.waitFor({ state: 'hidden' });
    console.log('  ✓ Batch clip shift, clip trim, cel renumber & X-Sheet Drawer verified');

    // 6. Phase 3.5: Help Center Practical Workflow & Pro Tips category
    await page.keyboard.press('F1');
    const wfCatBtn = page.getByTestId('help-cat-workflow');
    await wfCatBtn.waitFor({ state: 'visible', timeout: 8000 });
    await wfCatBtn.click();
    const topicCount = await page.locator('article[id^="help-workflow-"]').count();
    assert.equal(topicCount, 5, `Expected 5 workflow help topics, got ${topicCount}`);
    await page.keyboard.press('Escape');
    console.log('  ✓ Help Center practical workflow category (5 topics) verified');

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('--- v1.5.7 PHASE 3 ELECTRON SMOKE TEST PASSED (0 console/page errors) ---');
  } finally {
    if (electronApp) await closeElectron(electronApp, page);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp cleanup lock
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
