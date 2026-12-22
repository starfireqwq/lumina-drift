/**
 * v1.6.0 round 2: online mode (PORT=0 temporary server, never port 3000) in an isolated Electron profile
 * (own --user-data-dir, APPDATA, LOCALAPPDATA):
 *   B2  brush velocity dynamics from the Brush Details window: a fast stroke comes out thicker than a slow
 *       one only while "size ← speed" is on; the full-speed setting is kept.
 *   E1  time-lapse recording of the room's operations with a 1:1 crop, a signature, a 15 s target and a
 *       1.5 s end hold: the exported video is decoded and measured.
 * From the repo root: pnpm --filter @atelier/client build:electron; node apps/client/scripts/v16-r2-online-timelapse-brush-electron-smoke.check.cjs
 * Optional: R2_SHOTS=<folder> keeps a frame of the video and screenshots.
 */
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const zlib = require('node:zlib');

const clientRoot = path.resolve(__dirname, '..');
const serverRoot = path.resolve(__dirname, '../../server');
const repoRoot = path.resolve(clientRoot, '../..');
const requireServer = createRequire(path.join(serverRoot, 'package.json'));
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const electronExe = path.join(clientRoot, 'node_modules/electron/dist/electron.exe');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const checkTimeout = 15_000;

const results = [];
const passed = (message, detail) => { results.push(message); console.log('✓ ' + message + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); };
const note = (message) => console.log('  · ' + message);

async function withinCheckTime(promise, label, timeout = checkTimeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out after ' + timeout / 1000 + ' s')), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function poll(read, matches, label, timeout = checkTimeout) {
  return withinCheckTime((async () => {
    const deadline = Date.now() + timeout;
    let observed = await read();
    while (!matches(observed)) {
      const remaining = deadline - Date.now();
      assert.ok(remaining > 0, label + ' timed out; last value: ' + JSON.stringify(observed)?.slice(0, 200));
      await new Promise((resolve) => setTimeout(resolve, Math.min(120, remaining)));
      observed = await read();
    }
    return observed;
  })(), label, timeout + 1000);
}

function waitForExit(proc, timeout) {
  if (proc.exitCode != null || proc.signalCode != null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      resolve(false);
    }, timeout);
    proc.once('exit', onExit);
  });
}

async function stopOwnedProcess(proc) {
  if (!proc?.pid || proc.exitCode != null || proc.signalCode != null) return;
  proc.kill('SIGTERM');
  if (await waitForExit(proc, 2000)) return;
  const killer = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  killer.on('error', () => {});
  assert.ok(await waitForExit(proc, 5000), 'Isolated process did not exit after cleanup');
}

function runTsx(script, output) {
  const tsxImportUrl = pathToFileURL(requireServer.resolve('tsx')).href;
  const result = spawnSync(process.execPath, ['--import', tsxImportUrl, path.join(__dirname, script), output], {
    cwd: repoRoot, encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  assert.equal(result.status, 0, script + ' failed: ' + String(result.stderr || result.error || '').slice(0, 300));
  assert.ok(fs.existsSync(output), script + ' wrote no file');
  return fs.readFileSync(output);
}

async function startTempServer(dataDir) {
  const appModuleUrl = pathToFileURL(path.join(serverRoot, 'src/app.ts')).href;
  const tsxImportUrl = pathToFileURL(requireServer.resolve('tsx')).href;
  const launcherPath = path.join(dataDir, 'launch-temp-server.mjs');
  fs.writeFileSync(launcherPath, [
    'import { buildApp } from ' + JSON.stringify(appModuleUrl) + ';',
    'const app = await buildApp();',
    'const addr = await app.listen({ port: 0, host: "127.0.0.1" });',
    'if (new URL(addr).port === "3000") throw new Error("Reserved server port");',
    'console.log("TEST_SERVER_READY=" + addr);',
    'process.on("SIGTERM", async () => { await app.close(); process.exit(0); });',
  ].join('\n'), 'utf8');
  const proc = spawn(process.execPath, ['--import', tsxImportUrl, launcherPath], {
    cwd: serverRoot,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      DATABASE_PATH: path.join(dataDir, 'online-smoke.db'),
      PORT: '0',
      HOST: '127.0.0.1',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'admin123',
      JWT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  try {
    const ready = new Promise((resolve, reject) => {
      let stderr = '';
      let stdout = '';
      proc.stdout.on('data', (chunk) => {
        stdout = (stdout + chunk).slice(-4096);
        const match = stdout.match(/TEST_SERVER_READY=(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
        if (match) resolve(match[1]);
      });
      proc.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-400); });
      proc.once('error', reject);
      proc.once('exit', (code) => reject(new Error('Temp server exited (' + code + '): ' + stderr.trim())));
    });
    const url = await withinCheckTime(ready, 'Temp server startup');
    return { proc, url };
  } catch (error) {
    await stopOwnedProcess(proc);
    throw error;
  }
}

function isolatedLauncher(userDataDir, appData) {
  const { app, session } = require('electron');
  const childProcess = require('node:child_process');
  const http = require('node:http');
  const { EventEmitter } = require('node:events');
  app.setPath('appData', appData);
  app.setPath('userData', userDataDir);
  app.setPath('sessionData', userDataDir);

  // Block the startup probe, renderer requests, and embedded server launch on the reserved port.
  const get = http.get;
  http.get = function (url, ...args) {
    const port = typeof url === 'string' || url instanceof URL ? new URL(url).port : url?.port;
    if (String(port) === '3000') {
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => request;
      process.nextTick(() => request.emit('error', new Error('Reserved server port')));
      return request;
    }
    return get.call(this, url, ...args);
  };
  const fork = childProcess.fork;
  childProcess.fork = function (file, args, options) {
    const opts = Array.isArray(args) ? options : args ?? options;
    if (String(opts?.env?.PORT) === '3000') {
      throw new Error('Reserved server port');
    }
    return fork.apply(this, arguments);
  };
  require('node:module').syncBuiltinESMExports();
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: new URL(details.url).port === '3000' });
    });
  });
}

