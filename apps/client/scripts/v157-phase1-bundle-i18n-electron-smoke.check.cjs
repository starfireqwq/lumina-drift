// Run against a built desktop app: node apps/client/scripts/v157-phase1-bundle-i18n-electron-smoke.check.cjs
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
  fs.writeFileSync(launcher, `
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
    globalThis.loadedSmokeAssets = [];
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        try {
          const parsed = new URL(details.url);
          if (parsed.protocol === 'file:' && parsed.pathname.endsWith('.js')) {
            const parts = parsed.pathname.split('/');
            const fileName = parts[parts.length - 1];
            if (fileName) globalThis.loadedSmokeAssets.push(fileName);
          }
          callback({ cancel: parsed.port === '3000' });
        } catch {
          callback({ cancel: false });
        }
      });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startPhase1SmokeRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>v1.5.7 Phase 1 Bundle & i18n Smoke</title>');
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

async function loadedAssetNames(electronApp) {
  return electronApp.evaluate(() => [...(globalThis.loadedSmokeAssets || [])]);
}

async function main() {
  for (const file of [electronExe, mainJs, rendererHtml]) {
    assert.ok(fs.existsSync(file), `Missing smoke test build output: ${file}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v157-phase1-smoke-'));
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

    await electronApp.evaluate(() => globalThis.startPhase1SmokeRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).waitFor({ timeout: 20_000 });

    // 1. Verify initial gateway screen only loaded 1 locale chunk (en-US) and skipped heavy lazy bundles
    const gatewayAssets = await loadedAssetNames(electronApp);
    const hasEn = gatewayAssets.some((n) => /^en-US-.*\.js$/.test(n));
    const hasTw = gatewayAssets.some((n) => /^zh-TW-.*\.js$/.test(n));
    const hasCn = gatewayAssets.some((n) => /^zh-CN-.*\.js$/.test(n));
    const hasJa = gatewayAssets.some((n) => /^ja-JP-.*\.js$/.test(n));
    assert.equal(hasEn, true, `Expected en-US locale chunk on startup, got: ${gatewayAssets.join(', ')}`);
    assert.equal(hasTw || hasCn || hasJa, false, `Unexpected non-active locale chunk loaded at startup: ${gatewayAssets.join(', ')}`);
    assert.equal(gatewayAssets.some((n) => /^vendor-pixi-.*\.js$/.test(n)), false, 'vendor-pixi should not load before entering workspace');
    assert.equal(gatewayAssets.some((n) => /^vendor-export-.*\.js$/.test(n)), false, 'vendor-export should not load on startup');
    assert.equal(gatewayAssets.some((n) => /^runPlugin-.*\.js$/.test(n)), false, 'runPlugin (QuickJS) should not load on startup');
    console.log('✓ Startup gateway loaded only active locale chunk (en-US) and skipped vendor-pixi / vendor-export / runPlugin');

    // 2. Enter offline canvas workspace and verify runPlugin is still deferred
    await page.getByRole('button', { name: /Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: 'Custom Size', exact: true }).click();
    await page.getByRole('spinbutton', { name: /^Width/ }).fill('1024');
    await page.getByRole('spinbutton', { name: /^Height/ }).fill('1024');
    await page.getByRole('button', { name: 'Start Solo Drawing', exact: true }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.app?.canvas?.isConnected));

    const workspaceAssets = await loadedAssetNames(electronApp);
    assert.equal(workspaceAssets.some((n) => /^vendor-pixi-.*\.js$/.test(n)), true, 'vendor-pixi should load once workspace opens');
    assert.equal(workspaceAssets.some((n) => /^runPlugin-.*\.js$/.test(n)), false, 'runPlugin (QuickJS) must stay deferred until a plugin runs');
    assert.equal(workspaceAssets.some((n) => /^zh-TW-|^zh-CN-|^ja-JP-/.test(n)), false, 'Other locales must remain unloaded before switching');
    console.log('✓ Workspace loaded Pixi on demand while keeping runPlugin and other 3 locales deferred');

    // 3. Open Preferences and switch across all 4 locales live without white screen or errors
    await page.getByRole('button', { name: 'Preferences', exact: true }).click();
    await page.getByText('Interface Language', { exact: true }).waitFor({ timeout: 10_000 });

    // Switch to zh-TW
    await page.getByRole('button', { name: /繁體中文 \(Traditional Chinese\)/ }).click();
    await page.getByText('介面語系 (Interface Language)', { exact: true }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: '重設為預設版面', exact: true }).waitFor({ timeout: 10_000 });

    // Switch to zh-CN
    await page.getByRole('button', { name: /简体中文 \(Simplified Chinese\)/ }).click();
    await page.getByText('界面语言 (Interface Language)', { exact: true }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: '重置为默认布局', exact: true }).waitFor({ timeout: 10_000 });

    // Switch to ja-JP
    await page.getByRole('button', { name: /日本語 \(Japanese\)/ }).click();
    await page.getByText('表示言語 (Interface Language)', { exact: true }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'デフォルト配置に戻す', exact: true }).waitFor({ timeout: 10_000 });

    // Switch back to en-US (must hit memory cache and not refetch en-US chunk)
    await page.getByRole('button', { name: /English \(US\)/ }).click();
    await page.getByText('Interface Language', { exact: true }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Reset to Default Layout', exact: true }).waitFor({ timeout: 10_000 });

    const finalAssets = await loadedAssetNames(electronApp);
    assert.equal(finalAssets.filter((n) => /^en-US-.*\.js$/.test(n)).length, 1, 'en-US chunk must be loaded once and cached');
    assert.equal(finalAssets.filter((n) => /^zh-TW-.*\.js$/.test(n)).length, 1, 'zh-TW chunk must be loaded once on demand');
    assert.equal(finalAssets.filter((n) => /^zh-CN-.*\.js$/.test(n)).length, 1, 'zh-CN chunk must be loaded once on demand');
    assert.equal(finalAssets.filter((n) => /^ja-JP-.*\.js$/.test(n)).length, 1, 'ja-JP chunk must be loaded once on demand');
    assert.equal(finalAssets.some((n) => /^runPlugin-.*\.js$/.test(n)), false, 'runPlugin must still be unloaded');
    console.log('✓ Live switching across all 4 locales (en-US -> zh-TW -> zh-CN -> ja-JP -> en-US cached) succeeded with zero white screen');

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('\n')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('\n')}`);
    console.log('--- v1.5.7 Phase 1 Bundle & Locale Code-Splitting Electron Smoke PASSED (0 console errors / 0 page errors) ---');
  } finally {
    if (electronApp) await closeElectron(electronApp, page);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
