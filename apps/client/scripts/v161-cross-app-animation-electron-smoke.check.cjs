// Run against a built desktop app: node apps/client/scripts/v161-cross-app-animation-electron-smoke.check.cjs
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
const { readPsd } = requireClient('ag-psd');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');
const presentedCanvas = '[data-canvas-presented="true"]';
const trackLabel = '[data-testid^="timeline-track-label-"]';
const projectInput = 'input[type="file"][hidden][accept=".lumina,.psd,.kra,.clip,.zip"]';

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

    // Keep the main process health probe and renderer away from the host Port 3000 server.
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
      const fsNode = require('node:fs');
      const pathNode = require('node:path');
      const downloads = [];
      let pendingDownload = null;
      session.defaultSession.on('will-download', (_event, item) => {
        const filename = item.getFilename();
        const dest = pathNode.join(${JSON.stringify(userDataDir)}, 'downloads', \`\${Date.now()}-\${Math.random().toString(16).slice(2)}-\${filename}\`);
        fsNode.mkdirSync(pathNode.dirname(dest), { recursive: true });
        item.setSavePath(dest);
        item.once('done', (_e, state) => {
          const rec = { filename, savePath: dest, state };
          if (pendingDownload) {
            const resolve = pendingDownload;
            pendingDownload = null;
            resolve(rec);
          } else {
            downloads.push(rec);
          }
        });
      });
      globalThis.waitForElectronDownload = () => downloads.length
        ? Promise.resolve(downloads.shift())
        : new Promise((resolve) => { pendingDownload = resolve; });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startInteropSmokeRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>Animation Interop Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the animation interop smoke renderer:', error);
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
    const kill = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore', windowsHide: true, timeout: 5000,
    });
    if (kill.status !== 0) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

async function downloadTo(electronApp, button, outputPath) {
  const waitDownload = Promise.race([
    electronApp.evaluate(() => globalThis.waitForElectronDownload()),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for Electron download (${path.basename(outputPath)})`)), 45_000)),
  ]);
  await button.click();
  const rec = await waitDownload;
  assert.equal(rec.state, 'completed', `Download completed (${rec.filename})`);
  const extension = path.extname(outputPath);
  assert.equal(path.extname(rec.filename).toLowerCase(), extension, 'Download extension');
  fs.copyFileSync(rec.savePath, outputPath);
  return fs.readFileSync(outputPath);
}

function assertXdts(text) {
  const firstLineEnd = text.indexOf('\n');
  assert.equal(text.slice(0, firstLineEnd).trimEnd(), 'exchangeDigitalTimeSheet Save Data');
  const doc = JSON.parse(text.slice(firstLineEnd + 1));
  assert.equal(doc.version, 5);
  assert.ok(doc.timeTables?.[0]?.fields?.[0]?.tracks?.length >= 1, 'XDTS has an exposure track');
}

async function openTimeline(page) {
  const timeline = page.locator('[data-anim-timeline][data-phase="open"]');
  if (!(await timeline.isVisible())) {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+Shift+KeyA');
  }
  await timeline.waitFor({ state: 'visible' });
  return timeline;
}

async function drawCelLine(page, cel, from, to) {
  await cel.click();
  const layerId = await cel.getAttribute('data-entry-id');
  await page.waitForFunction((id) => {
    const selected = document.querySelector('[role="listbox"] [data-layer-id][aria-selected="true"]');
    return selected?.getAttribute('data-layer-id') === id && Boolean(window.__debugPixi?.layerManager.getLayerItem(id));
  }, layerId);
  await page.keyboard.press('KeyB');
  const [start, end] = await page.evaluate((points) => {
    const { app, viewport } = window.__debugPixi;
    const rect = app.canvas.getBoundingClientRect();
    return points.map(([x, y]) => {
      const point = viewport.canvasToScreen(x, y);
      const clientX = rect.left + point.x;
      const clientY = rect.top + point.y;
      if (!document.elementFromPoint(clientX, clientY)?.closest('.atelier-canvas-viewport')) {
        throw new Error('Stroke point is outside the workspace canvas');
      }
      return { x: clientX, y: clientY };
    });
  }, [from, to]);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}

async function createOfflineAnimation(page) {
  await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
  await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
  await page.getByRole('spinbutton', { name: /^Width/ }).fill('640');
  await page.getByRole('spinbutton', { name: /^Height/ }).fill('480');
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await page.locator(presentedCanvas).waitFor({ state: 'visible', timeout: 30_000 });

  const timeline = await openTimeline(page);
  await timeline.getByRole('button', { name: 'Create Animation Folder', exact: true }).click();
  const cels = timeline.locator('[data-entry]:not([data-blank])');
  await drawCelLine(page, cels.nth(0), [180, 160], [280, 160]);
  await timeline.getByRole('button', { name: 'New Cel', exact: true }).click();
  await drawCelLine(page, cels.nth(1), [360, 320], [460, 320]);
  assert.equal(await cels.count(), 2, 'Two drawing cels');
  return timeline;
}

