// Run against a built desktop app: node apps/client/scripts/v155-csp-export-timeline-electron-smoke.check.cjs
// Verifies in an isolated Electron profile (own APPDATA / LOCALAPPDATA / --user-data-dir, Port 3000 blocked):
// 1. CSP-style image export: format picker (PNG/JPEG/WebP/BMP/TGA), PPI/resize settings, preview toggle,
//    native save location picker (atelier:export-pick-save-file + atelier:export-write-picked-file),
//    and on-disk verification of embedded 600 PPI (PNG pHYs chunk) + resized dimensions.
// 2. Animation timeline folder/layer palette color sync + new animation cel inheriting palette color.
// 3. CSP-style Split Clip, dragging an animation folder clip horizontally on the timeline, and Merge Clips.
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

function writeLauncher(userDataDir, exportTargetPath) {
  const launcher = path.join(userDataDir, 'launch-electron.cjs');
  fs.writeFileSync(launcher, `
    const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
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

    // Stub OS save dialog so the REAL atelier:export-pick-save-file & atelier:export-write-picked-file
    // IPC handlers run end-to-end and write atomically to our isolated temp folder.
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(exportTargetPath)} });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startV155Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>v1.5.5 CSP Smoke</title>');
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
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    if (type === 'IHDR') {
      width = buf.readUInt32BE(pos + 8);
      height = buf.readUInt32BE(pos + 12);
    } else if (type === 'pHYs' && len === 9) {
      const ppm = buf.readUInt32BE(pos + 8);
      const unit = buf[pos + 16];
      if (unit === 1) dpi = Math.round(ppm * 0.0254);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  return { width, height, dpi };
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v155-csp-smoke-'));
  const userDataDir = path.join(tmpRoot, 'user-data');
  const appDataDir = path.join(tmpRoot, 'appdata');
  const localAppDataDir = path.join(tmpRoot, 'local-appdata');
  const exportTargetPath = path.join(tmpRoot, 'csp-output-600ppi.png');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

  const launcher = writeLauncher(userDataDir, exportTargetPath);
  const consoleErrors = [];
  const pageErrors = [];
  let app;
  let page;

  try {
    app = await electron.launch({
      executablePath: electronExe,
      args: [launcher, `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        APPDATA: appDataDir,
        LOCALAPPDATA: localAppDataDir,
        NODE_ENV: 'production',
        PORT: '0',
      },
    });
    page = await app.firstWindow();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await app.evaluate(() => globalThis.startV155Renderer?.());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('800');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('600');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.app?.canvas?.isConnected), null, { timeout: 30_000 });
    await page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible', timeout: 15_000 });

    // ----------------------------------------------------------------
    // 1. CSP-style Image Export (Format, Save Location, 50% Scale, 600 PPI, Preview)
    // ----------------------------------------------------------------
    await page.locator('header').getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: /Export \(PNG\/PSD\/ORA\/KRA\)/ }).click();
    await page.getByTestId('export-format-merged_png').waitFor({ timeout: 8000 });

    // Confirm new BMP and TGA formats are listed
    await page.getByTestId('export-format-bmp').waitFor();
    await page.getByTestId('export-format-tga').waitFor();

    // Select PNG and configure CSP settings: 50% scale, 600 PPI, preview on, choose save path
    await page.getByTestId('export-format-merged_png').click();
    await page.getByTestId('export-image-settings-panel').waitFor();
    await page.getByTestId('export-scale-input').fill('50');
    await page.getByTestId('export-dpi-preset-600').click();
    await page.getByTestId('export-preview-toggle').check();
    await page.getByTestId('export-render-preview').waitFor({ timeout: 10_000 });

    await page.getByTestId('export-choose-location-btn').click();
    await waitFor(
      page,
      async () => {
        const text = await page.getByTestId('export-save-location-path').textContent();
        return { ok: Boolean(text && text.includes('csp-output-600ppi.png')), text };
      },
      8000,
      'picked save path reflected in modal',
    );

    await page.getByTestId('export-download').click();
    await waitFor(
      page,
      async () => ({ ok: fs.existsSync(exportTargetPath) && fs.statSync(exportTargetPath).size > 64 }),
      15_000,
      'exported PNG written to picked save path',
    );

    const written = readPngDimensionsAndDpi(fs.readFileSync(exportTargetPath));
    assert.equal(written.width, 400, `PNG scaled width (${written.width})`);
    assert.equal(written.height, 300, `PNG scaled height (${written.height})`);
    assert.equal(written.dpi, 600, `PNG embedded pHYs DPI (${written.dpi})`);
    console.log(`  ✓ CSP Image Export: picked path, 50% scale (${written.width}×${written.height}), 600 PPI pHYs verified on disk`);

    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('[aria-modal="true"]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});

    // ----------------------------------------------------------------
    // 2. Animation Folder Palette Color -> Timeline Sync & New Cel Color Inheritance
    // ----------------------------------------------------------------
    const timelineEl = page.locator('[data-anim-timeline]');
    if (!(await timelineEl.isVisible().catch(() => false))) {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.keyboard.press('Control+Shift+KeyA');
      await timelineEl.waitFor({ state: 'visible', timeout: 8000 });
    }
    const createAnimBtn = timelineEl.locator('button.atelier-btn--primary').first();
    if (await createAnimBtn.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
      await createAnimBtn.click();
    }

    const readAnim = () =>
      page.evaluate(() => {
        const ls = window.__debugPixi.layerManager.lastSyncedLayers || [];
        const folder = ls.find((l) => l.layerType === 'group' && l.meta && l.meta.animation);
        const cels = folder
          ? ls.filter((l) => l.parentId === folder.id && l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder)
          : [];
        return {
          folder: folder ? { id: folder.id, paletteColor: folder.meta?.paletteColor ?? null } : null,
          cels: cels.map((c) => ({
            id: c.id,
            name: c.name,
            paletteColor: c.meta?.paletteColor ?? null,
            hold: c.meta?.cel?.hold ?? 1,
            gapBefore: c.meta?.cel?.gapBefore ?? 0,
            clipBreak: Boolean(c.meta?.cel?.clipBreak),
          })),
        };
      });

    const initialAnim = await waitFor(page, async () => {
      const s = await readAnim();
      return { ok: Boolean(s.folder && s.cels.length >= 1), s };
    }, 10_000, 'initial animation folder');
    const folderId = initialAnim.s.folder.id;

    // Select animation folder in layer panel and set purple palette color (#C084FC)
    const folderRow = page.locator(`[role="listbox"] [data-layer-id="${folderId}"]`).locator('visible=true').first();
    await folderRow.click();
    await waitFor(
      page,
      async () => {
        const sel = await folderRow.getAttribute('aria-selected');
        return { ok: sel === 'true', sel };
      },
      5000,
      'animation folder selected in layer panel',
    );
    await page.waitForTimeout(200);
    // Click the active (last) visible layer-palette-color-btn
    const btnCount = await page.getByTestId('layer-palette-color-btn').count();
    await page.getByTestId('layer-palette-color-btn').nth(btnCount - 1).click();
    const palettePop = page.getByTestId('layer-palette-color-popover');
    await palettePop.waitFor({ timeout: 5000 });
    await palettePop.getByRole('button', { name: '#C084FC', exact: true }).click();
    await page.keyboard.press('Escape');

    // Verify timeline track label synced to #C084FC
    await waitFor(
      page,
      async () => {
        const attr = await page.getByTestId(`timeline-track-label-${folderId}`).getAttribute('data-palette-color');
        return { ok: attr === '#C084FC', attr };
      },
      8000,
      'timeline track label inherits folder paletteColor #C084FC',
    );

    // Add a new animation cel and verify it automatically carries paletteColor #C084FC
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const beforeCount = (await readAnim()).cels.length;
    await page.keyboard.press('Alt+KeyN');
    const afterAdd = await waitFor(
      page,
      async () => {
        const s = await readAnim();
        return { ok: s.cels.length === beforeCount + 1, s };
      },
      8000,
      'new animation cel created',
    );
    const newestCel = afterAdd.s.cels[afterAdd.s.cels.length - 1];
    assert.equal(newestCel.paletteColor, '#C084FC', `new cel inherited paletteColor (${JSON.stringify(newestCel)})`);
    console.log('  ✓ Timeline Color Sync & New Cel Color Inheritance: folder #C084FC synced to timeline and inherited by new cel');

    // ----------------------------------------------------------------
    // 3. Split Clip, Drag Whole Animation Folder Clip Horizontally, Merge Clips
    // ----------------------------------------------------------------
    // Select frame 1 (second cel, index 1) and split clip at frame 1
    await page.evaluate(() => window.__debugPixi.animationEngine.goTo(1));
    await page.waitForTimeout(200);
    await page.getByTestId('timeline-split-clip-btn').click();
    await waitFor(
      page,
      async () => {
        const count = await page.locator(`[data-testid^="timeline-clip-${folderId}-"]`).count();
        return { ok: count === 2, count };
      },
      8000,
      'split clip created 2 independent clips',
    );

    // Drag right clip header bar right by +3 frames (3 * 36px = 108px)
    const rightHandle = page.getByTestId(`timeline-clip-handle-${folderId}-1`);
    const rBox = await rightHandle.boundingBox();
    assert.ok(rBox, 'right clip drag handle bounding box');
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + rBox.width / 2 + 112, rBox.y + rBox.height / 2, { steps: 8 });
    await page.mouse.up();

    const afterRightDrag = await waitFor(
      page,
      async () => {
        const startAttr = await page.getByTestId(`timeline-clip-${folderId}-1`).getAttribute('data-clip-start');
        return { ok: Number(startAttr) >= 3, startAttr };
      },
      8000,
      'right clip shifted right on timeline',
    );
    const leftStartAfterRightDrag = Number(
      await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-start'),
    );
    assert.equal(leftStartAfterRightDrag, 0, 'left clip stayed at frame 0 while right clip moved');

    // Drag left clip header bar right by +2 frames (into the gap without moving right clip)
    const leftHandle = page.getByTestId(`timeline-clip-handle-${folderId}-0`);
    const lBox = await leftHandle.boundingBox();
    assert.ok(lBox, 'left clip drag handle bounding box');
    await page.mouse.move(lBox.x + lBox.width / 2, lBox.y + lBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lBox.x + lBox.width / 2 + 74, lBox.y + lBox.height / 2, { steps: 6 });
    await page.mouse.up();

    const afterLeftDrag = await waitFor(
      page,
      async () => {
        const startAttr = await page.getByTestId(`timeline-clip-${folderId}-0`).getAttribute('data-clip-start');
        return { ok: Number(startAttr) >= 1, startAttr };
      },
      8000,
      'left clip shifted right into gap',
    );

    // Merge the two clips back into 1
    await page.evaluate((f) => window.__debugPixi.animationEngine.goTo(f), Number(afterRightDrag.startAttr));
    await page.waitForTimeout(150);
    await page.getByTestId('timeline-merge-clips-btn').click();
    await waitFor(
      page,
      async () => {
        const count = await page.locator(`[data-testid^="timeline-clip-${folderId}-"]`).count();
        return { ok: count === 1, count };
      },
      8000,
      'merged clips back into 1 clip',
    );

    console.log(
      `  ✓ Timeline Split / Drag Folder Clip / Merge: split -> right moved to frame ${afterRightDrag.startAttr} -> left moved to frame ${afterLeftDrag.startAttr} -> merged back to 1 clip`,
    );

    assert.equal(consoleErrors.length, 0, `console errors: ${JSON.stringify(consoleErrors)}`);
    assert.equal(pageErrors.length, 0, `page errors: ${JSON.stringify(pageErrors)}`);
    console.log('v1.5.5 CSP Export & Timeline Clips smoke passed: 3 checks (0 console errors, 0 page errors).');
  } finally {
    if (app) await closeElectron(app, page);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
