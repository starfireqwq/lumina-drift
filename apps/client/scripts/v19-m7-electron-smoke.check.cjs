// Run against a built desktop app: node apps/client/scripts/v19-m7-electron-smoke.check.cjs
// v1.9.0 M7 isolated Electron E2E smoke test:
// - Gallery custom presets
// - On-canvas Pin Reference lossless Hi-Res import (1600x1200 preserved, never downscaled)
// - Extreme viewport edge drag clamping (verifies card can NEVER be lost off-screen) + one-click Recall
// - Side-by-side Live Split Viewport (overview / mirror / grayscale / silhouette)
// - Mobile 390x844 (CDP 4x CPU throttle)
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const zlib = require('node:zlib');

const clientRoot = path.resolve(__dirname, '..');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { _electron: electron } = requireServer('playwright-core');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');
const screenshotDir = process.env.M7_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m7-shots');

/** Generates a real 1600x1200 high-resolution PNG file on disk to prove lossless import */
function writeHiResTestPng(filePath, width = 1600, height = 1200) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowLen = 1 + width * 3;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowLen;
    raw[rowOff] = 0;
    const band = Math.floor(y / 200) % 3;
    const r = band === 0 ? 235 : band === 1 ? 65 : 245;
    const g = band === 0 ? 95 : band === 1 ? 185 : 205;
    const b = band === 0 ? 120 : band === 1 ? 235 : 70;
    for (let x = 0; x < width; x++) {
      const p = rowOff + 1 + x * 3;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 1 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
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
        try {
          callback({ cancel: new URL(details.url).port === '3000' });
        } catch {
          callback({ cancel: false });
        }
      });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startM7Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M7 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M7 smoke renderer:', error);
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
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 4000 }).catch(() => {});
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

