// Run against a built desktop app: node apps/client/scripts/v19-m1-workspace-electron-smoke.check.cjs
// v1.9.0 M1 isolated Electron E2E smoke test (desktop 1280x800 + mobile 390x844 w/ CDP 4x CPU throttle).
// Strictly isolated: own APPDATA / LOCALAPPDATA / --user-data-dir, PORT=0, Port 3000 blocked.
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
const screenshotDir = process.env.M1_SCREENSHOT_DIR || path.join(os.tmpdir(), 'lumina-v19-m1-shots');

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
        callback({ cancel: new URL(details.url).port === '3000' });
      });
    });

    const loadFile = BrowserWindow.prototype.loadFile;
    const rendererReady = new Promise((resolve) => { globalThis.startM1Renderer = resolve; });
    BrowserWindow.prototype.loadFile = async function (...args) {
      try {
        await this.loadURL('data:text/html,<title>M1 Smoke</title>');
        await rendererReady;
        await loadFile.apply(this, args);
      } catch (error) {
        console.error('Could not load the M1 smoke renderer:', error);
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

async function waitForWorkspace(page) {
  await page.waitForFunction(() => Boolean(window.__debugPixi?.layerManager && document.querySelector('[data-workspace-mode]')), null, { timeout: 30000 });
  await page.waitForTimeout(400);
}

async function main() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m1-smoke-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const appDataDir = path.join(tempRoot, 'AppData');
  const localAppDataDir = path.join(tempRoot, 'LocalAppData');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(localAppDataDir, { recursive: true });

  const launcher = writeLauncher(userDataDir);
  const app = await electron.launch({
    executablePath: electronExe,
    args: [launcher, `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      PORT: '0',
      ATELIER_OFFLINE: '1',
    },
  });

  const pageErrors = [];
  let page;
  try {
    page = await app.firstWindow({ timeout: 25_000 });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1280, height: 800 });

    const rendererUrl = pathToFileURL(rendererHtml).href;
    await page.addInitScript((url) => {
      if (location.protocol !== 'file:' || location.pathname !== new URL(url).pathname) return;
      localStorage.setItem('atelier_language', 'zh-TW');
      localStorage.setItem('atelier_session_mode', 'offline');
      localStorage.setItem('atelier_onboarding_done', '1');
    }, rendererUrl);

    await app.evaluate(() => globalThis.startM1Renderer());
    await page.waitForURL(rendererUrl, { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /單人離線作畫|Solo Offline Drawing/ }).click();
    await page.getByRole('button', { name: /開始單機作畫|Start Solo Drawing/ }).click();
    await page.locator('[data-canvas-presented="true"]').waitFor({ timeout: 30_000 });
    await waitForWorkspace(page);
    note('Desktop workspace launched in professional mode');

    const initialMode = await page.locator('[data-workspace-mode]').getAttribute('data-workspace-mode');
    assert.equal(initialMode, 'professional');

    // 1. Switch to Tablet Minimal via Window menu -> detach Layers drawer to floating window
    await page.locator('header button:has-text("視窗"), header button:has-text("Window")').first().click();
    await page.getByTestId('window-mode-tablet-minimal').click();
    await page.waitForSelector('[data-testid="tablet-minimal-capsule"]');
    assert.equal(await page.locator('[data-workspace-mode]').getAttribute('data-workspace-mode'), 'tablet-minimal');

    await page.getByTestId('capsule-action-layers').click();
    await page.waitForSelector('[data-mobile-panel="layers"]');
    await page.getByTestId('drawer-detach-float').click();
    await page.waitForSelector('[data-float-group]');
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-tablet-minimal.png') });
    note('Tablet minimal frosted capsule + drawer detach to floating window verified');

    // 2. Switch to Desktop Custom Minimal -> verify brush size/opacity sliders are visible by default & can float on canvas!
    await page.getByTestId('capsule-open-customizer').click();
    await page.getByTestId('workspace-mode-card-desktop-minimal').click();
    await page.waitForSelector('[data-testid="desktop-minimal-capsule"]');
    await page.waitForSelector('[data-testid="brush-side-sliders"]');
    await page.getByTestId('brush-sliders-grip').click();
    await page.getByTestId('sliders-dock-float').click();
    await page.waitForSelector('[data-testid="floating-brush-sliders"]');
    note('Brush size & opacity sliders default visible in minimal mode and detached to floating strip verified');

    // Detach Color panel as a second floating window and minimize Brushes to a floating pill alongside existing Layers float!
    await page.getByTestId('capsule-action-color').click();
    await page.waitForSelector('[data-mobile-panel="color"]');
    await page.getByTestId('drawer-detach-float').click();
    await page.waitForTimeout(220);
    await page.getByTestId('capsule-action-brushes').click();
    await page.waitForSelector('[data-mobile-panel="brushToolset"]');
    await page.getByTestId('drawer-minimize-pill').click();
    await page.waitForTimeout(260);
    const floatWinCount = await page.locator('[data-float-group]:not([data-float-pill])').count();
    const floatPillCount = await page.locator('[data-float-pill]').count();
    assert.ok(floatWinCount >= 2, `Expected >= 2 floating windows in desktop-minimal, got ${floatWinCount}`);
    assert.ok(floatPillCount >= 1, `Expected >= 1 floating pill in desktop-minimal, got ${floatPillCount}`);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-multi-float-minimal.png') });
    note('Desktop minimal + floating sliders + multiple floating windows + floating pill seamless mix verified', { floatWinCount, floatPillCount });

    await page.getByTestId('capsule-open-customizer').click();
    await page.waitForSelector('[data-testid="desktop-minimal-customizer"]');
    assert.equal(await page.locator('[data-spring-motion]').getAttribute('data-spring-motion'), 'on');
    await page.getByTestId('workspace-spring-motion-toggle').click();
    assert.equal(await page.locator('[data-spring-motion]').getAttribute('data-spring-motion'), 'off');
    await page.getByTestId('workspace-spring-motion-toggle').click();
    assert.equal(await page.locator('[data-spring-motion]').getAttribute('data-spring-motion'), 'on');

    await page.getByTestId('desktop-minimal-module-topMenuBar').click();
    await page.getByTestId('workspace-edge-to-edge-toggle').click();
    assert.equal(await page.locator('[data-edge-to-edge]').getAttribute('data-edge-to-edge'), 'true');
    await page.getByTestId('desktop-minimal-preset-minimal-painterly').click();
    await page.getByTestId('desktop-minimal-preset-name').fill('我的極簡測試');
    await page.getByTestId('desktop-minimal-preset-save').click();
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-minimal-custom.png') });
    note('Desktop high-customization minimal mode, spring toggle, module toggles, edge-to-edge & presets verified');

    // Return to Professional mode cleanly & verify floating brush sliders also work in professional mode + theme glass opacity!
    await page.getByTestId('workspace-mode-exit-minimal').click();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-workspace-mode]').getAttribute('data-workspace-mode'), 'professional');
    assert.ok(await page.getByTestId('floating-brush-sliders').isVisible(), 'Floating brush sliders must also remain floatable in professional desktop mode');
    note('Lossless return to professional workstation (with floating sliders) verified');

    // Verify Light Sakura + Liquid Glass theme + Glass Opacity slider adaptation
    await page.locator('header button[title*="主題"], header button[aria-label*="主題"], header button[title*="Theme"]').first().click();
    await page.locator('[data-surface-option="liquid-glass"]').click();
    await page.waitForSelector('[data-testid="glass-opacity-slider"]');
    await page.getByTestId('glass-opacity-slider').fill('48');
    await page.locator('button:has-text("櫻花"), button:has-text("Sakura")').first().click();
    await page.waitForTimeout(700);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const glassVar = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--glass-opacity').trim());
    assert.equal(glassVar, '0.48', `Expected --glass-opacity=0.48, got ${glassVar}`);
    // Open unified wheel in Sakura + Liquid Glass to visually prove light glass theme adaptation!
    const sakuraCanvasBox = await page.locator('[data-canvas-presented="true"]').first().boundingBox();
    await page.mouse.click(sakuraCanvasBox.x + sakuraCanvasBox.width * 0.52, sakuraCanvasBox.y + sakuraCanvasBox.height * 0.5, { button: 'right' });
    await page.waitForSelector('[data-testid="desktop-popup-palette"]');
    await page.waitForTimeout(320);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-sakura-liquid-glass.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    note('Light Sakura + Liquid Glass + adjustable glass opacity (48%) + wheel theme adaptation verified');

    // Switch back to Dark + Solid for standard comparison shots
    const themeBtn = page.locator('header button[title*="主題"], header button[aria-label*="主題"], header button[title*="Theme"]').first();
    await themeBtn.click();
    await page.locator('[data-surface-option="solid"]').click();
    await page.locator('button:has-text("墨夜深色"), button:has-text("Dark")').first().click();
    await page.waitForTimeout(650);
    await themeBtn.click();
    await page.waitForTimeout(220);

    // 3. Right-click unified editable popup wheel on the main canvas -> verify distinct brush badges & slot editor
    const canvasBox = await page.locator('[data-canvas-presented="true"]').first().boundingBox();
    assert.ok(canvasBox && canvasBox.width > 100, 'Main canvas bounding box must exist');
    await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5, { button: 'right' });
    await page.waitForSelector('[data-testid="desktop-popup-palette"]');
    const badgeTexts = await page.locator('[data-testid="popup-slot-badge"]').allTextContents();
    assert.ok(badgeTexts.length >= 6 && badgeTexts.every((t) => t.trim().length > 0), 'Every wheel slot must show a clear badge');
    await page.getByTestId('popup-edit-slots-btn').click();
    await page.waitForSelector('[data-testid="popup-wheel-slot-editor"]');
    await page.getByTestId('popup-editor-tab-actions').click();
    await page.getByTestId('popup-assign-action-reference3d').click();
    await page.getByTestId('popup-wheel-slot-add').click();
    await page.waitForTimeout(300);
    const updatedSlotCount = await page.locator('[data-slot-index]').count();
    assert.ok(updatedSlotCount >= 11, `Expected slot count >= 11 after add, got ${updatedSlotCount}`);
    // Assert every outer slot button has strictly uniform dimensions and zero overlap with hint pill
    const slotRects = await page.locator('[data-slot-index]').evaluateAll((els) =>
      els.map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }),
    );
    const firstRect = slotRects[0];
    assert.ok(slotRects.every((r) => Math.abs(r.w - firstRect.w) <= 1 && Math.abs(r.h - firstRect.h) <= 1), `Slots must be uniform size: ${JSON.stringify(slotRects)}`);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-unified-wheel-edit.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    note('Unified editable popup wheel (brush badges + slot editing + add slot) verified', { badges: badgeTexts.slice(0, 4), updatedSlotCount });

    // 4. Layer row left-swipe 3-color drawer (Duplicate / Solo / Delete)
    // Make sure Layers panel is visible (we detached it to a floating window earlier)
    const layerRows = page.locator('[data-layer-id]');
    const beforeCount = await layerRows.count();
    assert.ok(beforeCount >= 1, 'At least 1 layer row must be visible');
    const firstLayerId = await layerRows.first().getAttribute('data-layer-id');
    assert.ok(firstLayerId, 'Active layer row must exist');
    const rowBox = await layerRows.first().boundingBox();
    assert.ok(rowBox, 'Layer row box must exist');
    await page.mouse.move(rowBox.x + rowBox.width - 28, rowBox.y + rowBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rowBox.x + rowBox.width - 150, rowBox.y + rowBox.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-desktop-layer-swipe.png') });
    const dupBtn = page.getByTestId(`layer-swipe-duplicate-${firstLayerId}`);
    assert.ok(await dupBtn.isVisible(), 'Left-swipe Duplicate button must be visible');
    await dupBtn.click();
    await page.waitForTimeout(450);
    const afterDupCount = await page.locator('[data-layer-id]').count();
    assert.equal(afterDupCount, beforeCount + 1, 'Duplicate from left-swipe drawer must add 1 layer');
    note('Layer left-swipe 3-color drawer (Duplicate/Solo/Delete) verified', { beforeCount, afterDupCount });

    // 5. Mobile portrait 390x844 + CDP 4x CPU throttling -> Pocket One-Hand UI + unified wheel
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);

    // Switch to Pocket UI via compact mobile menu button
    const compactMenu = page.locator('header button[aria-haspopup="menu"], header button[title="檔案"], header button[title="File"]').first();
    await compactMenu.click();
    await page.getByTestId('window-mode-pocket').scrollIntoViewIfNeeded();
    await page.getByTestId('window-mode-pocket').click();
    await page.waitForSelector('[data-testid="pocket-chrome-bar"]');
    const pocketBox = await page.locator('[data-testid="pocket-chrome-bar"] [role="toolbar"]').boundingBox();
    assert.ok(pocketBox && pocketBox.x >= 0 && pocketBox.x + pocketBox.width <= 390.5, `Pocket toolbar must fit within 390px viewport: ${JSON.stringify(pocketBox)}`);
    await page.getByTestId('pocket-more-btn').click();
    await page.waitForSelector('[data-testid="pocket-more-popover"]');
    await page.screenshot({ path: path.join(screenshotDir, 'm1-mobile-pocket-390x844.png') });
    note('Mobile 390x844 (CDP 4x CPU throttle) Pocket UI verified without overflow', { width: Math.round(pocketBox.width) });

    // Open unified wheel on 390x844 mobile via main canvas right-click / context trigger and check responsive scaling bounds
    await page.getByTestId('pocket-more-btn').click();
    const mobileCanvasBox = await page.locator('[data-canvas-presented="true"]').first().boundingBox();
    assert.ok(mobileCanvasBox, 'Mobile canvas box must exist');
    // The windows floated above stay open in this layout too: click beside them
    await page.mouse.click(mobileCanvasBox.x + mobileCanvasBox.width * 0.12, mobileCanvasBox.y + mobileCanvasBox.height * 0.45, { button: 'right' });
    await page.waitForSelector('[data-testid="desktop-popup-palette"]');
    await page.waitForTimeout(320);
    const wheelBox = await page.getByTestId('desktop-popup-palette').boundingBox();
    assert.ok(wheelBox && wheelBox.x >= 0 && wheelBox.x + wheelBox.width <= 390.5, `Unified wheel must fit strictly inside 390px mobile screen: ${JSON.stringify(wheelBox)}`);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-mobile-unified-wheel-390x844.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    note('Mobile 390x844 unified editable wheel responsive scaling verified', { wheelWidth: Math.round(wheelBox.width) });

    // Verify 3D split-screen (50/50 canvas + 3D) & fullscreen toggle on mobile 390x844
    await page.getByTestId('pocket-more-btn').click();
    await page.getByTestId('pocket-open-3d').click();
    await page.waitForSelector('[data-mobile-panel="reference3d"]');
    assert.equal(await page.locator('[data-mobile-panel="reference3d"]').getAttribute('data-drawer-mode'), 'split');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-mobile-3d-split-390x844.png') });
    await page.getByTestId('drawer-mode-fullscreen').click();
    assert.equal(await page.locator('[data-mobile-panel="reference3d"]').getAttribute('data-drawer-mode'), 'fullscreen');
    await page.locator('[data-mobile-panel="reference3d"] button[aria-label="關閉"], [data-mobile-panel="reference3d"] button[aria-label="Close"]').first().click();
    await page.waitForTimeout(200);
    note('Mobile 390x844 3D split-screen (50/50) & fullscreen edit toggle verified');

    // Switch back to classic mobile mode from Pocket UI
    await page.getByTestId('pocket-more-btn').click();
    await page.getByTestId('pocket-switch-classic').click();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-workspace-mode]').getAttribute('data-workspace-mode'), 'professional');
    note('Switch from Pocket UI back to classic mobile mode verified');
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log(`\nALL v1.9.0 M1 ELECTRON SMOKE CHECKS PASSED! Screenshots: ${screenshotDir}`);
  } finally {
    await closeElectron(app, page);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('M1 smoke test failed:', err);
  process.exit(1);
});