async function verifyXSheet(electronApp, page, timeline, userDataDir) {
  await timeline.getByTestId('timeline-xsheet-btn').click();
  const drawer = page.getByTestId('xsheet-drawer');
  await drawer.waitFor({ state: 'visible' });
  const xdts = await downloadTo(electronApp, drawer.getByTestId('xsheet-export-xdts-btn'), path.join(userDataDir, 'xsheet.xdts'));
  assertXdts(xdts.toString('utf8'));
  await drawer.getByTestId('xsheet-close-btn').click();
  await drawer.waitFor({ state: 'hidden' });
}

async function verifyInteropExport(electronApp, page, timeline, userDataDir) {
  await timeline.getByTestId('timeline-export-btn').click();
  const modal = page.getByTestId('anim-export-modal');
  await modal.getByTestId('anim-export-mode-interop').click();
  for (const mode of ['layered-psd', 'png-cels', 'both']) {
    const option = modal.getByTestId(`anim-interop-asset-${mode}`);
    await option.click();
    assert.equal(await option.getAttribute('aria-pressed'), 'true', `Select ${mode}`);
  }

  const bundlePath = path.join(userDataDir, 'animation-interop.zip');
  const bytes = await downloadTo(electronApp, page.getByTestId('anim-export-submit'), bundlePath);
  await modal.waitFor({ state: 'hidden' });
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const [xdts] = zip.file(/\.xdts$/i);
  assert.ok(xdts, 'Bundle has an XDTS exposure sheet');
  assertXdts(await xdts.async('string'));

  const [psd] = zip.file(/-cels\.psd$/i);
  assert.ok(psd, 'Bundle has a layered PSD');
  const layered = readPsd(await psd.async('nodebuffer'), {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true,
  });
  assert.deepEqual([layered.width, layered.height], [640, 480]);
  assert.equal(layered.children?.[0]?.children?.length, 2, 'PSD track holds both cel layers');

  const pngs = zip.file(/^cels\/[^/]+\/[^/]+\.png$/i);
  assert.equal(pngs.length, 2, 'Bundle has both cel PNGs');
  const images = await Promise.all(pngs.map((png) => png.async('nodebuffer')));
  for (const image of images) {
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [640, 480]);
  }
  assert.ok(!images[0].equals(images[1]), 'The two PNGs contain different drawings');
  const readme = zip.file('README-import.txt');
  assert.ok(readme && (await readme.async('string')).trim(), 'Bundle has import instructions');
  return bundlePath;
}

async function verifyInteropReimport(page, timeline, bundlePath) {
  const originalTrack = await timeline.locator(trackLabel).getAttribute('data-testid');
  assert.ok(originalTrack, 'Original animation track exists');
  await page.locator(projectInput).setInputFiles(bundlePath);
  await page.getByRole('navigation', { name: 'Canvas Switcher', exact: true })
    .getByRole('tab').nth(1).waitFor({ state: 'attached', timeout: 45_000 });
  const importedTimeline = await openTimeline(page);
  await importedTimeline.locator(`${trackLabel}:not([data-testid="${originalTrack}"])`)
    .waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator(presentedCanvas).waitFor({ state: 'visible', timeout: 30_000 });
  const restoredCels = importedTimeline.locator('[data-entry]:not([data-blank])');
  await restoredCels.nth(1).waitFor({ state: 'visible' });
  assert.equal(await restoredCels.count(), 2, 'Both drawing cels restored in the imported timeline');
}

