// Run against a built desktop app:
//   node apps/client/scripts/v16-phase6-multiplayer-acceptance-electron-smoke.check.cjs
//
// v1.6.0 Phase 6.2 Multi-Account Electron Acceptance:
//   1. Default welcome room tab can be closed by non-owner and stays closed after reload (六月の雪狐 fix)
//   2. Multiplayer import of .lumina, .psd, and .kra: live visibility in teammate's tab bar,
//      matching group/layer names/opacity/pixels, and zero transient join into other rooms
//   3. Public / Private switching (invite <-> password <-> whitelist) on an imported canvas via RoomAccessModal UI
//   4. Creator ownership vs room admin vs server admin override (UI + REST + live room list sync)
//
// Strictly isolated: own APPDATA / LOCALAPPDATA / --user-data-dir per Electron instance, PORT=0 server,
// Port 3000 blocked.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const zlib = require('node:zlib');

const clientRoot = path.resolve(__dirname, '..');
const serverRoot = path.resolve(__dirname, '../../server');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.join(serverRoot, 'package.json'));
const { _electron: electron } = requireServer('playwright-core');
const JSZip = requireClient('jszip');
const agPsd = requireClient('ag-psd');
const electronExe = requireClient('electron');
const mainJs = path.join(clientRoot, 'dist-electron/main.js');
const rendererHtml = path.join(clientRoot, 'dist/index.html');
const bundledServerJs = path.join(clientRoot, 'resources/server/dist/server.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimal PNG encoder (solid RGBA rectangle inside width x height)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeSolidRectPng(w, h, rect, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (w * 4 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < w; x++) {
      if (x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) {
        const p = rowOff + 1 + x * 4;
        raw[p] = rgba[0];
        raw[p + 1] = rgba[1];
        raw[p + 2] = rgba[2];
        raw[p + 3] = rgba[3];
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function makeFixtures(dir) {
  // 1. .lumina fixture (256x256, group "LuminaGroup" + child "LuminaPaint" opacity 0.65, red rect at 40..120)
  const luminaZip = new JSZip();
  const luminaPng = makeSolidRectPng(256, 256, { x: 40, y: 40, w: 80, h: 80 }, [220, 40, 40, 255]);
  const luminaMeta = {
    schemaVersion: 1,
    appVersion: '1.5.5',
    format: 'lumina-drift-project',
    pixelEncoding: 'png',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    canvas: { id: 'src-lumina', title: 'Imported Lumina Room', width: 256, height: 256, bgColor: '#FFFFFF', dpi: 300 },
    layerCount: 2,
    checksum: '',
  };
  const luminaLayers = [
    {
      id: 'l_grp',
      canvasId: 'src-lumina',
      ownerId: 'u',
      name: 'LuminaGroup',
      layerType: 'group',
      blendMode: 'normal',
      opacity: 1,
      isVisible: true,
      isLocked: false,
      alphaLocked: false,
      clipToBelow: false,
      parentId: null,
      sortOrder: 0,
      aclMode: 'shared_all',
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'l_paint',
      canvasId: 'src-lumina',
      ownerId: 'u',
      name: 'LuminaPaint',
      layerType: 'raster',
      blendMode: 'normal',
      opacity: 0.65,
      isVisible: true,
      isLocked: false,
      alphaLocked: false,
      clipToBelow: false,
      parentId: 'l_grp',
      sortOrder: 1,
      aclMode: 'shared_all',
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  luminaZip.file('mimetype', 'application/x-lumina-drift-project');
  luminaZip.file('project.json', JSON.stringify(luminaMeta));
  luminaZip.file('layers/hierarchy.json', JSON.stringify(luminaLayers));
  luminaZip.file('layers/layer_l_paint.png', luminaPng);
  luminaZip.file('preview.png', luminaPng);
  const luminaPath = path.join(dir, 'Imported Lumina Room.lumina');
  fs.writeFileSync(luminaPath, await luminaZip.generateAsync({ type: 'nodebuffer' }));

  // 2. .psd fixture (256x256, group "PsdGroup" + child "PsdPaint" opacity 0.7, green rect at 40..120)
  const psdData = new Uint8ClampedArray(80 * 80 * 4);
  for (let i = 0; i < psdData.length; i += 4) {
    psdData[i] = 30;
    psdData[i + 1] = 200;
    psdData[i + 2] = 70;
    psdData[i + 3] = 255;
  }
  const psdBuf = agPsd.writePsdBuffer({
    width: 256,
    height: 256,
    children: [
      {
        name: 'PsdGroup',
        opened: true,
        opacity: 1,
        children: [
          {
            name: 'PsdPaint',
            left: 40,
            top: 40,
            right: 120,
            bottom: 120,
            opacity: 0.7,
            imageData: { width: 80, height: 80, data: psdData },
          },
        ],
      },
    ],
  });
  const psdPath = path.join(dir, 'Imported PSD Room.psd');
  fs.writeFileSync(psdPath, Buffer.from(psdBuf));

  // 3. .kra fixture (128x128, group "KraGroup" + child "KraPaint" opacity 153/255 = 0.60, blue tile at 0..64)
  const kraZip = new JSZip();
  kraZip.file('mimetype', 'application/x-krita');
  const maindoc = `<?xml version="1.0" encoding="UTF-8"?>
<DOC xmlns="http://www.calligra.org/DTD/krita" syntaxVersion="2">
  <IMAGE name="Imported KRA Room" width="128" height="128" x-res="300" y-res="300" colorspacename="RGBA" mime="application/x-kra">
    <layers>
      <layer name="KraGroup" nodetype="grouplayer" opacity="255" visible="1" locked="0" compositeop="normal" filename="layer0">
        <layers>
          <layer name="KraPaint" nodetype="paintlayer" opacity="153" visible="1" locked="0" compositeop="normal" colorspacename="RGBA" filename="layer1" x="0" y="0" />
        </layers>
      </layer>
    </layers>
  </IMAGE>
</DOC>`;
  kraZip.file('maindoc.xml', maindoc);
  // Krita v2 uncompressed tile stream (64x64 RGBA8 stored as interleaved BGRA when flag=0)
  const tilePixels = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    tilePixels[i * 4] = 235; // B
    tilePixels[i * 4 + 1] = 90; // G
    tilePixels[i * 4 + 2] = 40; // R
    tilePixels[i * 4 + 3] = 255; // A
  }
  const tileBody = Buffer.concat([Buffer.from([0]), tilePixels]); // 0 = uncompressed
  const tileStream = Buffer.concat([
    Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE 4\nDATA 1\n0,0,LZF,${tileBody.length}\n`, 'ascii'),
    tileBody,
  ]);
  kraZip.file('Imported KRA Room/layers/layer1', tileStream);
  const kraPreview = makeSolidRectPng(128, 128, { x: 0, y: 0, w: 64, h: 64 }, [40, 90, 235, 255]);
  kraZip.file('mergedimage.png', kraPreview);
  kraZip.file('preview.png', kraPreview);
  const kraPath = path.join(dir, 'Imported KRA Room.kra');
  fs.writeFileSync(kraPath, await kraZip.generateAsync({ type: 'nodebuffer' }));

  return { luminaPath, psdPath, kraPath };
}

const net = require('node:net');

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

async function startIsolatedServer(dataDir) {
  assert.ok(fs.existsSync(bundledServerJs), `Bundled server missing: ${bundledServerJs}`);
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [bundledServerJs], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      DATABASE_PATH: path.join(dataDir, 'test.db'),
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'admin123',
      CORS_ORIGIN: '*',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString(); });
  child.stderr.on('data', (c) => { logs += c.toString(); });
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}). Logs:\n${logs}`);
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return { child, url };
    } catch { /* waiting */ }
    await sleep(250);
  }
  child.kill();
  throw new Error(`Server start timeout. Logs:\n${logs}`);
}

async function apiReq(baseUrl, reqPath, { method = 'GET', token, body } = {}) {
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
    const { app, BrowserWindow, session } = require('electron');
    const { EventEmitter } = require('node:events');
    const http = require('node:http');
    app.setPath('userData', ${JSON.stringify(userDataDir)});
    app.setPath('sessionData', ${JSON.stringify(userDataDir)});
    app.setPath('documents', ${JSON.stringify(userDataDir)});

    // Never touch the host Port 3000 server
    const get = http.get;
    http.get = function (url, ...args) {
      if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => {};
      setImmediate(() => request.emit('error', new Error('isolated-test-blocked-port-3000')));
      return request;
    };

    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://127.0.0.1:3000/*', 'http://localhost:3000/*', 'ws://127.0.0.1:3000/*', 'ws://localhost:3000/*'] },
        (_details, cb) => cb({ cancel: true }),
      );
    });

    process.env.VITE_DEV_SERVER_URL = ${JSON.stringify(pathToFileURL(rendererHtml).href)};
    require(${JSON.stringify(mainJs)});
  `);
  return launcher;
}

async function launchIsolatedElectron(rootDir, label, serverUrl, auth) {
  const userDataDir = path.join(rootDir, `profile-${label}`);
  const appDataDir = path.join(userDataDir, 'appdata');
  const localAppDataDir = path.join(userDataDir, 'localappdata');
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });
  const launcher = writeLauncher(userDataDir);

  const electronApp = await electron.launch({
    executablePath: electronExe,
    args: [`--user-data-dir=${userDataDir}`, launcher],
    env: {
      ...process.env,
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      PORT: '0',
    },
  });
  const page = await electronApp.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('dialog', async (d) => {
    console.error(`[${label} dialog]`, d.message());
    await d.accept().catch(() => {});
  });

  // Configure this isolated profile to point directly to our isolated PORT=0 server & signed-in account
  await page.evaluate(({ url, token, user }) => {
    localStorage.setItem('atelier_language', 'zh-TW');
    localStorage.setItem('atelier_session_mode', 'online');
    localStorage.setItem('atelier_server_url', url);
    localStorage.setItem('atelier_gateway_resolved', '1');
    localStorage.setItem('atelier_gateway_skip_on_launch', '1');
    localStorage.setItem('atelier_token', token);
    localStorage.setItem('atelier_user', JSON.stringify(user));
  }, { url: serverUrl, token: auth.token, user: auth.user });

  await page.reload();
  await page.waitForSelector('[data-canvas-workspace]', { timeout: 20000 });
  return { electronApp, page, consoleErrors, pageErrors };
}

async function sampleLayerNonZeroPixel(page, layerId, w, h) {
  return page.evaluate(async ({ id, width, height }) => {
    const lm = window.__debugPixi?.layerManager;
    if (!lm || !lm.getLayerItem(id)) return null;
    const rw = Math.min(width, 128);
    const rh = Math.min(height, 128);
    const [buf] = await lm.readAsync(id, [{ x: 0, y: 0, w: rw, h: rh }]);
    if (!buf) return null;
    for (let y = 10; y < rh; y += 6) {
      for (let x = 10; x < rw; x += 6) {
        const off = (y * rw + x) * 4;
        if (buf[off + 3] > 200) {
          return [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
        }
      }
    }
    return null;
  }, { id: layerId, width: w, height: h });
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-phase6-mp-'));
  const serverDataDir = path.join(workDir, 'server-data');
  fs.mkdirSync(serverDataDir, { recursive: true });
  const fixtures = await makeFixtures(workDir);
  const server = await startIsolatedServer(serverDataDir);
  const apps = [];

  try {
    // Prepare accounts on isolated PORT=0 server
    const adminAuth = (await apiReq(server.url, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' },
    })).data;
    const reg = async (username, displayName) => {
      const r = await apiReq(server.url, '/api/auth/register', {
        method: 'POST',
        body: { username, password: 'Password123!', displayName },
      });
      assert.equal(r.status, 201, `register ${username}`);
      return r.data;
    };
    const alice = await reg('alice_owner', 'Alice Owner');
    const bob = await reg('bob_teammate', 'Bob Teammate');
    const charlie = await reg('charlie_wl', 'Charlie Whitelist');

    // Get seeded default welcome canvas ID
    const initialList = (await apiReq(server.url, '/api/canvases')).data.canvases;
    const welcomeCanvas = initialList.find((c) => c.inviteCode === 'ATELIER-WELCOME');
    assert.ok(welcomeCanvas, 'Expected seeded welcome canvas');

    // Create one baseline room for Alice so closing the welcome room leaves Alice in her own room
    const aliceBaseRoom = (await apiReq(server.url, '/api/canvases', {
      method: 'POST',
      token: alice.token,
      body: { title: 'Alice Base Room', width: 512, height: 512 },
    })).data.canvas;

    // Launch two isolated Electron instances: Alice and Bob
    const aliceWin = await launchIsolatedElectron(workDir, 'alice', server.url, alice);
    apps.push(aliceWin.electronApp);
    const bobWin = await launchIsolatedElectron(workDir, 'bob', server.url, bob);
    apps.push(bobWin.electronApp);

    // ------------------------------------------------------------------------
    // CHECK 1: 六月の雪狐 fix — non-owner Alice closes default welcome room tab & it stays closed after reload
    // ------------------------------------------------------------------------
    await aliceWin.page.waitForSelector(`[data-close-online-canvas="${welcomeCanvas.id}"]`, { timeout: 15000 });
    // Non-owner Alice must NOT have delete/room-access buttons on admin's welcome canvas
    assert.equal(await aliceWin.page.locator(`[data-delete-canvas="${welcomeCanvas.id}"]`).count(), 0);
    assert.equal(await aliceWin.page.locator(`[data-room-access-canvas="${welcomeCanvas.id}"]`).count(), 0);
    // Close the welcome room tab
    await aliceWin.page.locator(`[data-close-online-canvas="${welcomeCanvas.id}"]`).click();
    await aliceWin.page.waitForFunction(
      (id) => !document.querySelector(`[data-close-online-canvas="${id}"]`),
      welcomeCanvas.id,
      { timeout: 10000 }
    );
    // Reload Electron to simulate closing and restarting the app
    await aliceWin.page.reload();
    await aliceWin.page.waitForSelector(`[data-close-online-canvas="${aliceBaseRoom.id}"]`, { timeout: 15000 });
    await sleep(600);
    assert.equal(
      await aliceWin.page.locator(`[data-close-online-canvas="${welcomeCanvas.id}"]`).count(),
      0,
      'Welcome room tab must stay closed after restart'
    );
    console.log('  ✓ 1. Default welcome room tab closed by non-owner and stayed closed after restart (六月の雪狐 fix)');

    // ------------------------------------------------------------------------
    // CHECK 2: Multiplayer import (.lumina, .psd, .kra) -> live visibility, structure/opacity/pixel parity, zero transient join
    // ------------------------------------------------------------------------
    const importSpecs = [
      {
        label: '.lumina',
        filePath: fixtures.luminaPath,
        title: 'Imported Lumina Room',
        groupName: 'LuminaGroup',
        paintName: 'LuminaPaint',
        expectedOpacity: 0.65,
        expectedRgb: [220, 40, 40],
        w: 256,
        h: 256,
      },
      {
        label: '.psd',
        filePath: fixtures.psdPath,
        title: 'Imported PSD Room',
        groupName: 'PsdGroup',
        paintName: 'PsdPaint',
        expectedOpacity: 0.7,
        expectedRgb: [30, 200, 70],
        w: 256,
        h: 256,
      },
      {
        label: '.kra',
        filePath: fixtures.kraPath,
        title: 'Imported KRA Room',
        groupName: 'KraGroup',
        paintName: 'KraPaint',
        expectedOpacity: 0.6,
        expectedRgb: [40, 90, 235],
        w: 128,
        h: 128,
      },
    ];

    const importedByLabel = {};
    for (const spec of importSpecs) {
      // Track active canvas changes in Alice's window via localStorage observer during import
      const beforeActive = await aliceWin.page.evaluate(() => localStorage.getItem('atelier_active_canvas_id'));
      await aliceWin.page.evaluate(() => {
        window.__activeTransitions = [];
        const origSet = Storage.prototype.setItem;
        window.__restoreSetItem = () => { Storage.prototype.setItem = origSet; };
        Storage.prototype.setItem = function (k, v) {
          if (k === 'atelier_active_canvas_id') window.__activeTransitions.push(v);
          return origSet.call(this, k, v);
        };
      });

      const fileInput = aliceWin.page.locator('input[type="file"][accept=".lumina,.psd,.kra"]');
      await fileInput.setInputFiles(spec.filePath);

      // Wait for Alice to finish importing and switch into the new canvas
      await aliceWin.page.waitForFunction(
        (title) => Array.from(document.querySelectorAll('[role="tab"]')).some((el) => el.textContent?.includes(title)),
        spec.title,
        { timeout: 25000 }
      );
      await sleep(800);

      const transitions = await aliceWin.page.evaluate(() => {
        window.__restoreSetItem?.();
        return window.__activeTransitions || [];
      });

      const allCanvases = (await apiReq(server.url, '/api/canvases')).data.canvases;
      const imported = allCanvases.find((c) => c.title === spec.title);
      assert.ok(imported, `Expected imported ${spec.label} canvas '${spec.title}' on server`);
      assert.equal(imported.ownerId, alice.user.id, `Creator Alice must own imported ${spec.label} canvas`);
      importedByLabel[spec.label] = imported;

      // Verify zero transient join into any unrelated room during import
      const unexpectedTransitions = transitions.filter((id) => id !== beforeActive && id !== imported.id);
      assert.deepEqual(unexpectedTransitions, [], `${spec.label} import transiently joined unrelated room(s)`);

      // Verify Bob automatically sees the imported room tab in real time (no refresh!)
      await bobWin.page.waitForSelector(`[data-close-online-canvas="${imported.id}"]`, { timeout: 15000 });

      // Bob switches into the imported room tab and verifies layers, group hierarchy, opacity & rendered pixels
      await bobWin.page.locator('[role="tab"]', { hasText: spec.title }).first().click();

      const serverLayers = (await apiReq(server.url, `/api/canvases/${imported.id}/layers`, { token: bob.token })).data.layers;
      const grp = serverLayers.find((l) => l.name === spec.groupName && l.layerType === 'group');
      const paint = serverLayers.find((l) => l.name === spec.paintName && l.layerType === 'raster');
      assert.ok(grp, `${spec.label}: Bob must see group '${spec.groupName}'`);
      assert.ok(paint, `${spec.label}: Bob must see paint layer '${spec.paintName}'`);
      assert.equal(paint.parentId, grp.id, `${spec.label}: paint layer must stay inside group`);
      assert.ok(Math.abs(paint.opacity - spec.expectedOpacity) < 0.03, `${spec.label}: opacity ${paint.opacity} ~= ${spec.expectedOpacity}`);

      await bobWin.page.waitForFunction(
        (layerId) => Boolean(window.__debugPixi?.layerManager?.getLayerItem(layerId)),
        paint.id,
        { timeout: 15000 }
      );

      // Wait until Bob's Pixi engine renders the imported pixels
      let px = null;
      for (let attempt = 0; attempt < 25; attempt++) {
        px = await sampleLayerNonZeroPixel(bobWin.page, paint.id, spec.w, spec.h);
        if (px) break;
        await sleep(200);
      }
      assert.ok(px, `${spec.label}: Bob must render non-zero imported pixels on layer ${paint.id}`);
      assert.ok(
        Math.abs(px[0] - spec.expectedRgb[0]) <= 8 &&
        Math.abs(px[1] - spec.expectedRgb[1]) <= 8 &&
        Math.abs(px[2] - spec.expectedRgb[2]) <= 8,
        `${spec.label}: Bob pixel ${JSON.stringify(px)} must match ${JSON.stringify(spec.expectedRgb)}`
      );
      console.log(`  ✓ 2.${spec.label}: live room sync, group/layer/opacity (${paint.opacity.toFixed(2)}), pixel ${JSON.stringify(px)}, 0 transient joins`);
    }

    // ------------------------------------------------------------------------
    // CHECK 3: Public / Private switching on imported .lumina canvas via RoomAccessModal UI
    // ------------------------------------------------------------------------
    const luminaCanvas = importedByLabel['.lumina'];
    // Bob switches into the imported .lumina room (public invite visitor)
    await bobWin.page.locator('[role="tab"]', { hasText: luminaCanvas.title }).first().click();
    await sleep(600);

    // Verify share preview / unauthenticated layer read works while public
    assert.equal((await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`)).status, 200);

    // Alice opens RoomAccessModal on the imported .lumina canvas -> switches to Password ('secret62')
    await aliceWin.page.locator(`[data-room-access-canvas="${luminaCanvas.id}"]`).click({ force: true });
    await aliceWin.page.waitForSelector(`[data-room-access-modal="${luminaCanvas.id}"]`, { timeout: 10000 });
    await aliceWin.page.locator('[data-access-mode-option="password"]').click();
    await aliceWin.page.locator('#room-access-password-input').fill('secret62');
    await aliceWin.page.locator('[data-room-access-save]').click();
    await aliceWin.page.waitForFunction(
      (id) => !document.querySelector(`[data-room-access-modal="${id}"]`),
      luminaCanvas.id,
      { timeout: 10000 }
    );

    // Bob (currently in the room) must get locked and see RoomPasswordModal
    await bobWin.page.waitForSelector('#room-password', { timeout: 10000 });
    assert.equal((await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`)).status, 403);
    assert.equal((await fetch(`${server.url}/share/${luminaCanvas.id}/preview.png`)).status, 404);

    // Bob enters password in RoomPasswordModal and unlocks
    await bobWin.page.locator('#room-password').fill('secret62');
    await bobWin.page.locator('button[type="submit"]').click();
    await bobWin.page.waitForFunction(() => !document.querySelector('#room-password'), { timeout: 10000 });

    // Alice switches to Whitelist mode and manages Charlie via UI
    await aliceWin.page.locator(`[data-room-access-canvas="${luminaCanvas.id}"]`).click({ force: true });
    await aliceWin.page.waitForSelector(`[data-room-access-modal="${luminaCanvas.id}"]`, { timeout: 10000 });
    await aliceWin.page.locator('[data-access-mode-option="whitelist"]').click();
    await aliceWin.page.locator('[data-room-access-save]').click();
    await aliceWin.page.waitForFunction(
      (id) => !document.querySelector(`[data-room-access-modal="${id}"]`),
      luminaCanvas.id,
      { timeout: 10000 }
    );

    // Charlie (not whitelisted) is denied (403 WHITELIST_REQUIRED)
    const charlieDenied = await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`, { token: charlie.token });
    assert.equal(charlieDenied.status, 403);
    assert.equal(charlieDenied.data.code, 'WHITELIST_REQUIRED');

    // Alice adds Charlie to whitelist via RoomAccessModal UI -> Charlie gains access -> removes Charlie -> Charlie denied again
    await aliceWin.page.locator(`[data-room-access-canvas="${luminaCanvas.id}"]`).click({ force: true });
    await aliceWin.page.waitForSelector('[data-whitelist-username-input]', { timeout: 10000 });
    await aliceWin.page.locator('[data-whitelist-username-input]').fill(charlie.user.username);
    await aliceWin.page.locator('[data-whitelist-add-btn]').click();
    await aliceWin.page.waitForSelector(`[data-whitelist-member="${charlie.user.username}"]`, { timeout: 10000 });
    assert.equal((await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`, { token: charlie.token })).status, 200);

    await aliceWin.page.locator(`[data-whitelist-remove="${charlie.user.username}"]`).click();
    await aliceWin.page.waitForFunction(
      (u) => !document.querySelector(`[data-whitelist-member="${u}"]`),
      charlie.user.username,
      { timeout: 10000 }
    );
    assert.equal((await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`, { token: charlie.token })).status, 403);

    // Alice switches back to Public (invite) -> Charlie regains access immediately
    await aliceWin.page.locator('[data-access-mode-option="invite"]').click();
    await aliceWin.page.locator('[data-room-access-save]').click();
    await aliceWin.page.waitForFunction(
      (id) => !document.querySelector(`[data-room-access-modal="${id}"]`),
      luminaCanvas.id,
      { timeout: 10000 }
    );
    assert.equal((await apiReq(server.url, `/api/canvases/${luminaCanvas.id}/layers`, { token: charlie.token })).status, 200);
    console.log('  ✓ 3. Public / Private switching (invite <-> password <-> whitelist) verified in RoomAccessModal UI + live teammate eviction/unlock');

    // ------------------------------------------------------------------------
    // CHECK 4: Creator ownership vs room admin vs server admin override
    // ------------------------------------------------------------------------
    const psdCanvas = importedByLabel['.psd'];
    const kraCanvas = importedByLabel['.kra'];

    // Alice promotes Bob to room admin on the PSD canvas
    const promoRes = await apiReq(server.url, `/api/canvases/${psdCanvas.id}/members/${bob.user.id}/role`, {
      method: 'PATCH',
      token: alice.token,
      body: { role: 'admin' },
    });
    assert.equal(promoRes.status, 200);

    // Room admin Bob must NOT see delete / access-control buttons on Alice's canvas, and API must return 403
    assert.equal(await bobWin.page.locator(`[data-delete-canvas="${psdCanvas.id}"]`).count(), 0);
    assert.equal(await bobWin.page.locator(`[data-room-access-canvas="${psdCanvas.id}"]`).count(), 0);
    assert.equal((await apiReq(server.url, `/api/canvases/${psdCanvas.id}`, { method: 'DELETE', token: bob.token })).status, 403);
    assert.equal(
      (await apiReq(server.url, `/api/canvases/${psdCanvas.id}`, {
        method: 'PATCH',
        token: bob.token,
        body: { accessMode: 'whitelist' },
      })).status,
      403
    );

    // Owner Alice deletes her imported .psd canvas via UI -> disappears from Bob's tab bar in real time
    await aliceWin.page.locator(`[data-delete-canvas="${psdCanvas.id}"]`).click({ force: true });
    await aliceWin.page.getByRole('button', { name: /永久刪除|確認刪除|Delete/ }).last().click();
    await bobWin.page.waitForFunction(
      (id) => !document.querySelector(`[data-close-online-canvas="${id}"]`),
      psdCanvas.id,
      { timeout: 10000 }
    );

    // Server admin overrides and deletes Alice's imported .kra canvas -> disappears from both Alice & Bob in real time
    const adminDel = await apiReq(server.url, `/api/canvases/${kraCanvas.id}`, {
      method: 'DELETE',
      token: adminAuth.token,
    });
    assert.equal(adminDel.status, 200);
    await Promise.all([
      aliceWin.page.waitForFunction((id) => !document.querySelector(`[data-close-online-canvas="${id}"]`), kraCanvas.id, { timeout: 10000 }),
      bobWin.page.waitForFunction((id) => !document.querySelector(`[data-close-online-canvas="${id}"]`), kraCanvas.id, { timeout: 10000 }),
    ]);
    console.log('  ✓ 4. Creator owner delete, room admin 403 boundary, and server admin override verified in multi-account Electron UI');

    assert.equal(aliceWin.pageErrors.length, 0, `Alice page errors: ${aliceWin.pageErrors.join('; ')}`);
    assert.equal(bobWin.pageErrors.length, 0, `Bob page errors: ${bobWin.pageErrors.join('; ')}`);
    console.log(
      `v1.6 Phase 6.2 multi-account Electron acceptance passed (Alice consoleErrors=${aliceWin.consoleErrors.length}, Bob consoleErrors=${bobWin.consoleErrors.length}, 0 page errors).`
    );
  } finally {
    for (const a of apps) {
      try { await a.close(); } catch { /* ignore */ }
    }
    try { server.child.kill(); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('❌ v1.6 Phase 6.2 multi-account Electron acceptance failed:', err);
  process.exit(1);
});