async function launchIsolated(tempRoot, apps, label) {
  assert.ok(fs.existsSync(electronExe), 'Missing Electron executable');
  assert.ok(fs.existsSync(mainJs), 'Missing compiled Electron main');
  assert.ok(fs.existsSync(path.join(clientRoot, 'dist/index.html')), 'Missing compiled renderer');
  const userDataDir = fs.mkdtempSync(path.join(tempRoot, 'electron-' + label + '-'));
  assert.equal(path.dirname(path.resolve(userDataDir)), tempRoot, 'Electron profile must be inside the smoke directory');
  const appData = path.join(userDataDir, 'app-data');
  const localAppData = path.join(userDataDir, 'local-app-data');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  const launcherPath = path.join(userDataDir, 'online-launcher.cjs');
  fs.writeFileSync(launcherPath, [
    '(' + isolatedLauncher.toString() + ')(' + JSON.stringify(userDataDir) + ', ' + JSON.stringify(appData) + ');',
    'require(' + JSON.stringify(mainJs) + ');',
  ].join('\n'), 'utf8');
  const env = { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData, PORT: '0' };
  delete env.VITE_DEV_SERVER_URL;
  const { _electron: electron } = requireServer('playwright-core');
  const app = await electron.launch({
    executablePath: electronExe,
    args: [launcherPath, '--user-data-dir=' + userDataDir],
    env,
    timeout: checkTimeout,
  });
  apps.push(app);
  const pageErrors = [];
  const dialogs = [];
  const consoleErrors = [];
  app.context().on('weberror', (event) => pageErrors.push(event.error().message));
  const page = await app.firstWindow({ timeout: checkTimeout });
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  const blockedReserved = [];
  page.on('requestfailed', (req) => {
    if (!req.failure()?.errorText?.includes('BLOCKED')) return;
    console.log('  · blocked request: ' + req.url());
    // The launcher blocks port 3000 on purpose (the resident server is never touched); Chromium logs each one.
    if (new URL(req.url()).port === '3000') blockedReserved.push(req.url());
  });
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    dialog.dismiss().catch(() => {});
  });
  page.setDefaultTimeout(checkTimeout);
  page.setDefaultNavigationTimeout(checkTimeout);
  await withinCheckTime(page.setViewportSize({ width: 1440, height: 900 }), 'Setting the viewport size');
  await page.waitForLoadState('domcontentloaded');
  return { app, page, pageErrors, consoleErrors, dialogs, userDataDir, blockedReserved };
}

async function closeApps(apps) {
  const results = await Promise.allSettled(apps.splice(0).map(async (app) => {
    try {
      await withinCheckTime(app.close(), 'Closing isolated Electron');
    } catch (error) {
      await stopOwnedProcess(app.process());
      throw error;
    }
  }));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}

