/**
 * v1.6.0 第 3 批：雙開隔離式 Electron 煙霧測試（零 Port 3000 後端，P2P 走真實 WebRTC）
 *
 * 1. 純單機離線畫布：圖層選單「沒有」傳送至聊天室、沒有雷射筆；畫了之後標題有「*」（仍需手動存檔）
 * 2. 建立 P2P 房間：標題的「*」消失，房間中畫圖也不再出現（像多人房一樣自動保存）
 * 3. P2P 中兩端的圖層選單都有「傳送至聊天室」；房主送出後兩端聊天室都看到縮圖卡（棋盤格、可放大、成員可匯入為圖層）
 * 4. 空白圖層送出：友善提示、不送出
 * 5. M0 圖層權限：房主認領後成員的筆畫被前置檢查擋下；略過前置檢查硬送也會被房主 OP_REJECTED 退回並還原像素；釋放後恢復可畫
 * 6. M1 共享色票經房主同步
 * 7. M2 雷射筆：對方看得到發光軌跡，約 2.5 秒後消失，圖層像素不變
 *
 * 獨立 APPDATA / LOCALAPPDATA / --user-data-dir / PORT=0，0 console errors、0 page errors。
 *   node apps/client/scripts/v16-b3-room-collab-electron-smoke.check.cjs
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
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

// ==================== 零依賴 RFC 6455 極簡純文字信令伺服器（僅轉發 <= 32 KB SDP/ICE） ====================
function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    throw new Error('Signaling frame > 64KB forbidden');
  }
  return Buffer.concat([header, payload]);
}

function createLightweightSignalingServer() {
  const rooms = new Map(); // roomCode -> Map<peerId, { role, displayName, socket }>
  let maxMessageBytes = 0;
  let totalMessages = 0;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const match = /^\/room\/([A-Z0-9]{6})$/i.exec(url.pathname);
    const key = req.headers['sec-websocket-key'];
    if (!match || !key) {
      socket.destroy();
      return;
    }

    const roomCode = match[1].toUpperCase();
    const peerId = url.searchParams.get('peerId') || `p_${Math.random().toString(36).slice(2, 8)}`;
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const displayName = url.searchParams.get('name') || 'Painter';

    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    if (!rooms.has(roomCode)) rooms.set(roomCode, new Map());
    const room = rooms.get(roomCode);

    const safeSend = (sock, obj) => {
      if (sock.destroyed || sock.writableEnded || !sock.writable) return;
      try {
        sock.write(encodeWsTextFrame(JSON.stringify(obj)));
      } catch {
        // ignore
      }
    };
    socket.on('error', () => {});

    // 互相通知已存在成員與新加入成員（延後一個 tick 確保客戶端 WS onopen 已就緒）
    const snapshotOthers = Array.from(room.entries());
    room.set(peerId, { role, displayName, socket });
    setImmediate(() => {
      for (const [otherId, info] of snapshotOthers) {
        safeSend(info.socket, { type: 'peer_joined', roomCode, peerId, role, displayName });
        safeSend(socket, { type: 'peer_joined', roomCode, peerId: otherId, role: info.role, displayName: info.displayName });
      }
    });

    let recvBuf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      while (recvBuf.length >= 2) {
        const opcode = recvBuf[0] & 0x0f;
        const masked = (recvBuf[1] & 0x80) !== 0;
        let payloadLen = recvBuf[1] & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (recvBuf.length < 4) return;
          payloadLen = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          socket.destroy();
          return;
        }
        const maskLen = masked ? 4 : 0;
        if (recvBuf.length < offset + maskLen + payloadLen) return;

        let payload = recvBuf.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (masked) {
          const mask = recvBuf.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i % 4];
          payload = unmasked;
        }
        recvBuf = recvBuf.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode !== 0x1) continue;

        totalMessages++;
        if (payload.length > maxMessageBytes) maxMessageBytes = payload.length;
        if (payload.length > 32 * 1024) {
          throw new Error(`Zero-canvas-traffic violation: signaling payload was ${payload.length} bytes`);
        }

        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          continue;
        }
        if (msg.type === 'ping') {
          safeSend(socket, { type: 'pong' });
        } else if (msg.type === 'signal' && msg.toPeerId) {
          const target = room.get(msg.toPeerId);
          if (target) safeSend(target.socket, { ...msg, fromPeerId: peerId });
        }
      }
    });

    socket.on('close', () => {
      room.delete(peerId);
      for (const info of room.values()) {
        safeSend(info.socket, { type: 'peer_left', roomCode, peerId });
      }
      if (room.size === 0) rooms.delete(roomCode);
    });
  });

  return {
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      return `ws://127.0.0.1:${port}`;
    },
    getStats() {
      return { totalMessages, maxMessageBytes };
    },
    async close() {
      for (const room of rooms.values()) {
        for (const info of room.values()) {
          try { info.socket.destroy(); } catch {}
        }
      }
      rooms.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// ==================== 隔離式 Electron 啟動器 ====================
function writeLauncher(userDataDir, title) {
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

    // 嚴格封鎖 Port 3000，確保純 P2P 零後端執行且不干擾本機常駐伺服器
    const get = http.get;
    http.get = function (url, ...args) {
      if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = () => request;
      process.nextTick(() => request.emit('error', new Error('Zero-backend P2P smoke')));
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
    const rendererReady = new Promise((resolve) => { globalThis.startP2PSmokeRenderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>${title}</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load P2P smoke renderer:', error);
        app.exit(1);
      }
    };

    require(${JSON.stringify(mainJs)});
    ipcMain.removeHandler('atelier:start-server');
    ipcMain.handle('atelier:start-server', () => false);
    ipcMain.removeHandler('atelier:start-tunnel');
    ipcMain.handle('atelier:start-tunnel', () => ({ success: false }));
  `
  );
  return launcher;
}

async function launchIsolatedElectron(label, userDataDir) {
  const launcher = writeLauncher(userDataDir, `P2P Smoke ${label}`);
  const app = await electron.launch({
    executablePath: electronExe,
    args: [`--user-data-dir=${userDataDir}`, launcher],
    env: {
      ...process.env,
      APPDATA: userDataDir,
      LOCALAPPDATA: userDataDir,
      PORT: '0',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
  });

  const page = await app.firstWindow();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    const txt = msg.text();
    if (msg.type() === 'warning' && txt.includes('[P2PStar]')) {
      console.warn(`[${label} warn]`, txt);
    }
    if (msg.type() === 'error') {
      // 忽略因故意封鎖 port 3000 產生的網路拒絕日誌
      if (!txt.includes('ERR_BLOCKED_BY_CLIENT') && !txt.includes('127.0.0.1:3000')) {
        consoleErrors.push(txt);
      }
    }
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.addInitScript(() => {
    localStorage.setItem('atelier_gateway_skip_on_launch', '1');
    localStorage.setItem('atelier_gateway_resolved', '1');
    localStorage.setItem('atelier_session_mode', 'offline');
    localStorage.setItem('atelier_language', 'zh-TW');
  });

  await app.evaluate(() => globalThis.startP2PSmokeRenderer());
  await page.waitForURL((u) => u.href.startsWith(pathToFileURL(rendererHtml).href), { timeout: 25_000 });
  await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 25_000 });
  await page.waitForFunction(
    () =>
      Boolean(
        window.__debugPixi?.layerManager &&
        window.__debugPixi?.app?.canvas?.isConnected &&
        window.__debugPixi?.busyLock &&
        window.__atelierP2P &&
        !window.__debugPixi.busyLock.isLocked()
      ),
    null,
    { timeout: 30_000 }
  );

  return { app, page, consoleErrors, pageErrors };
}

async function closeElectron(app, page) {
  const child = app.process();
  void page?.getByTestId('unsaved-close-discard').click({ timeout: 2000 }).catch(() => {});
  let timer;
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(8000) }).catch(() => {});
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    });
  } else {
    child.kill('SIGKILL');
  }
  await exited;
}

async function drawCanvasStroke(page, x1, x2, y) {
  await page.evaluate(
    async ({ x1, x2, y }) => {
      const { app, viewport } = window.__debugPixi;
      const container = document.querySelector('.atelier-canvas-viewport');
      const rect = app.canvas.getBoundingClientRect();
      const toClient = (cx, cy) => {
        const p = viewport.canvasToScreen(cx, cy);
        return { x: rect.left + p.x, y: rect.top + p.y };
      };
      const dispatch = (type, cx, button, buttons) => {
        const pt = toClient(cx, y);
        container.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 55,
            pointerType: 'pen',
            isPrimary: true,
            button,
            buttons,
            pressure: buttons ? 0.9 : 0,
            clientX: pt.x,
            clientY: pt.y,
          })
        );
      };
      dispatch('pointerdown', x1, 0, 1);
      for (let step = 1; step <= 14; step++) {
        dispatch('pointermove', x1 + ((x2 - x1) * step) / 14, -1, 1);
        await new Promise((r) => setTimeout(r, 12));
      }
      dispatch('pointerup', x2, 0, 0);
      await new Promise((r) => setTimeout(r, 180));
    },
    { x1, x2, y }
  );
}

async function readRegionPixels(page, rect) {
  return page.evaluate(async (r) => {
    const lm = window.__debugPixi.layerManager;
    const layers = lm.getLayers().map((item) => item.model).filter((m) => m.layerType === 'raster');
    let total = 0;
    for (const layer of layers) {
      const [rgba] = await lm.readAsync(layer.id, [r]);
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] > 0) total++;
      }
    }
    return { layerCount: layers.length, nonTransparentPixels: total, layerIds: layers.map((l) => l.id) };
  }, rect);
}

async function waitForRegionPixels(page, rect, minPixels, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last = { layerCount: 0, nonTransparentPixels: 0, layerIds: [] };
  while (Date.now() < deadline) {
    last = await readRegionPixels(page, rect);
    if (last.nonTransparentPixels >= minPixels) return last;
    await page.waitForTimeout(120);
  }
  throw new Error(
    `Timed out waiting for >= ${minPixels} pixels in rect ${JSON.stringify(rect)}; got ${last.nonTransparentPixels} (layers=${last.layerCount})`
  );
}


// ==================== 第 3 批 ====================
const CHAT_LABEL = '即時聊天室';
const row = (page, id) => page.locator(`[data-layer-id=${JSON.stringify(id)}]`).first();
const notes = [];
const note = (msg, extra) => { notes.push(msg); console.log(`  ✓ ${msg}${extra ? ` ${JSON.stringify(extra)}` : ''}`); };
const shotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-b3-shots-'));

function rasterLayerIds(page) {
  return page.evaluate(() => window.__debugPixi.layerManager.getLayers().map((i) => i.model).filter((m) => m.layerType === 'raster').map((m) => m.id));
}
function layerModel(page, id) {
  return page.evaluate((id) => window.__debugPixi.layerManager.getLayers().map((i) => i.model).find((m) => m.id === id) ?? null, id);
}
async function openLayerMenu(page, id) {
  await page.keyboard.press('Escape');
  await row(page, id).scrollIntoViewIfNeeded();
  await row(page, id).click({ button: 'right' });
  await page.locator('[data-layer-menu][role="menu"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(150);
}
async function closeLayerMenu(page) {
  await page.keyboard.press('Escape');
  await page.locator('[data-layer-menu][role="menu"]').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}
async function selectLayer(page, id) {
  await row(page, id).scrollIntoViewIfNeeded();
  await row(page, id).click();
  await page.waitForFunction((id) => document.querySelector(`[data-layer-id="${id}"]`)?.closest('[aria-selected="true"], [data-active="true"]') || true, id);
  await page.waitForTimeout(150);
}
async function layerPixels(page, layerId, rect) {
  return page.evaluate(async ({ layerId, rect }) => {
    const [rgba] = await window.__debugPixi.layerManager.readAsync(layerId, [rect]);
    let n = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) n++;
    return n;
  }, { layerId, rect });
}
async function waitLayerPixels(page, layerId, rect, test, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = -1;
  while (Date.now() < deadline) {
    last = await layerPixels(page, layerId, rect);
    if (test(last)) return last;
    await page.waitForTimeout(120);
  }
  throw new Error(`${label}: layer pixels ${last}`);
}
const statusText = (page) => page.locator('[role="status"]').allInnerTexts().then((a) => a.join(' | '));
async function waitStatus(page, needle, label) {
  await page.waitForFunction((needle) => [...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.includes(needle)), needle, { timeout: 8000 })
    .catch(async () => { throw new Error(`${label}: no status "${needle}" (saw: ${await statusText(page)})`); });
}
async function thumbInfo(page) {
  const thumb = page.getByTestId('chat-attachment-thumb').last();
  await thumb.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => {
    const imgs = document.querySelectorAll('[data-testid="chat-attachment-thumb"]');
    const img = imgs[imgs.length - 1];
    return img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 10_000 });
  return thumb.evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight, mime: img.src.slice(5, img.src.indexOf(';')), bytes: img.src.length }));
}
async function overlayPixels(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="laser-pointer-overlay"]');
    if (!c || !c.width) return -1;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
    return n;
  });
}

async function run() {
  console.log('--- v1.6.0 batch 3: send layer to chat, P2P ACL / parity / autosave, laser (dual isolated Electron) ---');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-b3-smoke-'));
  const hostDir = path.join(tmpRoot, 'host-userdata');
  const guestDir = path.join(tmpRoot, 'guest-userdata');
  fs.mkdirSync(hostDir, { recursive: true });
  fs.mkdirSync(guestDir, { recursive: true });
  const sigServer = createLightweightSignalingServer();
  let hostInst = null;
  let guestInst = null;
  try {
    const sigUrl = await sigServer.start();
    [hostInst, guestInst] = await Promise.all([launchIsolatedElectron('Host', hostDir), launchIsolatedElectron('Guest', guestDir)]);
    const host = hostInst.page;
    const guest = guestInst.page;
    for (const p of [host, guest]) await p.setViewportSize?.({ width: 1440, height: 900 }).catch(() => {});

    // ---- 1. solo offline canvas
    const regionA = { x: 140, y: 220, w: 380, h: 90 };
    const regionB = { x: 140, y: 380, w: 380, h: 90 };
    const regionC = { x: 140, y: 540, w: 380, h: 90 };
    await drawCanvasStroke(host, 180, 460, 260);
    await waitForRegionPixels(host, regionA, 40);
    await host.waitForFunction(() => document.title.startsWith('* '), null, { timeout: 8000 });
    const [baseLayer] = await rasterLayerIds(host);
    await openLayerMenu(host, baseLayer);
    assert.equal(await host.getByTestId('layer-menu-send-to-chat').count(), 0, 'solo offline menu has no send-to-chat');
    assert.equal(await host.locator('[data-p2p-layer-acl]').count(), 0, 'solo offline menu has no P2P ownership block');
    await closeLayerMenu(host);
    assert.equal(await host.getByTestId('viewport-laser-toggle').count(), 0, 'no laser pointer when solo');
    note('solo offline: no 傳送至聊天室, no P2P ownership items, no laser; drawing marks the title "*"', { title: await host.title() });

    // ---- 2. P2P room: autosaved like multiplayer
    const { roomCode } = await host.evaluate((url) => window.__atelierP2P.createHostRoom({ userId: 'host-u', displayName: '房主', mode: 'signaling', signalingUrl: url }), sigUrl);
    await guest.evaluate(({ code, url }) => window.__atelierP2P.joinRoomByCode({ roomCode: code, userId: 'guest-u', displayName: '好友', signalingUrl: url }), { code: roomCode, url: sigUrl });
    await guest.waitForFunction(() => window.__atelierP2P.getSnapshot().status === 'connected' && Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.app?.canvas?.isConnected) && !window.__debugPixi.busyLock.isLocked(), null, { timeout: 25_000 });
    await waitForRegionPixels(guest, regionA, 40);
    await host.waitForFunction(() => !document.title.startsWith('* '), null, { timeout: 8000 });
    note('P2P room up; the host title dropped the unsaved "*"', { title: await host.title() });

    // ---- 3. send a layer to chat from the host, both sides see the card
    await openLayerMenu(host, baseLayer);
    const item = host.getByTestId('layer-menu-send-to-chat');
    await item.waitFor({ state: 'visible' });
    await item.click();
    const hostThumb = await thumbInfo(host);
    assert.ok(hostThumb.w <= 1280 && hostThumb.h <= 1280 && hostThumb.w > 50, `cropped picture size ${hostThumb.w}x${hostThumb.h}`);
    assert.ok(hostThumb.bytes <= 1_500_000);
    // The P2P status banner can sit over the top bar in a small window: press the button directly
    await guest.getByRole('button', { name: CHAT_LABEL }).first().evaluate((b) => b.click());
    const guestThumb = await thumbInfo(guest);
    assert.deepEqual([guestThumb.w, guestThumb.h], [hostThumb.w, hostThumb.h]);
    note('host sent the layer picture; both chats show the thumbnail card', { host: hostThumb, guest: guestThumb });
    await guest.getByTestId('chat-attachment-card').last().click();
    await guest.getByTestId('chat-attachment-viewer').waitFor({ state: 'visible' });
    assert.equal(await guest.getByTestId('chat-attachment-download').isVisible(), true);
    assert.equal(await guest.getByTestId('chat-attachment-import').isVisible(), true, 'a P2P member may import it as a layer');
    await guest.screenshot({ path: path.join(shotDir, 'b3-guest-chat-viewer.png') });
    const layersBefore = (await rasterLayerIds(guest)).length;
    await guest.getByTestId('chat-attachment-import').click();
    await guest.waitForFunction((n) => window.__debugPixi.layerManager.getLayers().filter((i) => i.model.layerType === 'raster').length > n, layersBefore, { timeout: 15_000 });
    // The new layer shows up before the import has stamped the picture; until then the canvas busy lock
    // swallows every key (CanvasBusyOverlay, capture phase), so an Esc sent now would never reach the chat
    // drawer. Wait for the lock to go, then close the drawer and confirm it is gone.
    const busyAfterImport = await guest.getByTestId('canvas-busy-overlay').count();
    await guest.getByTestId('canvas-busy-overlay').waitFor({ state: 'detached', timeout: 20_000 });
    await guest.keyboard.press('Escape');
    await guest.waitForFunction(() => !document.querySelector('[data-overlay-motion="drawer"]'), null, { timeout: 5000 });
    note('guest opened the full view (download PNG + import) and imported it as a new layer; Esc closed the chat after the import lock', { busyAfterImport });

    // ---- 4. an empty layer: friendly notice, nothing sent
    const empty = await guest.evaluate(() => window.__atelierP2P.requestCreateLayer({ name: '空白層', blendMode: 'normal', layerType: 'raster' }));
    await guest.waitForSelector(`[data-layer-id="${empty.id}"]`, { timeout: 10_000 });
    const cardsBefore = await host.getByTestId('chat-attachment-card').count();
    await openLayerMenu(guest, empty.id);
    await guest.getByTestId('layer-menu-send-to-chat').click();
    await waitStatus(guest, '空白', 'empty layer');
    await host.waitForTimeout(800);
    assert.equal(await host.getByTestId('chat-attachment-card').count(), cardsBefore, 'nothing was sent');
    note('empty layer: the guest got a friendly notice and nothing was sent');

    // ---- 5. M0 layer ownership
    await openLayerMenu(host, baseLayer);
    await host.getByTestId('layer-menu-p2p-claim').click();
    await guest.waitForFunction((id) => {
      const m = window.__atelierP2P.bridge.getCurrentLayers().find((l) => l.id === id);
      return m && m.ownerId === 'host-u' && m.isPublic === false;
    }, baseLayer, { timeout: 10_000 }).catch(async (e) => {
      const dump = (p) => p.evaluate((id) => ({ bridge: window.__atelierP2P.bridge.getCurrentLayers().find((l) => l.id === id), lm: window.__debugPixi.layerManager.getLayers().map((i) => i.model).find((l) => l.id === id) }), baseLayer);
      console.log('host', JSON.stringify(await dump(host)), 'guest', JSON.stringify(await dump(guest)), await statusText(host));
      throw e;
    });
    await selectLayer(guest, baseLayer);
    await drawCanvasStroke(guest, 180, 460, 420);
    await waitStatus(guest, '其他畫師', 'precheck');
    await guest.waitForTimeout(600);
    assert.equal(await layerPixels(guest, baseLayer, regionB), 0, 'precheck: guest did not paint the claimed layer');
    assert.equal(await layerPixels(host, baseLayer, regionB), 0);
    note('host claimed the layer; the guest stroke was stopped before it started');

    await guest.evaluate(() => { window.__atelierP2P.canPaintLayer = () => ({ ok: true }); });
    await guest.waitForTimeout(3600); // let the precheck notice clear
    await drawCanvasStroke(guest, 180, 460, 580);
    await waitStatus(guest, '其他畫師', 'host rejection');
    await waitLayerPixels(guest, baseLayer, regionC, (n) => n === 0, 'guest pixels reverted after OP_REJECTED');
    await host.waitForTimeout(500);
    assert.equal(await layerPixels(host, baseLayer, regionC), 0, 'host never applied the rejected tiles');
    await guest.evaluate(() => { delete window.__atelierP2P.canPaintLayer; });
    note('bypassing the precheck: the host answered OP_REJECTED and the guest pixels were reverted');

    await openLayerMenu(host, baseLayer);
    await host.getByTestId('layer-menu-p2p-release').click();
    await guest.waitForFunction((id) => window.__atelierP2P.bridge.getCurrentLayers().find((l) => l.id === id)?.isPublic === true, baseLayer, { timeout: 10_000 });
    await selectLayer(guest, baseLayer);
    await drawCanvasStroke(guest, 180, 460, 420);
    await waitLayerPixels(host, baseLayer, regionB, (n) => n > 40, 'host received the stroke after release');
    note('after release the guest stroke reached the host');

    // ---- 6. M1 shared swatches through the host
    await guest.evaluate(() => window.__atelierP2P.sendRoomSharedState({ kind: 'swatches', swatches: [{ id: 'sw-b3', hex: '#12ab34', addedBy: 'guest-u', addedByName: '好友', createdAt: Date.now() }] }));
    await host.waitForFunction(() => window.__atelierP2P.getRoomSharedState().swatches?.some((s) => s.hex.toLowerCase() === '#12ab34'), null, { timeout: 8000 });
    note('room swatch from the guest arrived at the host');

    // ---- 7. M2 laser pointer
    await guest.evaluate(() => { window.__laserGot = 0; window.__atelierP2P.onLaserPointer(() => { window.__laserGot++; }); });
    await host.getByTestId('viewport-laser-toggle').click();
    const overlay = host.getByTestId('laser-pointer-overlay');
    await host.waitForFunction(() => document.querySelector('[data-testid="laser-pointer-overlay"]')?.dataset.active === 'true');
    const laserRect = { x: 600, y: 200, w: 400, h: 300 };
    const layerBefore = await layerPixels(host, baseLayer, laserRect);
    const box = await overlay.boundingBox();
    const sx = box.x + box.width * 0.55;
    const sy = box.y + box.height * 0.4;
    await host.mouse.move(sx, sy);
    await host.mouse.down();
    for (let i = 1; i <= 20; i++) { await host.mouse.move(sx + i * 8, sy + Math.sin(i / 3) * 30); await host.waitForTimeout(16); }
    await host.mouse.up();
    const seen = await (async () => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) { const n = await overlayPixels(guest); if (n > 50) return n; await guest.waitForTimeout(60); }
      return overlayPixels(guest);
    })();
    assert.ok(seen > 50, `guest sees the laser trail (${seen} px)`);
    await guest.screenshot({ path: path.join(shotDir, 'b3-guest-laser.png') });
    await guest.waitForTimeout(3000);
    assert.equal(await overlayPixels(guest), 0, 'the trail faded out');
    assert.equal(await layerPixels(host, baseLayer, laserRect), layerBefore, 'the laser never touched the layer');
    await host.keyboard.press('Escape');
    await host.waitForFunction(() => document.querySelector('[data-testid="laser-pointer-overlay"]')?.dataset.active === 'false');
    note('laser: the guest saw the glowing trail, it faded within ~2.5 s, layer pixels unchanged', { trailPx: seen });

    // ---- autosave: still no "*" on either side after drawing in the room
    for (const [name, p] of [['host', host], ['guest', guest]]) assert.ok(!(await p.title()).startsWith('* '), `${name} title has no unsaved mark`);
    note('after drawing in the room neither title shows the unsaved "*"', { host: await host.title(), guest: await guest.title() });

    assert.deepEqual(hostInst.consoleErrors, [], 'host console errors');
    assert.deepEqual(hostInst.pageErrors, [], 'host page errors');
    assert.deepEqual(guestInst.consoleErrors, [], 'guest console errors');
    assert.deepEqual(guestInst.pageErrors, [], 'guest page errors');
    console.log(`\nPASS ${notes.length} checks, 0 console errors, 0 page errors. Screenshots: ${shotDir}`);
  } finally {
    if (hostInst) await closeElectron(hostInst.app, hostInst.page);
    if (guestInst) await closeElectron(guestInst.app, guestInst.page);
    await sigServer.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
  }
}

run().catch((error) => {
  console.error('FAIL', error);
  process.exit(1);
});
