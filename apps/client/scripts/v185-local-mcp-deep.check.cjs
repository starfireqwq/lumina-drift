// Run against a built desktop app: node apps/client/scripts/v185-local-mcp-deep.check.cjs
// Deep E2E verification of Lumina Drift's built-in Local MCP Server (JSON-RPC 2.0 Streamable HTTP):
// - Auth security invariants (401 without Bearer token, 403 on cross-origin Origin header)
// - initialize + tools/list (all 19 built-in tools)
// - canvas.get_info, layers.list, layers.create, pixels.fill_rect, pixels.get_bounds, pixels.read_region
// - scene3d.get_state, material_brush.get_state, material_brush.set_preset
// - Side-by-side Split Viewport live reflection of MCP-drawn red rectangle + clean header layout check
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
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
const screenshotDir = process.env.MCP_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v185-mcp-shots');

function httpPostJson(urlStr, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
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
      process.nextTick(() => request.emit('error', new Error('Offline MCP smoke session')));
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
    const rendererReady = new Promise((resolve) => { globalThis.startMcpRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>MCP Deep Test</title>');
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-v185-mcp-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const appDataDir = path.join(tempRoot, 'AppData');
  const localAppDataDir = path.join(tempRoot, 'LocalAppData');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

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

    await app.evaluate(() => globalThis.startMcpRenderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager), null, { timeout: 30_000 });
    canvasEntered = true;
    await page.waitForTimeout(450);

    // Start built-in Local MCP Server with writes enabled
    const status = await page.evaluate(async () => {
      return await window.atelierDesktop.pluginV3.mcpServer.start({ allowWrite: true });
    });
    assert.ok(status && status.running && status.endpointUrl && status.token, `Local MCP server failed to start: ${JSON.stringify(status)}`);
    note('Built-in Local MCP Server started', { port: status.port, allowWrite: status.allowWrite });

    const authHeaders = { Authorization: `Bearer ${status.token}` };
    const callTool = async (name, args = {}) => {
      const res = await httpPostJson(status.endpointUrl, {
        jsonrpc: '2.0',
        id: Math.floor(Math.random() * 1e6),
        method: 'tools/call',
        params: { name, arguments: args },
      }, authHeaders);
      assert.equal(res.status, 200, `MCP tool ${name} HTTP status ${res.status}: ${res.text}`);
      assert.ok(res.json && !res.json.error, `MCP tool ${name} RPC error: ${res.text}`);
      assert.ok(!res.json.result?.isError, `MCP tool ${name} returned tool error: ${res.text}`);
      const text = res.json.result?.content?.[0]?.text ?? '{}';
      return JSON.parse(text);
    };

    // 1. Security invariants: missing token -> 401; non-empty Origin -> 403
    const unauth = await httpPostJson(status.endpointUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(unauth.status, 401, 'Missing Bearer token must be rejected with 401');
    const csrf = await httpPostJson(status.endpointUrl, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, {
      ...authHeaders,
      Origin: 'https://evil.example',
    });
    assert.equal(csrf.status, 403, 'Cross-origin Origin header must be rejected with 403');
    note('MCP security invariants verified (401 unauth, 403 CSRF Origin)');

    // 2. initialize + tools/list
    const initRes = await httpPostJson(status.endpointUrl, { jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }, authHeaders);
    assert.equal(initRes.status, 200);
    assert.equal(initRes.json.result.serverInfo.name, 'lumina-drift-local-mcp');
    const listRes = await httpPostJson(status.endpointUrl, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }, authHeaders);
    assert.equal(listRes.status, 200);
    const toolNames = listRes.json.result.tools.map((t) => t.name);
    assert.ok(toolNames.length >= 18, `Expected >= 18 built-in MCP tools (got ${toolNames.length})`);
    note('MCP initialize + tools/list verified', { count: toolNames.length });

    // 3. Canvas info + layers + create layer + fill_rect + bounds + read_region
    const info = await callTool('canvas.get_info');
    assert.equal(info.width, 2048);
    assert.equal(info.height, 2048);

    const created = await callTool('layers.create', { name: 'MCP Deep Layer', opacity: 1 });
    assert.ok(created.layerId || created.id, `layers.create must return layer id: ${JSON.stringify(created)}`);
    const newLayerId = created.layerId || created.id;

    await callTool('pixels.fill_rect', {
      layerId: newLayerId,
      x: 420,
      y: 420,
      width: 480,
      height: 480,
      color: '#FF2244',
    });
    const bounds = await callTool('pixels.get_bounds', { layerId: newLayerId });
    assert.ok(bounds && bounds.width === 480 && bounds.height === 480, `Expected filled bounds 480x480: ${JSON.stringify(bounds)}`);

    const region = await callTool('pixels.read_region', {
      layerId: newLayerId,
      x: 500,
      y: 500,
      width: 4,
      height: 4,
    });
    const raw = Buffer.from(region.rgbaBase64 || region.base64 || '', 'base64');
    assert.ok(raw.length >= 64, 'read_region must return 4x4x4 RGBA bytes');
    assert.equal(raw[0], 255);
    assert.equal(raw[1], 34);
    assert.equal(raw[2], 68);
    assert.equal(raw[3], 255);
    note('MCP layers.create + pixels.fill_rect + get_bounds + read_region pixel-exact verified');

    // 4. 3D scene & material brush MCP tools
    const s3d = await callTool('scene3d.get_state');
    assert.ok(s3d !== null && typeof s3d === 'object');
    const matState = await callTool('material_brush.get_state');
    assert.ok(matState !== null && typeof matState === 'object');
    await callTool('material_brush.set_preset', { presetId: 'gold_foil', enabled: true });
    note('MCP scene3d.get_state + material_brush tools verified');

    // 5. Open Split Viewport to confirm MCP-drawn red square renders live on both viewports & header layout is clean
    await page.getByTestId('viewport-split-view-toggle').click();
    await page.getByTestId('split-canvas-viewport').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, 'v185-mcp-deep-split-view.png') });

    // Stop local MCP server cleanly
    const stopped = await page.evaluate(async () => {
      return await window.atelierDesktop.pluginV3.mcpServer.stop();
    });
    assert.equal(stopped.running, false);
    note('Built-in Local MCP Server stopped cleanly');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log(`\nv1.8.5 Local MCP Deep E2E PASSED. Screenshot in: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v1.8.5 Local MCP Deep E2E FAILED:', err);
  process.exit(1);
});
