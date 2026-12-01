/**
 * v1.5.7 Phase 2.5 雙開隔離式 Electron WebRTC P2P 煙霧測試
 *
 * 完整實測（零 Port 3000 後端，所有 Port 3000 請求皆於 Electron 主進程強制攔截）：
 * 1. Track A 輕量信令（127.0.0.1 隨機埠純文字 WS 信令，斷言每則 <= 32 KB、零畫布像素流量）：
 *    - Host 建立本機畫布並繪製初始筆畫 → 建立 6 位 P2P 房間碼
 *    - Guest 透過 6 位房間碼走真實 WebRTC RTCPeerConnection + RTCDataChannel 加入
 *    - 驗證 Phase 0 CanvasBusyLock 於初始同步期間觸發鎖定並於同步完成後自動解鎖
 *    - 驗證 Guest 完整收到 Host 初始畫布像素
 *    - 驗證 Guest 新增圖層經房主權威定序並雙端同步一致
 *    - 驗證 Guest 與 Host 雙方即時繪製皆透過 64 KB 分片 DataChannel 互相送達
 *    - 驗證 Host 離線後 Guest 自動保留畫布不白畫，並顯示「一鍵另存 .lumina」提示橫幅
 * 2. Track B 零外部伺服器離線保底模式（關閉信令伺服器後）：
 *    - Host 產生壓縮 SDP 邀請碼 (LD1O:...) → Guest 產生應答碼 (LD1A:...) → Host 接受應答碼完成 WebRTC 直連
 *
 * 執行前請確保已建置前端與 Electron：
 *   pnpm --filter @atelier/client build
 *   pnpm --filter @atelier/client build:electron
 *   node apps/client/scripts/v157-phase25-p2p-star-electron-smoke.check.cjs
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

async function run() {
  console.log('--- Running v1.5.7 Phase 2.5 Dual-Electron Serverless WebRTC P2P Smoke ---');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-p2p-smoke-'));
  const hostDir = path.join(tmpRoot, 'host-userdata');
  const guestDir = path.join(tmpRoot, 'guest-userdata');
  fs.mkdirSync(hostDir, { recursive: true });
  fs.mkdirSync(guestDir, { recursive: true });

  const sigServer = createLightweightSignalingServer();
  let hostInst = null;
  let guestInst = null;

  try {
    const sigUrl = await sigServer.start();
    console.log(`[Smoke] Lightweight text-only signaling server started at ${sigUrl}`);

    [hostInst, guestInst] = await Promise.all([
      launchIsolatedElectron('Host', hostDir),
      launchIsolatedElectron('Guest', guestDir),
    ]);
    console.log('[Smoke] Dual isolated Electron instances launched (Port 3000 blocked)');

    // 1. Host 先在離線畫布 Region A 畫上初始筆畫
    const regionA = { x: 140, y: 220, w: 380, h: 90 };
    const regionB = { x: 140, y: 380, w: 380, h: 90 };
    const regionC = { x: 140, y: 540, w: 380, h: 90 };

    await drawCanvasStroke(hostInst.page, 180, 460, 260);
    const hostInitPixels = await waitForRegionPixels(hostInst.page, regionA, 40);
    console.log(`[Smoke] Host drew initial stroke in Region A: ${hostInitPixels.nonTransparentPixels} px`);

    // 2. Host 建立 6 位碼 P2P 房間
    const { roomCode } = await hostInst.page.evaluate(async (url) => {
      return window.__atelierP2P.createHostRoom({
        userId: 'host-mobile-1',
        displayName: '手機房主',
        mode: 'signaling',
        signalingUrl: url,
      });
    }, sigUrl);
    assert.equal(roomCode.length, 6, 'Room code must be 6 characters');
    console.log(`[Smoke] Host created P2P star room: ${roomCode}`);

    // 3. Guest 在加入前掛載 Phase 0 CanvasBusyLock 觀察器（捕獲 lock 參考，避免切換畫布卸載 __debugPixi 時報錯）
    await guestInst.page.evaluate(() => {
      const lock = window.__debugBusyLock || window.__debugPixi.busyLock;
      window.__p2pBusyEvents = [];
      lock.subscribe(() => {
        const snap = lock.getSnapshot();
        window.__p2pBusyEvents.push({
          locked: snap.locked,
          reason: snap.primary?.reason ?? null,
          at: performance.now(),
        });
      });
    });

    // 4. Guest 透過 6 位房間碼加入（純 WebRTC 直連，零 Port 3000）
    await guestInst.page.evaluate(
      async ({ code, url }) => {
        await window.__atelierP2P.joinRoomByCode({
          roomCode: code,
          userId: 'guest-mobile-2',
          displayName: '好友手機',
          signalingUrl: url,
        });
      },
      { code: roomCode, url: sigUrl }
    );

    // 等待 Guest 完成初始同步、新 P2P 畫布呈現完成並解鎖 CanvasBusyLock
    await guestInst.page.waitForFunction(
      () =>
        window.__atelierP2P.getSnapshot().status === 'connected' &&
        Boolean(window.__atelierP2P.getSnapshot().canvasId) &&
        Boolean(window.__debugPixi?.layerManager && window.__debugPixi?.app?.canvas?.isConnected) &&
        Boolean(window.__debugPixi?.busyLock) &&
        !window.__debugPixi.busyLock.isLocked(),
      null,
      { timeout: 25_000 }
    );
    await guestInst.page.waitForTimeout(350);

    // 驗證 Phase 0 CanvasBusyLock 確實於初始同步期間鎖定並自動解鎖
    const busyEvents = await guestInst.page.evaluate(() => window.__p2pBusyEvents);
    const sawHydrateLock = busyEvents.some((e) => e.locked && e.reason === 'room-hydrate');
    assert.ok(sawHydrateLock, `Guest must engage CanvasBusyLock (room-hydrate) during initial sync; events=${JSON.stringify(busyEvents)}`);

    // 驗證 Guest 畫布確實收到 Host 的初始像素（Region A）
    const guestAfterSync = await waitForRegionPixels(guestInst.page, regionA, 40);
    console.log(
      `[Smoke] Guest initial sync completed with CanvasBusyLock guard: Region A=${guestAfterSync.nonTransparentPixels} px`
    );

    // 5. 驗證圖層權威新增同步（Guest 請求新增圖層 → Host 定序廣播 → 雙端圖層一致）
    const createdLayer = await guestInst.page.evaluate(async () => {
      return window.__atelierP2P.requestCreateLayer({
        name: 'P2P 好友線稿層',
        blendMode: 'normal',
        layerType: 'raster',
      });
    });
    assert.ok(createdLayer?.id, 'Guest createLayer request must return host-sequenced layer');
    await Promise.all([
      hostInst.page.waitForFunction(() => window.__debugPixi.layerManager.getLayers().length >= 2, null, { timeout: 10_000 }),
      guestInst.page.waitForFunction(() => window.__debugPixi.layerManager.getLayers().length >= 2, null, { timeout: 10_000 }),
    ]);
    const [hostLayersCount, guestLayersCount] = await Promise.all([
      hostInst.page.evaluate(() => window.__debugPixi.layerManager.getLayers().length),
      guestInst.page.evaluate(() => window.__debugPixi.layerManager.getLayers().length),
    ]);
    assert.equal(hostLayersCount, 2, `Host should have 2 layers after sync, got ${hostLayersCount}`);
    assert.equal(guestLayersCount, 2, `Guest should have 2 layers after sync, got ${guestLayersCount}`);
    console.log(`[Smoke] Host-authoritative layer add synced on both peers (${hostLayersCount} layers)`);

    // 6. 驗證雙方即時繪製雙向同步（Guest 畫 Region B → Host 收到；Host 畫 Region C → Guest 收到）
    await drawCanvasStroke(guestInst.page, 180, 480, 420);
    const hostGotRegionB = await waitForRegionPixels(hostInst.page, regionB, 40);

    await drawCanvasStroke(hostInst.page, 180, 500, 580);
    const guestGotRegionC = await waitForRegionPixels(guestInst.page, regionC, 40);
    console.log(
      `[Smoke] Bidirectional live strokes verified (Host got Guest Region B=${hostGotRegionB.nonTransparentPixels} px; Guest got Host Region C=${guestGotRegionC.nonTransparentPixels} px)`
    );

    // 7. 驗證零畫布流量信令統計
    const sigStats = sigServer.getStats();
    assert.ok(sigStats.totalMessages >= 2, 'Signaling server should relay handshake messages');
    assert.ok(sigStats.maxMessageBytes <= 32 * 1024, `Max signaling message must be <= 32 KB, got ${sigStats.maxMessageBytes}`);
    console.log(
      `[Smoke] Zero-canvas-traffic signaling verified: ${sigStats.totalMessages} text messages, max=${sigStats.maxMessageBytes} bytes`
    );

    // 8. 驗證房主離線 → 成員端自動保留本機畫布 ＋ 顯示一鍵另存 .lumina 橫幅
    await hostInst.page.evaluate(() => window.__atelierP2P.leaveRoom());
    await guestInst.page.getByTestId('p2p-host-left-banner').waitFor({ state: 'visible', timeout: 10_000 });
    const saveBtnVisible = await guestInst.page.getByTestId('p2p-host-left-save-btn').isVisible();
    assert.equal(saveBtnVisible, true, 'Guest must show one-click .lumina save button after host leaves');
    const guestPreservedA = await readRegionPixels(guestInst.page, regionA);
    const guestPreservedC = await readRegionPixels(guestInst.page, regionC);
    assert.equal(
      guestPreservedA.nonTransparentPixels,
      guestAfterSync.nonTransparentPixels,
      'Guest Region A pixels must remain 100% intact after host leaves'
    );
    assert.equal(
      guestPreservedC.nonTransparentPixels,
      guestGotRegionC.nonTransparentPixels,
      'Guest Region C pixels must remain 100% intact after host leaves'
    );
    console.log(
      `[Smoke] Host-left auto-preservation verified: banner & .lumina save CTA visible, Region A=${guestPreservedA.nonTransparentPixels} px / Region C=${guestPreservedC.nonTransparentPixels} px preserved intact`
    );

    // 9. Track B：完全關閉輕量信令伺服器，實測零外部伺服器離線 SDP 邀請碼／應答碼直連
    await sigServer.close();
    await guestInst.page.evaluate(() => window.__atelierP2P.dismissHostLeftBanner());

    const offerCode = await hostInst.page.evaluate(async () => {
      await window.__atelierP2P.createHostRoom({
        userId: 'host-offline-1',
        displayName: '離線房主',
        mode: 'offline',
      });
      const res = await window.__atelierP2P.createOfflineOfferForGuest('離線好友');
      return res.offerCode;
    });
    assert.ok(offerCode.startsWith('LD1O:'), 'Offline offer must start with LD1O:');

    const answerCode = await guestInst.page.evaluate(async (code) => {
      const res = await window.__atelierP2P.joinOfflineByOffer({
        offerCode: code,
        userId: 'guest-offline-2',
        displayName: '離線好友',
      });
      return res.answerCode;
    }, offerCode);
    assert.ok(answerCode.startsWith('LD1A:'), 'Offline answer must start with LD1A:');

    await hostInst.page.evaluate(async (code) => {
      await window.__atelierP2P.acceptOfflineAnswer(code);
    }, answerCode);

    await guestInst.page.waitForFunction(
      () =>
        window.__atelierP2P.getSnapshot().status === 'connected' &&
        window.__atelierP2P.getSnapshot().mode === 'offline' &&
        !window.__debugPixi.busyLock.isLocked(),
      null,
      { timeout: 25_000 }
    );
    console.log(
      `[Smoke] Zero-server offline SDP handshake verified (offer=${offerCode.length} chars, answer=${answerCode.length} chars, WebRTC DataChannel connected)`
    );

    await hostInst.page.evaluate(() => window.__atelierP2P.leaveRoom());

    assert.deepEqual(hostInst.consoleErrors, [], `Host console errors: ${hostInst.consoleErrors.join('\n')}`);
    assert.deepEqual(hostInst.pageErrors, [], `Host page errors: ${hostInst.pageErrors.join('\n')}`);
    assert.deepEqual(guestInst.consoleErrors, [], `Guest console errors: ${guestInst.consoleErrors.join('\n')}`);
    assert.deepEqual(guestInst.pageErrors, [], `Guest page errors: ${guestInst.pageErrors.join('\n')}`);

    console.log('--- ALL v1.5.7 PHASE 2.5 DUAL-ELECTRON P2P SMOKE CHECKS PASSED! ---');
  } catch (err) {
    if (hostInst && guestInst) {
      try {
        const [hSnap, gSnap, gBusy] = await Promise.all([
          hostInst.page.evaluate(() => window.__atelierP2P?.getSnapshot?.()),
          guestInst.page.evaluate(() => window.__atelierP2P?.getSnapshot?.()),
          guestInst.page.evaluate(() => window.__debugPixi?.busyLock?.getSnapshot?.()),
        ]);
        console.error('[Smoke Debug] Host snap:', JSON.stringify(hSnap));
        console.error('[Smoke Debug] Guest snap:', JSON.stringify(gSnap));
        console.error('[Smoke Debug] Guest busyLock:', JSON.stringify(gBusy));
        console.error('[Smoke Debug] Guest consoleErrors:', JSON.stringify(guestInst.consoleErrors));
        console.error('[Smoke Debug] Guest pageErrors:', JSON.stringify(guestInst.pageErrors));
        console.error('[Smoke Debug] Signaling stats:', JSON.stringify(sigServer.getStats()));
      } catch {}
    }
    throw err;
  } finally {
    if (hostInst) await closeElectron(hostInst.app, hostInst.page);
    if (guestInst) await closeElectron(guestInst.app, guestInst.page);
    await sigServer.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[Smoke FAILED]', err);
  process.exit(1);
});