async function writeMigrationFixtures(userDataDir) {
  const kraPath = path.join(userDataDir, 'migration-fixture.kra');
  const txtPath = path.join(userDataDir, 'notes.txt');
  const clipPath = path.join(userDataDir, 'broken.clip');
  const kra = new JSZip();
  kra.file('mimetype', 'application/x-krita', { compression: 'STORE' });
  kra.file('maindoc.xml', '<DOC syntaxVersion="2.0">'
    + '<IMAGE name="Image" width="64" height="64" x-res="72" y-res="72" colorspacename="RGBA">'
    + '<layers><layer name="Fixture Ink" nodetype="paintlayer" filename="ink" x="0" y="0"'
    + ' opacity="255" visible="1" colorlabel="6"/></layers></IMAGE></DOC>');
  // One VERSION 2 tile with an uncompressed interleaved BGRA pixel.
  const tile = Buffer.alloc(64 * 64 * 4);
  tile.set([210, 90, 35, 255]);
  kra.file('Image/layers/ink', Buffer.concat([
    Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE 4\nDATA 1\n0,0,LZF,${tile.length + 1}\n`),
    Buffer.from([0]),
    tile,
  ]));
  kra.file('Image/layers/ink.defaultpixel', Buffer.alloc(4));
  fs.writeFileSync(kraPath, await kra.generateAsync({ type: 'nodebuffer' }));
  fs.writeFileSync(txtPath, 'Synthetic unsupported input.\n');
  fs.writeFileSync(clipPath, 'CSFCHUNK');
  return [kraPath, txtPath, clipPath];
}

async function verifyBatchMigration(electronApp, page, userDataDir) {
  const fixtures = await writeMigrationFixtures(userDataDir);
  await page.getByTestId('navbar-file-menu').click();
  await page.getByTestId('navbar-batch-migrate').click();
  const modal = page.locator('[data-batch-migrate-modal]').getByRole('dialog', { name: 'Batch Migrate Projects' });
  await modal.waitFor({ state: 'visible' });
  await modal.getByTestId('batch-migrate-file-input').setInputFiles(fixtures);
  const zipOption = modal.getByRole('radio', { name: 'Download ZIP', exact: true });
  await zipOption.check();
  const bytes = await downloadTo(electronApp, modal.getByTestId('batch-migrate-start-btn'), path.join(userDataDir, 'migrated.zip'));
  const summary = modal.getByTestId('batch-migrate-summary');
  await summary.waitFor({ state: 'visible' });
  assert.equal(await summary.locator('[data-testid^="batch-migrate-row-"]').count(), fixtures.length);
  for (const [index, status] of ['success', 'skipped', 'failed'].entries()) {
    const name = path.basename(fixtures[index]);
    const row = summary.getByTestId(`batch-migrate-row-${index}`);
    assert.ok((await row.textContent()).includes(name), `Summary row for ${name}`);
    assert.equal(await row.getAttribute('data-migration-status'), status, name);
  }

  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const outputs = Object.values(zip.files).filter((entry) => !entry.dir);
  assert.deepEqual(outputs.map((entry) => entry.name), ['migration-fixture.lumina']);
  const lumina = await JSZip.loadAsync(await outputs[0].async('nodebuffer'), { checkCRC32: true });
  assert.equal(await lumina.file('mimetype')?.async('string'), 'application/x-lumina-drift-project');
  const project = JSON.parse(await lumina.file('project.json').async('string'));
  assert.equal(project.format, 'lumina-drift-project');
  assert.deepEqual([project.canvas.width, project.canvas.height], [64, 64]);
  const layers = JSON.parse(await lumina.file('layers/hierarchy.json').async('string'));
  const ink = layers.find((layer) => layer.name === 'Fixture Ink' && layer.layerType === 'raster');
  assert.ok(ink, 'Migrated project retains the paint layer');
  const packedTile = await lumina.file(`tiles/layer_${ink.id}.ltiles`)?.async('nodebuffer');
  assert.equal(packedTile?.subarray(0, 4).toString('ascii'), 'LTIL', 'Migrated paint layer has raster data');
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await modal.waitFor({ state: 'hidden' });
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) {
    assert.ok(fs.existsSync(file), `Missing smoke test input: ${file}`);
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v161-interop-smoke-'));
  const consoleErrors = [];
  const pageErrors = [];
  const passed = [];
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
    electronApp = await electron.launch({ executablePath: electronExe, args, env, artifactsDir: userDataDir, timeout: 25_000 });
    page = await electronApp.firstWindow({ timeout: 25_000 });
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_session_mode', 'offline');
    }, rendererUrl);
    await electronApp.evaluate(() => globalThis.startInteropSmokeRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    const timeline = await createOfflineAnimation(page);
    passed.push('640×480 offline animation with two painted cels');
    await verifyXSheet(electronApp, page, timeline, userDataDir);
    passed.push('X-Sheet XDTS v5 download');
    const bundlePath = await verifyInteropExport(electronApp, page, timeline, userDataDir);
    passed.push('interop ZIP with XDTS, layered PSD, cel PNGs and README');
    await verifyInteropReimport(page, timeline, bundlePath);
    passed.push('interop ZIP reopened on a new animated canvas');
    await verifyBatchMigration(electronApp, page, userDataDir);
    passed.push('batch migration ZIP with success, skipped and failed rows');
  } catch (error) {
    console.error('[v1.6.1 Animation Interop Smoke]', { passed, consoleErrors, pageErrors });
    throw error;
  } finally {
    try {
      if (electronApp) await closeElectron(electronApp, page);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }

  assert.equal(consoleErrors.length, 0, `Renderer console errors:\n${consoleErrors.join('\n')}`);
  assert.equal(pageErrors.length, 0, `Uncaught renderer errors:\n${pageErrors.join('\n')}`);
  console.log(`v1.6.1 animation interop passed (0 console errors, 0 page errors)\n${passed.map((item) => `  - ${item}`).join('\n')}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