async function waitForCanvas(page, width, height) {
  await page.locator('[data-canvas-presented="true"]').waitFor();
  await page.waitForFunction(({ width, height }) => {
    const debug = window.__debugPixi;
    return debug?.layerManager && debug.softProof && debug.tileEngine?.canvasWidth === width
      && debug.tileEngine.canvasHeight === height;
  }, { width, height });
}

async function enterOfflineCanvas(page) {
  await withinCheckTime(page.evaluate(() => localStorage.setItem('atelier_language', 'en-US')), 'Setting the UI language');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
  await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
  await page.getByRole('spinbutton', { name: /^Width/ }).fill('768');
  await page.getByRole('spinbutton', { name: /^Height/ }).fill('640');
  await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
  await waitForCanvas(page, 768, 640);
}

function expectNoPageErrors(launched, label) {
  assert.equal(launched.pageErrors.length, 0, label + ' page error: ' + launched.pageErrors[0]);
  assert.equal(launched.dialogs.length, 0, label + ' dialog: ' + launched.dialogs[0]);
}

async function waitForModalsClosed(page) {
  await page.locator('[aria-modal="true"]').first().waitFor({ state: 'detached' }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[aria-modal="true"]'));
}

async function postJson(url, route, body, token) {
  const response = await fetch(url + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(checkTimeout),
  });
  if (!response.ok) throw new Error(route + ' returned ' + response.status + ': ' + (await response.text()).slice(0, 200));
  return response.json();
}

const W = 1200;
const H = 900;
const SHOTS = process.env.R2_SHOTS || '';

async function setView(page, centerX, centerY, zoom) {
  await page.evaluate(({ centerX, centerY, zoom }) => {
    const { app, viewport } = window.__debugPixi;
    viewport.setState({ zoom, rotation: 0 });
    const rect = app.canvas.getBoundingClientRect();
    const host = (document.querySelector('.atelier-canvas-viewport') || app.canvas).getBoundingClientRect();
    const p = viewport.canvasToScreen(centerX, centerY);
    viewport.panBy(host.left + host.width / 2 - (rect.left + p.x), host.top + host.height / 2 - (rect.top + p.y));
  }, { centerX, centerY, zoom });
  await page.waitForTimeout(120);
}
const toClient = (page, x, y) => page.evaluate(({ x, y }) => {
  const { app, viewport } = window.__debugPixi;
  const rect = app.canvas.getBoundingClientRect();
  const p = viewport.canvasToScreen(x, y);
  return { x: rect.left + p.x, y: rect.top + p.y };
}, { x, y });

/** A horizontal stroke from canvas x0 to x1 at row y: slow = many small, spaced moves; fast = a few big ones */
async function stroke(page, y, x0, x1, fast) {
  const a = await toClient(page, x0, y);
  const b = await toClient(page, x1, y);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const steps = fast ? 4 : 80;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y);
    if (!fast) await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(400);
}

/** Painted thickness (canvas px) of the stroke around row y, read in columns x0..x1 of the composite */
function thickness(page, y, x0, x1) {
  return page.evaluate(async ({ y, x0, x1, W }) => {
    const pixels = await window.__debugPixi.layerManager.readVisibleCompositeAsync();
    const widths = [];
    for (let x = x0; x <= x1; x += 20) {
      let n = 0;
      for (let yy = Math.max(0, y - 80); yy < y + 80; yy++) {
        const i = (yy * W + x) * 4;
        const a = pixels[i + 3];
        const dark = a > 16 && Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 200;
        if (dark) n++;
      }
      widths.push(n);
    }
    widths.sort((p, q) => p - q);
    return widths[Math.floor(widths.length / 2)];
  }, { y, x0, x1, W });
}