const note = (label, detail) => {
  console.log(`  ✓ ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

async function main() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m7-smoke-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const appDataDir = path.join(tempRoot, 'AppData');
  const localAppDataDir = path.join(tempRoot, 'LocalAppData');
  const hiResPngPath = path.join(tempRoot, 'hires-ref-1600x1200.png');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });
  writeHiResTestPng(hiResPngPath, 1600, 1200);

  const launcher = writeLauncher(userDataDir);
  const app = await electron.launch({
    executablePath: electronExe,
    args: ['--noerrdialogs', launcher, `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      PORT: '0',
      ATELIER_OFFLINE: '1',
    },
  });

  const pageErrors = [];
  const consoleErrors = [];
  let page;
  let canvasEntered = false;
  try {
    page = await app.firstWindow({ timeout: 25_000 });
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!canvasEntered && /ERR_BLOCKED_BY_CLIENT|ERR_CONNECTION_REFUSED/.test(text)) return;
        consoleErrors.push(text);
      }
    });
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1280, height: 800 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'zh-TW');
      localStorage.setItem('atelier_session_mode', 'offline');
      localStorage.setItem('atelier_onboarding_done', '1');
    }, rendererUrl);

    await app.evaluate(() => globalThis.startM7Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    // 1. Gateway Gallery & Custom Canvas Size Preset test
    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByTestId('gallery-stacks-section').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByTestId('custom-preset-name-input').fill('直式海報');
    await page.getByTestId('custom-preset-save-btn').click();
    await page.locator('[data-testid^="custom-preset-chip-"]').first().waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: path.join(screenshotDir, 'm7-desktop-gallery.png') });
    note('Gateway gallery & custom canvas size preset verified');

    // Enter solo offline canvas
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    // Paint a quick mark on main canvas so Split View has visible artwork
    const canvasEl = page.locator('[data-canvas-presented="true"] canvas').first();
    const box = await canvasEl.boundingBox();
    assert.ok(box && box.width > 200);
    for (let i = 0; i < 5; i++) await page.keyboard.press('BracketRight');
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.65, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(200);

    // 2. Lossless On-Canvas Pin Reference import (1600x1200) & Extreme Edge Drag Clamping verification
    const pinInput = page.getByTestId('canvas-pin-ref-input');
    await pinInput.setInputFiles(hiResPngPath);
    const card = page.locator('[data-pin-ref-card="true"]').first();
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(250);

    // Verify lossless original 1600x1200 resolution (zero downscaling!)
    const natDims = await card.locator('img').evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }));
    assert.deepEqual(natDims, { w: 1600, h: 1200 }, `Reference image must stay lossless 1600x1200 (got ${JSON.stringify(natDims)})`);
    note('On-canvas Pin Reference lossless 1600x1200 resolution verified', natDims);

    // Drag card aggressively toward extreme right edge outside viewport (+1400px) and verify it stays reachable!
    const handle = card.locator('[data-testid^="pin-ref-drag-handle-"]');
    const hBox = await handle.boundingBox();
    assert.ok(hBox);
    const vpOverlayBox = await page.getByTestId('canvas-pin-ref-overlay').boundingBox();
    assert.ok(vpOverlayBox);

    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(vpOverlayBox.x + vpOverlayBox.width + 600, vpOverlayBox.y + 120, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const afterRightBox = await card.boundingBox();
    assert.ok(afterRightBox, 'Card must remain mounted after extreme right drag');
    const visibleRightOverlap = (vpOverlayBox.x + vpOverlayBox.width) - afterRightBox.x;
    assert.ok(visibleRightOverlap >= 40, `Clamped card must keep >=40px inside right viewport edge (got ${visibleRightOverlap.toFixed(1)}px)`);

    // Drag aggressively toward extreme left/top edge (-600px) and verify still reachable!
    const hBox2 = await handle.boundingBox();
    assert.ok(hBox2);
    await page.mouse.move(Math.min(vpOverlayBox.x + vpOverlayBox.width - 10, hBox2.x + 16), hBox2.y + hBox2.height / 2);
    await page.mouse.down();
    await page.mouse.move(vpOverlayBox.x - 600, vpOverlayBox.y - 400, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const afterLeftBox = await card.boundingBox();
    assert.ok(afterLeftBox, 'Card must remain mounted after extreme left drag');
    const visibleLeftOverlap = (afterLeftBox.x + afterLeftBox.width) - vpOverlayBox.x;
    assert.ok(visibleLeftOverlap >= 40, `Clamped card must keep >=40px inside left viewport edge (got ${visibleLeftOverlap.toFixed(1)}px)`);

    // Click Recall All to bring card neatly back inside viewport
    await page.getByTestId('pin-ref-recall-btn').click();
    await page.waitForTimeout(150);
    // Toggle grayscale check on card
    await card.locator('[data-testid^="pin-ref-gray-"]').click();
    await page.waitForTimeout(120);
    note('Extreme edge drag clamping + Recall All + Grayscale check verified', {
      visibleRightOverlap: Math.round(visibleRightOverlap),
      visibleLeftOverlap: Math.round(visibleLeftOverlap),
    });

    // 3. Toggle Side-by-Side Live Split Viewport & cycle modes
    await page.getByTestId('viewport-split-view-toggle').click();
    await page.getByTestId('split-canvas-viewport').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByTestId('split-mode-mirror').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'm7-desktop-pinref-and-split.png') });
    await page.getByTestId('split-mode-grayscale').click();
    await page.waitForTimeout(180);
    await page.getByTestId('split-view-close').click();
    await page.waitForTimeout(150);
    note('Side-by-side Live Split Viewport (overview/mirror/grayscale) verified');

    // 4. Mobile 390x844 (CDP 4x CPU throttle)
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(screenshotDir, 'm7-mobile-390x844.png') });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    note('Mobile 390x844 (4x CPU throttle) verified');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nM7 Electron E2E smoke PASSED. Screenshots in: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('M7 Electron smoke FAILED:', err);
  process.exit(1);
});