async function setRangeValue(locator, value) {
  await locator.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function verifyBrushVelocity(page) {
  await page.keyboard.press('b');
  await setView(page, W / 2, H / 2, 0.6);
  // A 40 px brush, so widths are easy to read
  await page.locator('button[title="Brush Details"]').first().click();
  const sizeRange = page.locator('[aria-modal="true"] input[type="range"]').first();
  await setRangeValue(sizeRange, Math.log(40) / Math.log(2000)); // the size slider is log-scaled, 1 to 2000 px
  assert.match(await sizeRange.getAttribute('aria-valuetext'), /^40\D*$/, 'brush size set');
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  // Control: velocity off, fast and slow strokes come out alike
  await stroke(page, 150, 250, 950, false);
  await stroke(page, 260, 250, 950, true);
  const offSlow = await thickness(page, 150, 400, 800);
  const offFast = await thickness(page, 260, 400, 800);
  assert.ok(offSlow >= 12 && offFast >= 12, `control strokes painted at size 40 (${offSlow}, ${offFast})`);
  // Turn on size ← speed in Brush Details and keep a full-speed value
  await page.locator('button[title="Brush Details"]').first().click();
  const sizeVelocity = page.getByTestId('dyn-size-velocity');
  await sizeVelocity.scrollIntoViewIfNeeded();
  await sizeVelocity.click();
  const section = page.getByTestId('brush-velocity-section');
  await section.waitFor({ state: 'visible' });
  await setRangeValue(section.locator('input[type="range"]').first(), 1.5);
  const ui = await section.evaluate((el) => ({ text: el.textContent, value: el.querySelector('input[type="range"]').value }));
  assert.equal(Number(ui.value), 1.5, 'full speed kept');
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await section.screenshot({ path: path.join(SHOTS, 'r2-velocity-section.png') }); }
  await page.keyboard.press('Escape');
  await waitForModalsClosed(page);
  await stroke(page, 420, 250, 950, false);
  await stroke(page, 560, 250, 950, true);
  const onSlow = await thickness(page, 420, 400, 800);
  const onFast = await thickness(page, 560, 400, 800);
  assert.ok(Math.abs(offFast - offSlow) <= Math.max(2, offSlow * 0.2), `with velocity off speed changes little (${offSlow} vs ${offFast})`);
  assert.ok(onFast >= 8 && onFast > onSlow * 1.3 + 3, `with size ← speed a fast stroke is clearly thicker (${onSlow} → ${onFast})`);
  passed('B2 brush velocity UI: size ← speed + full speed 1.5 in Brush Details; fast strokes thicken only while it is on', { off: [offSlow, offFast], on: [onSlow, onFast] });
}

async function verifyTimeLapse(page) {
  await page.waitForTimeout(1200); // let the strokes reach the server's operation log
  await page.getByTestId('navbar-file-menu').click();
  await page.getByRole('menuitem', { name: 'Time-Lapse' }).click();
  await page.getByTestId('timelapse-finish').waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByTestId('timelapse-end-hold').selectOption('1.5');
  await page.getByTestId('timelapse-target').selectOption('15');
  await page.getByTestId('timelapse-crop').selectOption('1:1');
  await page.getByTestId('timelapse-watermark').fill('@smoke');
  const exportBtn = page.getByRole('button', { name: 'Export Replay Video' });
  await poll(() => exportBtn.isEnabled(), Boolean, 'replay operations loaded', 30_000);
  const started = Date.now();
  await exportBtn.click();
  const link = page.locator('a[download^="atelier_timelapse_"]');
  await link.waitFor({ state: 'visible', timeout: 90_000 });
  const elapsed = (Date.now() - started) / 1000;
  const video = await page.evaluate(async () => {
    const a = document.querySelector('a[download^="atelier_timelapse_"]');
    const blob = await (await fetch(a.href)).blob();
    const v = document.createElement('video');
    v.muted = true;
    v.src = a.href;
    await new Promise((resolve, reject) => { v.onloadedmetadata = resolve; v.onerror = () => reject(new Error('video decode failed')); });
    if (!Number.isFinite(v.duration)) {
      v.currentTime = 1e6;
      await new Promise((resolve) => { v.ondurationchange = resolve; setTimeout(resolve, 3000); });
    }
    const duration = v.duration;
    const grab = async (t) => {
      v.currentTime = t;
      await new Promise((resolve) => { v.onseeked = resolve; setTimeout(resolve, 3000); });
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0);
      return { c, ctx };
    };
    const last = await grab(Math.max(0, duration - 0.3));
    // Signature in the bottom-right corner: text pixels differ from the paper around them
    const w = v.videoWidth, h = v.videoHeight;
    const corner = last.ctx.getImageData(Math.round(w * 0.6), Math.round(h * 0.88), Math.round(w * 0.38), Math.round(h * 0.1)).data;
    let off = 0;
    for (let i = 0; i < corner.length; i += 4) if (Math.min(corner[i], corner[i + 1], corner[i + 2]) < 225) off++;
    const mid = await grab(duration * 0.5);
    const frame = last.c.toDataURL('image/png');
    return { type: blob.type, bytes: blob.size, w, h, duration, cornerInk: off, name: a.download, frame, midOk: Boolean(mid) };
  });
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'r2-timelapse-last-frame.png'), Buffer.from(video.frame.split(',')[1], 'base64'));
  delete video.frame;
  assert.ok(video.bytes > 10_000, `video has content (${video.bytes} bytes)`);
  assert.equal(video.w, video.h, `1:1 crop (${video.w}×${video.h})`);
  assert.ok(video.duration >= 15 && video.duration <= 19, `about 15 s + 1.5 s end hold (${video.duration.toFixed(2)} s)`);
  assert.ok(video.cornerInk > 30, `signature drawn in the corner (${video.cornerInk} px)`);
  passed('E1 online time-lapse: recorded with 1:1 crop, signature, 15 s target and 1.5 s end hold', { ...video, duration: Number(video.duration.toFixed(2)), wallClockSec: Number(elapsed.toFixed(1)) });
  await page.keyboard.press('Escape');
}

async function main() {
  const tempDir = path.resolve(os.tmpdir());
  const prefix = 'atelier-r2-online-';
  const tempRoot = fs.mkdtempSync(path.join(tempDir, prefix));
  const apps = [];
  let server;
  let launched;
  let ignoredBlocked = 0;
  try {
    const dataDir = fs.mkdtempSync(path.join(tempRoot, 'server-data-'));
    server = await startTempServer(dataDir);
    const url = server.url;
    const auth = await postJson(url, '/api/auth/register', { username: 'r2_artist', password: 'Password123!', displayName: 'R2 Artist' });
    const { canvas } = await postJson(url, '/api/canvases', { title: 'R2 Online', width: W, height: H }, auth.token);
    launched = await launchIsolated(tempRoot, apps, 'artist');
    const { page } = launched;
    await withinCheckTime(page.evaluate(({ url, token, user, id }) => {
      localStorage.setItem('atelier_language', 'en-US');
      localStorage.setItem('atelier_server_url', url);
      localStorage.setItem('atelier_gateway_resolved', 'true');
      localStorage.setItem('atelier_gateway_skip_on_launch', 'true');
      localStorage.setItem('atelier_active_canvas_id', id);
      localStorage.setItem('atelier_token:' + url, token);
      localStorage.setItem('atelier_token', token);
      localStorage.setItem('atelier_user', JSON.stringify(user));
    }, { url, ...auth, id: canvas.id }), 'Setting isolated online credentials');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForCanvas(page, W, H);
    await page.locator('[role="listbox"] [data-layer-id]').first().waitFor({ state: 'visible', timeout: 20_000 });
    passed('online room joined on the temporary server', { server: url.replace(/:\d+$/, ':<port>') });
    await verifyBrushVelocity(page);
    await verifyTimeLapse(page);
    expectNoPageErrors(launched, 'artist');
    // Only as many ERR_BLOCKED_BY_CLIENT lines as there were deliberately blocked port-3000 requests are expected.
    let reserved = launched.blockedReserved.length;
    const unexpected = launched.consoleErrors.filter((t) => !(t.includes('ERR_BLOCKED_BY_CLIENT') && reserved-- > 0));
    assert.deepEqual(unexpected, [], 'console errors');
    ignoredBlocked = launched.blockedReserved.length;
  } catch (error) {
    console.error('[R2 online diagnostics]', { passed: results, consoleErrors: launched?.consoleErrors, pageErrors: launched?.pageErrors, dialogs: launched?.dialogs });
    throw error;
  } finally {
    try {
      await closeApps(apps);
    } finally {
      try {
        await stopOwnedProcess(server?.proc);
      } finally {
        const cleanupPath = path.resolve(tempRoot);
        assert.ok(path.dirname(cleanupPath) === tempDir && path.basename(cleanupPath).startsWith(prefix), 'Unsafe smoke test cleanup path');
        fs.rmSync(cleanupPath, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
  console.log(`R2 ONLINE SMOKE PASSED: ${results.length} checks, 0 unexpected console errors (${ignoredBlocked} deliberately blocked port-3000 request(s)), 0 page errors`);
}

main().catch((error) => {
  console.error('R2 ONLINE SMOKE FAILED: ' + String(error.message || error).split(/\r?\n/).filter(Boolean).slice(0, 8).join(' | '));
  process.exit(1);
});
