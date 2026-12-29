import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell } from 'electron';

const hasDiagnosticFlag = (cliFlag: string, envKey: string) =>
  process.argv.includes(cliFlag) || process.env[envKey] === '1';

if (process.platform === 'win32') {
  // Multi-monitor mixed-Hz / DPI Windows setups suffer periodic UI and window-drag stalls from native HWND occlusion walks.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  // The DirectComposition swap chain paces frames to the primary display's vsync. On a window that sits on a
  // slower secondary monitor (e.g. 200 Hz primary, 60 Hz secondary) the extra frames queue up and strokes trail
  // the pen by ~100 ms. A plain DXGI swap chain follows the window's own monitor. `--atelier-dcomp` restores it.
  if (!hasDiagnosticFlag('--atelier-dcomp', 'ATELIER_DCOMP')) {
    app.commandLine.appendSwitch('disable-direct-composition');
  }
  // Opt-in A/B diagnostic overrides for hardware-specific DWM/GPU isolation without affecting default builds.
  if (hasDiagnosticFlag('--atelier-no-dcomp-overlays', 'ATELIER_NO_DCOMP_OVERLAYS')) {
    app.commandLine.appendSwitch('disable-direct-composition-video-overlays');
  }
  if (hasDiagnosticFlag('--atelier-angle-gl', 'ATELIER_ANGLE_GL')) {
    app.commandLine.appendSwitch('use-angle', 'gl');
  }
}
import { connectWinTab } from './winTab';
import { PluginV3BridgeManager, type BridgeInvokeRequest } from './pluginV3Bridge';
import { LocalMcpServer } from './mcpServer';
import { LanSignalingService, type LanSignalingRoomMeta } from './lanSignaling';
import { CloudSyncElectronService, type WebDavConfig } from './cloudSync';
import {
  abortAllFfmpegSessions,
  abortFfmpegSession,
  finishFfmpegSession,
  probeSystemFfmpeg,
  startFfmpegSession,
  writeFfmpegFrame,
  type FfmpegIntermediateFormat,
} from './ffmpegBridge';
import { AUTOSAVE_KEEP, autoSaveProjectStem, autoSaveStem, nextAutoSaveName, parseAutoSaveName, planAutoSavePrune, sortAutoSaveVersions } from './autosaveVersions';
import { addAuthorizedProjectPath, getAuthorizedProjectPathKey, normalizeProjectPathKey, parseAuthorizedProjectPaths } from './projectPathAuthorization';
import { clipVideoCandidates, clipVideoMime, MAX_CLIP_VIDEO_BYTES } from './clipLinkedVideo';
import { nextIncrementalName } from './incrementalSave';
import {
  checkShotFolderTarget,
  isShotFolderProjectPath,
  otherShotFolderLock,
  readShotFolderDigests,
  releaseShotFolderLock,
  writeShotFolder,
  writeShotFolderLock,
  zipShotFolder,
  listShotFolderFiles,
  SHOT_FOLDER_JSON,
  type ShotFolderWrite,
} from './shotFolder';
import {
  readLuminaNative,
  writeLuminaZipNative,
  type NativeLuminaExtraEntry,
  type NativeLuminaSaveLayer,
  type NativeLuminaSaveResult,
  type NativeParsedLumina,
} from './luminaZipNative';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { ChildProcess, execFile, fork, spawn } from 'node:child_process';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/** Why a tunnel did not start, so the app can say what to do instead of a generic failure */
type TunnelFailureReason = 'server' | 'missing' | 'blocked' | 'exited' | 'timeout' | 'rateLimited';
type TunnelStartResult = { success: boolean; url?: string; error?: string; reason?: TunnelFailureReason };

let mainWindow: BrowserWindow | null = null;
const panelPopoutWindows = new Set<BrowserWindow>();
const titleBarHeight = 28;
let titleBarTheme = { color: '#0d0e12', symbolColor: '#eceef2' };
const useNativeFrame = process.platform === 'win32' && hasDiagnosticFlag('--atelier-native-frame', 'ATELIER_NATIVE_FRAME');
const useTitleBarOverlay = (process.platform === 'win32' || process.platform === 'linux') && !useNativeFrame;
let wasMaximizedBeforeFullscreen = false;
let serverProcess: ChildProcess | null = null;
let isServerRunning = false;
let serverStart: Promise<boolean> | null = null;
let tunnelProcess: ChildProcess | null = null;
let tunnelUrl: string | null = null;
let tunnelStart: Promise<TunnelStartResult> | null = null;
let pendingLuminaPath: string | null = null;
const SERVER_PORT = 3000;
let authorizedProjectPaths = new Set<string>();

function getProjectPathAuthorizationFile(): string {
  return path.join(app.getPath('userData'), 'authorized-project-paths.json');
}

function registerAuthorizedProjectPath(filePath: string | null | undefined): void {
  const updated = addAuthorizedProjectPath(authorizedProjectPaths, filePath);
  if (!updated) return;
  authorizedProjectPaths = updated;

  let tmpPath: string | undefined;
  try {
    const targetPath = getProjectPathAuthorizationFile();
    tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify([...updated]), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmpPath, targetPath);
  } catch {
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Keep the in-memory authorization if persistence fails.
      }
    }
  }
}

function isAuthorizedProjectPath(filePath: string | null | undefined): filePath is string {
  const key = getAuthorizedProjectPathKey(filePath);
  return key !== undefined && authorizedProjectPaths.has(key);
}

function extractLuminaPathFromArgs(args: string[]): string | null {
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue;
    // 動畫專案資料夾: the folder itself or its project.json
    try {
      const stat = fs.statSync(arg);
      const projectJson = stat.isDirectory() ? path.join(arg, SHOT_FOLDER_JSON) : arg;
      if (isShotFolderProjectPath(projectJson) && fs.existsSync(projectJson)) return path.resolve(projectJson);
    } catch {
      // not a path
    }
    if (/\.(luminaproj|lumina|psd|kra|clip|svg|ora|procreate)$/i.test(arg) && fs.existsSync(arg)) {
      return path.resolve(arg);
    }
  }
  return null;
}

pendingLuminaPath = extractLuminaPathFromArgs(process.argv.slice(1));

/**
 * Atomically writes binary data to targetPath via a temporary `.tmp` file + fsync + rename.
 */
type ProjectSaveFormat = 'lumina' | 'luminaproj' | 'psd' | 'ora';

async function writeProjectAtomically(targetPath: string, data: Uint8Array, format: ProjectSaveFormat): Promise<void> {
  // Lumina and OpenRaster both start with a ZIP local file header.
  const signature = format === 'psd' ? [0x38, 0x42, 0x50, 0x53] : [0x50, 0x4b, 0x03, 0x04];
  if (!data || !signature.every((byte, index) => data[index] === byte)) {
    throw new Error(`Invalid .${format} file header`);
  }
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(tmpPath, 'w');
    await handle.writeFile(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(tmpPath, targetPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Enumerates all local IPv4 network addresses (Wi-Fi, LAN, Tailscale)
 */
function getLocalNetworkAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses: Array<{ name: string; address: string; type: 'lan' | 'tailscale' | 'local' }> = [];

  addresses.push({ name: 'Localhost', address: '127.0.0.1', type: 'local' });

  for (const [name, netList] of Object.entries(interfaces)) {
    if (!netList) continue;
    for (const net of netList) {
      // 169.254.x.x is a self-assigned link-local address nobody else can reach.
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        if (net.address.startsWith('100.')) {
          addresses.push({ name: `${name} (Tailscale)`, address: net.address, type: 'tailscale' });
        } else {
          addresses.push({ name, address: net.address, type: 'lan' });
        }
      }
    }
  }

  return addresses;
}

/**
 * Checks if the server is responsive on port 3000
 */
function checkServerHealth(port: number = SERVER_PORT): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function resolveServerScript(): string | null {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'server/dist/server.js') : '',
    path.resolve(__dirname, '../../../apps/server/dist/server.js'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Starts the embedded Fastify server if available
 */
function startLocalServer(): Promise<boolean> {
  return (serverStart ??= ensureLocalServer().finally(() => { serverStart = null; }));
}

async function ensureLocalServer(): Promise<boolean> {
  const alreadyRunning = await checkServerHealth(SERVER_PORT);
  if (alreadyRunning) {
    isServerRunning = true;
    return true;
  }

  const serverScript = resolveServerScript();
  if (!serverScript) {
    return false;
  }

  try {
    const serverRoot = path.dirname(path.dirname(serverScript));
    const dataDir = app.isPackaged
      ? path.join(app.getPath('userData'), 'data')
      : path.resolve(serverRoot, 'data');
    const clientDistPath = path.join(__dirname, '../dist');

    serverProcess = fork(serverScript, [], {
      cwd: serverRoot,
      env: {
        ...process.env,
        PORT: String(SERVER_PORT),
        HOST: '0.0.0.0',
        DATA_DIR: dataDir,
        CLIENT_DIST_PATH: clientDistPath,
      },
      silent: false,
    });

    serverProcess.on('exit', () => {
      isServerRunning = false;
      serverProcess = null;
    });

    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const healthy = await checkServerHealth(SERVER_PORT);
      if (healthy) {
        isServerRunning = true;
        return true;
      }
    }

    return false;
  } catch (err) {
    console.warn('[Electron Main] Local server not started (solo offline mode ready):', err);
    return false;
  }
}

/**
 * Stops the local server
 */
function stopLocalServer(): boolean {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
    isServerRunning = false;
    return true;
  }
  isServerRunning = false;
  return true;
}

/**
 * Starts Cloudflare Tunnel for public internet pairing
 */
function startCloudflareTunnel(): Promise<TunnelStartResult> {
  if (tunnelUrl) return Promise.resolve({ success: true, url: tunnelUrl });
  return (tunnelStart ??= (async () => {
    if (!(await startLocalServer())) return { success: false, reason: 'server' as const };
    const result = await launchCloudflareTunnel();
    if (!result.success) console.warn('[Tunnel] cloudflared did not start:', result.reason, result.error ?? '');
    return result;
  })().finally(() => { tunnelStart = null; }));
}

function publishTunnelStatus() {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('atelier:tunnel-status', tunnelUrl);
  }
}

function launchCloudflareTunnel(): Promise<TunnelStartResult> {
  return new Promise((resolve) => {
    try {
      const isWindows = process.platform === 'win32';
      const tunnelBinary = isWindows ? 'cloudflared.exe' : 'cloudflared';
      const packagedCloudflared = process.resourcesPath
        ? path.join(process.resourcesPath, tunnelBinary)
        : '';
      const rootCloudflared = path.resolve(__dirname, '../../../cloudflared.exe');
      const cwdCloudflared = path.resolve(process.cwd(), 'cloudflared.exe');
      const cmd = (packagedCloudflared && fs.existsSync(packagedCloudflared))
        ? packagedCloudflared
        : (isWindows && fs.existsSync(rootCloudflared))
        ? rootCloudflared
        : (isWindows && fs.existsSync(cwdCloudflared))
        ? cwdCloudflared
        : isWindows
        ? 'cloudflared.exe'
        : 'cloudflared';

      const proc = spawn(cmd, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${SERVER_PORT}`], {
        windowsHide: true,
      });

      tunnelProcess = proc;
      let announcedUrl: string | undefined;
      let connected = false;
      let lastError: string | undefined;
      let rateLimited = false;
      // A slow or filtered network can take a while to register the first connection
      const timer = setTimeout(() => {
        stopCloudflareTunnel();
        resolve({ success: false, reason: rateLimited ? 'rateLimited' : 'timeout', error: lastError });
      }, 45000);

      const handleOutput = (line: string) => {
        if (tunnelProcess !== proc || tunnelUrl) return;
        if (/\b(ERR|FTL)\b/.test(line)) lastError = line.replace(/^\S+\s+(ERR|FTL)\s+/, '').slice(0, 300);
        rateLimited ||= /\b429\b|Too Many Requests/i.test(line);
        announcedUrl ??= line.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/)?.[0];
        connected ||= line.includes('Registered tunnel connection');
        if (announcedUrl && connected) {
          clearTimeout(timer);
          tunnelUrl = announcedUrl;
          publishTunnelStatus();
          resolve({ success: true, url: tunnelUrl });
        }
      };

      for (const input of [proc.stdout, proc.stderr]) {
        createInterface({ input }).on('line', handleOutput);
      }
      const handleStop = (error?: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (tunnelProcess === proc) {
          tunnelProcess = null;
          tunnelUrl = null;
          publishTunnelStatus();
        }
        if (error) {
          // Not found, or kept from running by antivirus / Smart App Control
          resolve({ success: false, reason: error.code === 'ENOENT' ? 'missing' : 'blocked', error: error.message });
        } else resolve({ success: false, reason: rateLimited ? 'rateLimited' : 'exited', error: lastError });
      };
      proc.once('error', (error) => handleStop(error));
      proc.once('close', () => handleStop());
    } catch (error) {
      resolve({ success: false, reason: 'blocked', error: error instanceof Error ? error.message : undefined });
    }
  });
}

/**
 * Stops Cloudflare Tunnel
 */
function stopCloudflareTunnel(): boolean {
  if (tunnelProcess) {
    if (!tunnelProcess.kill()) return false;
    tunnelProcess = null;
    tunnelUrl = null;
    publishTunnelStatus();
  }
  return true;
}

function publishFullscreenStatus(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('atelier:fullscreen-changed', mainWindow.isFullScreen());
  }
}

function setMainWindowFullscreen(next: boolean): boolean {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return false;

  const current = window.isFullScreen();
  if (next === current) {
    publishFullscreenStatus();
    return current;
  }

  if (next) {
    wasMaximizedBeforeFullscreen = window.isMaximized();
    if (process.platform !== 'darwin') window.setMenuBarVisibility(false);
    window.setFullScreen(true);
  } else {
    window.setFullScreen(false);
    if (wasMaximizedBeforeFullscreen && !window.isMaximized()) window.maximize();
    wasMaximizedBeforeFullscreen = false;
  }

  return window.isFullScreen();
}

function toggleMainWindowFullscreen(): boolean {
  return setMainWindowFullscreen(!mainWindow?.isFullScreen());
}

function attachFullscreenHotkey(wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F11' || input.code === 'F11') && !input.isAutoRepeat &&
      !input.control && !input.alt && !input.meta && !input.shift) {
      event.preventDefault();
      toggleMainWindowFullscreen();
    }
  });
}

function themedWindowFrame(): Pick<Electron.BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay'> {
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset' };
  if (!useTitleBarOverlay) return {};
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...titleBarTheme, height: titleBarHeight },
  };
}

function createWindow() {
  const packagedIcon = process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '';
  const devIcon = path.join(__dirname, '../resources/icon.ico');
  const iconPath = packagedIcon && fs.existsSync(packagedIcon) ? packagedIcon : devIcon;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: titleBarTheme.color,
    autoHideMenuBar: true,
    ...themedWindowFrame(),
    title: 'Lumina Drift 流光 — 專業電繪與即時協同畫室',
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  if (process.platform === 'win32' && app.isPackaged) {
    // Pin the taskbar button to this exe's icon, even if Windows cached another icon for the id
    mainWindow.setAppDetails({
      appId: APP_USER_MODEL_ID, appIconPath: process.execPath, appIconIndex: 0,
      relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: 'Lumina Drift Paint',
    });
  }
  attachFullscreenHotkey(mainWindow.webContents);
  mainWindow.on('enter-full-screen', publishFullscreenStatus);
  mainWindow.on('leave-full-screen', publishFullscreenStatus);

  if (!hasDiagnosticFlag('--atelier-no-wintab', 'ATELIER_NO_WINTAB')) {
    connectWinTab(mainWindow);
  }
  // 獨立視窗: a panel pulled out of the app opens as a same-origin about:blank window the renderer
  // fills itself (the panel is portalled into it). It stays above the app window and closes with it.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && /^atelier-panel-[A-Za-z0-9]+$/.test(frameName) && mainWindow) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: mainWindow,
          // width / height mean the client area, as in a browser, so a remembered size comes back exactly
          useContentSize: true,
          autoHideMenuBar: true,
          backgroundColor: titleBarTheme.color,
          ...themedWindowFrame(),
          minWidth: 200,
          minHeight: 140,
          minimizable: false,
          fullscreenable: false,
          ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
          webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
        },
      };
    }
    if (url.startsWith('http:') || url.startsWith('https:')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-create-window', (child, details) => {
    if (!/^atelier-panel-[A-Za-z0-9]+$/.test(details.frameName)) return;
    panelPopoutWindows.add(child);
    child.once('closed', () => { panelPopoutWindows.delete(child); });
    attachFullscreenHotkey(child.webContents);
    child.setMenu(null);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    // Released over a dock in the app, the renderer puts the panel back
    child.on('moved', () => {
      if (child.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('atelier:popout-moved', { name: details.frameName, bounds: child.getBounds() });
    });
  });

  const builtIndex = path.join(__dirname, '../dist/index.html');
  const hasBuiltIndex = fs.existsSync(builtIndex);
  const builtIndexKey = normalizeProjectPathKey(builtIndex);
  const devServerUrl = process.env.VITE_DEV_SERVER_URL || (hasBuiltIndex ? undefined : 'http://localhost:5173');
  const devServerOrigin = devServerUrl ? URL.parse(devServerUrl)?.origin : undefined;
  const guardNavigation = (event: Electron.Event<{ url: string }>) => {
    const target = URL.parse(event.url);
    if (hasBuiltIndex && target?.protocol === 'file:') {
      try {
        if (normalizeProjectPathKey(fileURLToPath(target)) === builtIndexKey) return;
      } catch {
        // Invalid file paths are blocked below.
      }
    }

    const isWebUrl = target?.protocol === 'http:' || target?.protocol === 'https:';
    if (isWebUrl && target.origin === devServerOrigin) return;
    event.preventDefault();
    if (isWebUrl) void shell.openExternal(event.url);
  };
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame) guardNavigation(event);
  });

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(builtIndex);
  }

  const window = mainWindow;
  let preparingClose = false;
  let readyToClose = false;
  window.on('close', (event) => {
    if (readyToClose || window.webContents.isLoadingMainFrame() || window.webContents.isCrashed()) return;
    event.preventDefault();
    if (preparingClose) return;
    preparingClose = true;
    window.webContents.send('lumina:prepare-close');
  });
  window.webContents.ipc.on(
    'lumina:close-ready',
    async (_event, payload?: string | { action?: 'close' | 'cancel'; error?: string }) => {
      if (!preparingClose || window.isDestroyed()) return;
      if (payload && typeof payload === 'object' && payload.action === 'cancel') {
        preparingClose = false;
        return;
      }
      const error = typeof payload === 'string' ? payload : payload?.error;
      if (error) {
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning',
          message: '關閉前的儲存尚未完成',
          detail: error,
          buttons: ['返回畫布', '仍要關閉'],
          defaultId: 0,
          cancelId: 0,
        });
        preparingClose = false;
        if (response === 0 || window.isDestroyed()) return;
      }
      readyToClose = true;
      // Settings kept in localStorage (brush, size, stabilizer...) are written to disk lazily: flush them before the window goes
      flushWebStorage(window);
      window.close();
    }
  );

  // A crashed page leaves an empty window. Every stroke is already stored, so load it again; give up
  // when it keeps crashing, or a project that breaks the page would loop forever.
  const crashes: number[] = [];
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || readyToClose || window.isDestroyed()) return;
    console.error('[Window] Page process gone:', details.reason, details.exitCode);
    preparingClose = false;
    const now = Date.now();
    while (crashes.length && now - crashes[0] > 60_000) crashes.shift();
    crashes.push(now);
    if (crashes.length <= 2) {
      window.webContents.reload();
      return;
    }
    void dialog.showMessageBox(window, {
      type: 'warning',
      message: '畫面連續當掉',
      detail: '畫作都已存在這台裝置。可以再試一次，或先關閉程式。',
      buttons: ['再試一次', '關閉程式'],
      defaultId: 0,
      cancelId: 1,
    }).then(({ response }) => {
      if (window.isDestroyed()) return;
      if (response === 0) window.webContents.reload();
      else window.destroy();
    });
  });

  window.on('closed', () => {
    mainWindow = null;
  });
}

// Windows only shows system notifications (update notices) for an app with a matching AppUserModelID
// Unpackaged runs (dev, tests) launch electron.exe; sharing the release id would make the taskbar remember
// electron.exe's atom icon for the installed app, so they get their own id.
const APP_USER_MODEL_ID = app.isPackaged ? 'com.luminadrift.paint' : 'com.luminadrift.paint.dev';
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);

// Single-instance lock & second-instance file association open handler
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', async (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const luminaFile = extractLuminaPathFromArgs(commandLine.slice(1));
      if (luminaFile) {
        registerAuthorizedProjectPath(luminaFile);
        try {
          if (/\.lumina$/i.test(luminaFile)) {
            const parsedLumina = await readLuminaNative(luminaFile).catch(() => null);
            if (parsedLumina) {
              mainWindow.webContents.send('lumina:open-file-event', { filePath: luminaFile, parsedLumina });
              return;
            }
          }
          if (isShotFolderProjectPath(luminaFile)) {
            mainWindow.webContents.send('lumina:open-file-event', { filePath: luminaFile, data: await zipShotFolder(path.dirname(luminaFile)) });
            return;
          }
          const buf = await fs.promises.readFile(luminaFile);
          mainWindow.webContents.send('lumina:open-file-event', {
            filePath: luminaFile,
            data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          });
        } catch (err) {
          console.error('[Electron Main] Failed to read second-instance project file:', err);
        }
      }
    }
  });
}

const FONT_SCAN_TIMEOUT = 5000;
const FONT_CACHE_TTL = 30_000;

function runFontCommand(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: FONT_SCAN_TIMEOUT, windowsHide: true }, (error, stdout) => {
      resolve(error ? '' : stdout);
    });
  });
}

async function readMacFontDirectory(directory: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const entries = await Promise.race([
      fs.promises.readdir(directory, { recursive: true, withFileTypes: true }),
      new Promise<fs.Dirent[]>((resolve) => { timer = setTimeout(() => resolve([]), FONT_SCAN_TIMEOUT); }),
    ]);
    return entries.filter((entry) => entry.isFile() && /\.(ttf|otf|ttc|dfont)$/i.test(entry.name))
      .flatMap(({ name }) => {
        const base = name.replace(/\.[^.]+$/, '');
        if (base === 'PingFang') return ['PingFang TC', 'PingFang SC', 'PingFang HK'];
        return base
          .replace(/[-_](?:regular|bolditalic|bold|semibold|medium|italic|oblique|light|black|thin)$/i, '')
          .replace(/[_-]/g, ' ')
          .replace(/([a-z])([A-Z])/g, '$1 $2');
      });
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function scanDesktopFonts(): Promise<string[]> {
  switch (process.platform) {
    case 'win32': {
      const keys = ['HKLM', 'HKCU'].map((hive) => hive + '\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts');
      const results = await Promise.all(keys.map((key) => runFontCommand('reg', ['query', key])));
      const names = results.flatMap((stdout) => stdout.split(/\r?\n/).flatMap((line) => {
        const name = /^\s+(.+?)\s{2,}REG_\w+\s{2,}/i.exec(line)?.[1];
        return name?.split('&').map((family) => family.trim()
          .replace(/(?:\s*\((?:TrueType|OpenType|All res|Type 1|Raster|VGA res)\))+$/i, '').trim()) ?? [];
      }));
      const registered = new Set(names.map((name) => name.toLowerCase()));
      return names.filter((name) => {
        const base = name.replace(/\b(?:bold italic|bold|italic|oblique)$/i, '').trimEnd();
        return base === name || !registered.has(base.toLowerCase());
      });
    }
    case 'darwin': {
      const directories = ['/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts')];
      return (await Promise.all(directories.map(readMacFontDirectory))).flat();
    }
    case 'linux':
      return (await runFontCommand('fc-list', [':', 'family'])).split(/[,\r\n]+/);
    default:
      return [];
  }
}

let desktopFontCache: { families: string[]; expiresAt: number } | undefined;
let desktopFontScan: Promise<string[]> | undefined;

// IPC Handlers
ipcMain.handle('atelier:show-update-notification', (event, payload: unknown): boolean => {
  if (!isAuthorizedMainSender(event) || !Notification.isSupported()) return false;
  if (!payload || typeof payload !== 'object') return false;
  const { title, body, releaseUrl } = payload as { title?: unknown; body?: unknown; releaseUrl?: unknown };
  if (typeof title !== 'string' || typeof body !== 'string' ||
      typeof releaseUrl !== 'string' || !releaseUrl.startsWith('https://github.com/')) {
    return false;
  }

  // The in-app banner covers a focused window; the system notice is only for a window in the background
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()) {
    return false;
  }

  const notification = new Notification({ title, body });
  notification.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
  notification.show();
  return true;
});

ipcMain.handle('fonts:listLocal', (event, force?: unknown) => {
  if (!isAuthorizedMainSender(event)) return [];
  if (desktopFontScan) return desktopFontScan;
  if (force !== true && desktopFontCache && desktopFontCache.expiresAt > Date.now()) return desktopFontCache.families;
  desktopFontScan = scanDesktopFonts().catch(() => []).then((names) => {
    const unique = new Map<string, string>();
    for (const raw of names) {
      const family = raw.trim();
      if (family && !unique.has(family.toLowerCase())) unique.set(family.toLowerCase(), family);
    }
    const families = [...unique.values()].sort((a, b) => a.localeCompare(b));
    desktopFontCache = { families, expiresAt: Date.now() + FONT_CACHE_TTL };
    return families;
  }).finally(() => { desktopFontScan = undefined; });
  return desktopFontScan;
});

const cloudSyncService = new CloudSyncElectronService(app.getPath('userData'), safeStorage);
ipcMain.handle('atelier:cloud-sync-folder-pick', async (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled || !result.filePaths[0]) return null;
  return cloudSyncService.setFolderPath(result.filePaths[0]);
});
ipcMain.handle('atelier:cloud-sync-folder-status', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.getFolderStatus();
});
ipcMain.handle('atelier:cloud-sync-folder-clear', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.clearFolder();
});
ipcMain.handle('atelier:cloud-sync-folder-test', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.testFolder();
});
ipcMain.handle('atelier:cloud-sync-folder-list', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.listFolderFiles();
});
ipcMain.handle('atelier:cloud-sync-folder-read', (event, name: string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.readFolderFile(name);
});
ipcMain.handle('atelier:cloud-sync-folder-write', (event, name: string, data: Uint8Array | string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.writeFolderFile(name, data);
});
ipcMain.handle('atelier:cloud-sync-folder-remove', (event, name: string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.deleteFolderFile(name);
});
ipcMain.handle('atelier:cloud-sync-webdav-get-config', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.getWebDavConfig();
});
ipcMain.handle('atelier:cloud-sync-webdav-save-config', (event, config: WebDavConfig) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.saveWebDavConfig(config);
});
ipcMain.handle('atelier:cloud-sync-webdav-clear-config', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.clearWebDavConfig();
});
ipcMain.handle('atelier:cloud-sync-webdav-test', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.testWebDav();
});
ipcMain.handle('atelier:cloud-sync-webdav-list', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.listWebDav();
});
ipcMain.handle('atelier:cloud-sync-webdav-download', (event, name: string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.downloadWebDav(name);
});
ipcMain.handle('atelier:cloud-sync-webdav-upload', (event, name: string, data: Uint8Array | string, contentType?: string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.uploadWebDav(name, data, contentType);
});
ipcMain.handle('atelier:cloud-sync-webdav-remove', (event, name: string) => {
  if (!isAuthorizedMainSender(event)) return null;
  return cloudSyncService.deleteWebDav(name);
});

const lanSignaling = new LanSignalingService();
ipcMain.handle('atelier:lan-signaling-start', (event, meta: LanSignalingRoomMeta) => {
  if (!isAuthorizedMainSender(event)) return null;
  return lanSignaling.start(meta);
});
ipcMain.handle('atelier:lan-signaling-update', (event, meta: Partial<LanSignalingRoomMeta>) => {
  if (!isAuthorizedMainSender(event)) return null;
  return lanSignaling.updateRoom(meta);
});
ipcMain.handle('atelier:lan-signaling-stop', (event) => {
  if (!isAuthorizedMainSender(event)) return;
  return lanSignaling.stop();
});
ipcMain.handle('atelier:lan-signaling-status', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return lanSignaling.getStatus();
});
ipcMain.handle('atelier:lan-signaling-discover', (event, timeoutMs?: number) => {
  if (!isAuthorizedMainSender(event)) return [];
  return lanSignaling.discover(timeoutMs);
});

ipcMain.handle('atelier:get-server-status', async (event) => {
  if (!isAuthorizedMainSender(event)) return { isRunning: false, port: SERVER_PORT, addresses: [] };
  const healthy = await checkServerHealth(SERVER_PORT);
  return {
    isRunning: healthy || isServerRunning,
    port: SERVER_PORT,
    addresses: getLocalNetworkAddresses(),
  };
});

ipcMain.handle('atelier:start-server', async (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return await startLocalServer();
});

ipcMain.handle('atelier:stop-server', async (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return stopLocalServer();
});

ipcMain.handle('atelier:get-network-ips', (event) => {
  if (!isAuthorizedMainSender(event)) return [];
  return getLocalNetworkAddresses();
});

ipcMain.handle('atelier:start-tunnel', async (event) => {
  if (!isAuthorizedMainSender(event)) return { success: false };
  return startCloudflareTunnel();
});

ipcMain.handle('atelier:stop-tunnel', (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return stopCloudflareTunnel();
});

ipcMain.handle('atelier:get-tunnel-status', (event) => {
  if (!isAuthorizedMainSender(event)) return { isRunning: false, url: null };
  return {
    isRunning: Boolean(tunnelProcess && tunnelUrl),
    url: tunnelUrl,
  };
});

ipcMain.handle('atelier:window-get-fullscreen', (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen());
});

ipcMain.handle('atelier:window-set-fullscreen', (event, next: boolean) => {
  if (!isAuthorizedMainSender(event)) return false;
  return setMainWindowFullscreen(Boolean(next));
});

ipcMain.handle('atelier:window-toggle-fullscreen', (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return toggleMainWindowFullscreen();
});

ipcMain.handle(
  'atelier:set-titlebar-theme',
  (event, payload: { color: string; symbolColor: string; backgroundColor?: string }) => {
    if (!isAuthorizedMainSender(event) || !mainWindow) return;
    const color = payload?.color;
    const symbolColor = payload?.symbolColor;
    if (color && symbolColor) titleBarTheme = { color, symbolColor };
    for (const win of [mainWindow, ...panelPopoutWindows]) {
      if (win.isDestroyed() || (win !== mainWindow && win.getParentWindow() !== mainWindow)) continue;
      const backgroundColor = win === mainWindow ? payload?.backgroundColor || color : color;
      try {
        if (backgroundColor) win.setBackgroundColor(backgroundColor);
        if (useTitleBarOverlay && color && symbolColor) {
          win.setTitleBarOverlay({ color, symbolColor, height: titleBarHeight });
        }
      } catch {
        // Ignored on platforms where overlay isn't supported
      }
    }
  }
);

// 透明 PNG 剪貼簿: the PNG bytes become a nativeImage, so Discord / Photoshop paste it with its alpha
ipcMain.handle('atelier:clipboard-write-png', async (event, data: unknown) => {
  if (!isAuthorizedMainSender(event)) return false;
  if (!(data instanceof Uint8Array) || data.byteLength < 8 || data.byteLength > 64 * 1024 * 1024) return false;
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  // PNG signature only: nothing else is decoded here
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return false;
  try {
    // nativeImage decodes it first: only a real image reaches the clipboard
    const image = nativeImage.createFromBuffer(buf);
    if (image.isEmpty()) return false;
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })]);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('lumina:storage-directory', (event) => {
  if (!isAuthorizedMainSender(event)) return '';
  return path.join(app.getPath('sessionData'), 'IndexedDB');
});

function getDefaultAutoSaveDirectory(): string {
  try {
    const docs = app.getPath('documents');
    if (docs) return path.join(docs, 'Lumina Drift', 'AutoSave');
  } catch {
    // Fall back to userData below
  }
  return path.join(app.getPath('userData'), 'AutoSave');
}

function resolveAutoSaveDirectory(rawDir?: unknown): string {
  if (typeof rawDir === 'string' && rawDir.trim()) {
    const trimmed = rawDir.trim();
    if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  }
  return getDefaultAutoSaveDirectory();
}

ipcMain.handle('atelier:autosave-get-default-dir', (event) => {
  if (!isAuthorizedMainSender(event)) return '';
  return getDefaultAutoSaveDirectory();
});

ipcMain.handle(
  'atelier:autosave-pick-dir',
  async (event, payload?: { currentDir?: string }): Promise<{ canceled: boolean; dirPath?: string }> => {
    if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
      return { canceled: true };
    }
    const defaultPath = resolveAutoSaveDirectory(payload?.currentDir);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '選擇自動保存資料夾',
      defaultPath: fs.existsSync(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    return { canceled: false, dirPath: path.resolve(result.filePaths[0]) };
  }
);

ipcMain.handle(
  'atelier:autosave-open-dir',
  async (event, rawDir?: unknown): Promise<{ ok: boolean; dirPath?: string; error?: string }> => {
    if (!isAuthorizedMainSender(event)) return { ok: false, error: 'Unauthorized IPC sender' };
    try {
      const targetDir = resolveAutoSaveDirectory(rawDir);
      await fs.promises.mkdir(targetDir, { recursive: true });
      const errMsg = await shell.openPath(targetDir);
      if (errMsg) return { ok: false, dirPath: targetDir, error: errMsg };
      return { ok: true, dirPath: targetDir };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
);

ipcMain.handle(
  'atelier:autosave-write',
  async (
    event,
    payload: { directory?: string; fileName?: string; data?: Uint8Array }
  ): Promise<{ saved: boolean; filePath?: string; error?: string }> => {
    if (!isAuthorizedMainSender(event)) {
      return { saved: false, error: 'Unauthorized IPC sender' };
    }
    const fileName = payload?.fileName;
    if (!isSafeFlatFileName(fileName) || !fileName.toLowerCase().endsWith('.lumina')) {
      return { saved: false, error: 'Invalid autosave filename' };
    }
    if (!(payload?.data instanceof Uint8Array) || payload.data.byteLength < 4) {
      return { saved: false, error: 'Invalid autosave payload' };
    }
    try {
      const targetDir = resolveAutoSaveDirectory(payload?.directory);
      await fs.promises.mkdir(targetDir, { recursive: true });
      // P1: a new timestamped file each time, then only the newest AUTOSAVE_KEEP of this picture stay
      const stem = autoSaveStem(fileName);
      const versionName = stem ? nextAutoSaveName(fileName, new Date(), await fs.promises.readdir(targetDir).catch(() => [])) : null;
      const targetPath = path.join(targetDir, versionName ?? fileName);
      await writeProjectAtomically(targetPath, payload.data, 'lumina');
      if (stem && versionName) {
        try {
          const names = await fs.promises.readdir(targetDir);
          const files = await Promise.all(
            names
              .filter((n) => autoSaveStem(n) === stem)
              .map(async (n) => ({ fileName: n, mtimeMs: (await fs.promises.stat(path.join(targetDir, n)).catch(() => null))?.mtimeMs }))
          );
          for (const old of planAutoSavePrune(files, stem, AUTOSAVE_KEEP)) {
            await fs.promises.rm(path.join(targetDir, old), { force: true });
          }
        } catch (pruneError) {
          console.warn('[AutoSave] prune failed:', pruneError);
        }
      }
      return { saved: true, filePath: targetPath };
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
);

ipcMain.handle(
  'atelier:autosave-list',
  async (
    event,
    payload?: { directory?: string; stem?: string }
  ): Promise<{ ok: boolean; dirPath?: string; versions: Array<{ fileName: string; stem: string; at: number; size: number; legacy: boolean }>; error?: string }> => {
    if (!isAuthorizedMainSender(event)) return { ok: false, versions: [], error: 'Unauthorized IPC sender' };
    try {
      const targetDir = resolveAutoSaveDirectory(payload?.directory);
      if (!fs.existsSync(targetDir)) return { ok: true, dirPath: targetDir, versions: [] };
      const names = await fs.promises.readdir(targetDir);
      const versions: Array<{ fileName: string; stem: string; at: number; size: number; legacy: boolean }> = [];
      for (const n of names) {
        const projectStem = autoSaveProjectStem(n);
        if (projectStem) {
          // An animation project's autosave folder: one entry, dated by its project.json
          if (payload?.stem && projectStem !== payload.stem) continue;
          const dir = path.join(targetDir, n);
          const st = await fs.promises.stat(path.join(dir, SHOT_FOLDER_JSON)).catch(() => null);
          if (!st?.isFile()) continue;
          let size = 0;
          for (const rel of await listShotFolderFiles(dir).catch(() => [] as string[])) {
            size += (await fs.promises.stat(path.join(dir, rel)).catch(() => null))?.size ?? 0;
          }
          versions.push({ fileName: n, stem: projectStem, at: st.mtimeMs, size, legacy: false });
          continue;
        }
        if (!autoSaveStem(n)) continue;
        if (payload?.stem && autoSaveStem(n) !== payload.stem) continue;
        const st = await fs.promises.stat(path.join(targetDir, n)).catch(() => null);
        if (!st?.isFile()) continue;
        const info = parseAutoSaveName(n, st.mtimeMs);
        if (info) versions.push({ ...info, at: Number.isFinite(info.at) ? info.at : st.mtimeMs, size: st.size });
      }
      return { ok: true, dirPath: targetDir, versions: sortAutoSaveVersions(versions) };
    } catch (error) {
      return { ok: false, versions: [], error: error instanceof Error ? error.message : String(error) };
    }
  }
);

ipcMain.handle(
  'atelier:autosave-read',
  async (event, payload?: { directory?: string; fileName?: string }): Promise<{ ok: boolean; data?: Uint8Array; error?: string }> => {
    if (!isAuthorizedMainSender(event)) return { ok: false, error: 'Unauthorized IPC sender' };
    const fileName = payload?.fileName;
    if (!isSafeFlatFileName(fileName) || (!autoSaveStem(fileName) && !autoSaveProjectStem(fileName))) return { ok: false, error: 'Invalid autosave filename' };
    try {
      const targetDir = resolveAutoSaveDirectory(payload?.directory);
      // A project autosave folder opens as a packed project
      if (autoSaveProjectStem(fileName)) return { ok: true, data: await zipShotFolder(path.join(targetDir, fileName)) };
      const buf = await fs.promises.readFile(path.join(targetDir, fileName));
      return { ok: true, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
);

/** The autosave folder of an animation project, or null when the name is not one */
function autoSaveProjectDir(directory: unknown, folderName: unknown): string | null {
  if (!isSafeFlatFileName(folderName) || !autoSaveProjectStem(folderName)) return null;
  return path.join(resolveAutoSaveDirectory(directory), folderName);
}

ipcMain.handle('atelier:autosave-shot-digests', async (event, payload?: { directory?: string; folderName?: string }) => {
  if (!isAuthorizedMainSender(event)) return { digests: {} };
  const dir = autoSaveProjectDir(payload?.directory, payload?.folderName);
  return { digests: dir ? await readShotFolderDigests(dir) : {} };
});

// Animation project autosave: the shots that changed are rewritten in the autosave folder (no lock:
// the folder belongs to this canvas's autosave alone)
ipcMain.handle('atelier:autosave-write-shot-folder', async (event, payload: ShotFolderWrite & { directory?: string; folderName?: string }) => {
  if (!isAuthorizedMainSender(event)) return { saved: false, error: 'Unauthorized IPC sender' };
  const dir = autoSaveProjectDir(payload?.directory, payload?.folderName);
  if (!dir) return { saved: false, error: 'Invalid autosave folder' };
  try {
    if (await checkShotFolderTarget(dir) !== 'ok') return { saved: false, error: 'not-project-folder' };
    await fs.promises.mkdir(dir, { recursive: true });
    await writeShotFolder(dir, payload);
    return { saved: true, filePath: dir };
  } catch (error) {
    return { saved: false, error: error instanceof Error ? error.message : String(error) };
  }
});

const projectSaveFilters: Record<ProjectSaveFormat, Electron.FileFilter> = {
  lumina: { name: 'Lumina Drift Project (.lumina)', extensions: ['lumina'] },
  luminaproj: { name: 'Lumina Drift Animation Project (.luminaproj)', extensions: ['luminaproj'] },
  psd: { name: 'PSD (.psd)', extensions: ['psd'] },
  ora: { name: 'OpenRaster (.ora)', extensions: ['ora'] },
};

function resolveProjectSaveFormat(format?: ProjectSaveFormat): ProjectSaveFormat {
  return format === 'psd' || format === 'ora' || format === 'luminaproj' ? format : 'lumina';
}

async function pickProjectSavePath(defaultName: string, format: ProjectSaveFormat, chooseFormat: boolean) {
  const filters = [projectSaveFilters[format]];
  if (chooseFormat) filters.push(...Object.values(projectSaveFilters).filter((filter) => filter !== filters[0]));
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: '儲存繪圖專案',
    defaultPath: defaultName || `artwork.${format}`,
    filters,
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const extension = path.extname(result.filePath).slice(1).toLowerCase();
  const matches = filters.some((filter) => filter.extensions.includes(extension));
  const filePath = matches ? result.filePath : `${result.filePath}.${format}`;
  registerAuthorizedProjectPath(filePath);
  return { canceled: false, filePath };
}

ipcMain.handle('lumina:pick-save-path', (event, payload: {
  defaultName: string; preferredFormat?: ProjectSaveFormat; onlyFormat?: boolean;
}) => {
  if (!isAuthorizedMainSender(event)) return { canceled: true };
  // onlyFormat: a packed copy offers just its own type, so the canvas never ends up tied to another file
  return pickProjectSavePath(payload.defaultName, resolveProjectSaveFormat(payload.preferredFormat), !payload.onlyFormat);
});

// Save Incremental Version: the next free numbered name next to a file the user already chose
// (畫作_001.lumina → 畫作_002.lumina). Only a sibling of an authorized project path, never an existing file.
ipcMain.handle('lumina:incremental-save-path', async (event, existingFilePath: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof existingFilePath !== 'string' || !isAuthorizedProjectPath(existingFilePath)) {
    return { ok: false as const };
  }
  const source = path.resolve(existingFilePath);
  const dir = path.dirname(source);
  const dirStat = await fs.promises.stat(dir).catch(() => null);
  if (!dirStat?.isDirectory()) return { ok: false as const };
  let name = path.basename(source);
  for (let tries = 0; tries < 1000; tries++) {
    name = nextIncrementalName(name);
    const candidate = path.join(dir, name);
    if (getAuthorizedProjectPathKey(candidate) === undefined) return { ok: false as const };
    const taken = await fs.promises.lstat(candidate).then(() => true, () => false);
    if (!taken) {
      registerAuthorizedProjectPath(candidate);
      return { ok: true as const, filePath: candidate };
    }
  }
  return { ok: false as const };
});

const LINKED_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function resolveSafeLinkedImagePath(projectFilePath: string, relativePath: string): string | null {
  if (!relativePath || relativePath.length > 400 || relativePath.startsWith('/') || relativePath.includes('\\')) return null;
  const segments = relativePath.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || /[:*?"<>|\0]/.test(s))) return null;
  const projectDir = path.resolve(path.dirname(projectFilePath));
  const resolved = path.resolve(projectDir, ...segments);
  const relCheck = path.relative(projectDir, resolved);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;
  const ext = path.extname(resolved).toLowerCase();
  if (!LINKED_IMAGE_MIME[ext]) return null;
  return resolved;
}

ipcMain.handle('lumina:pick-linked-image', async (event, projectFilePath: unknown) => {
  if (!isAuthorizedMainSender(event)) return { canceled: true };
  const parentWin = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  const defaultPath =
    typeof projectFilePath === 'string' && isAuthorizedProjectPath(projectFilePath)
      ? path.dirname(path.resolve(projectFilePath))
      : undefined;
  const res = await dialog.showOpenDialog(parentWin ?? undefined as never, {
    defaultPath,
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (res.canceled || !res.filePaths?.[0]) return { canceled: true };
  const pickedPath = path.resolve(res.filePaths[0]);
  const ext = path.extname(pickedPath).toLowerCase();
  const mimeType = LINKED_IMAGE_MIME[ext];
  if (!mimeType) return { canceled: true };
  const stat = await fs.promises.stat(pickedPath).catch(() => null);
  if (!stat?.isFile() || stat.size > 64 * 1024 * 1024) return { canceled: true };
  const buf = await fs.promises.readFile(pickedPath);
  let relativePath: string | undefined;
  if (defaultPath) {
    const rel = path.relative(defaultPath, pickedPath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      relativePath = rel.split(path.sep).join('/');
    }
  }
  return {
    canceled: false,
    fileName: path.basename(pickedPath),
    ...(relativePath ? { relativePath } : {}),
    mimeType,
    lastModified: stat.mtimeMs,
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  };
});

ipcMain.handle('lumina:read-linked-image', async (event, payload: { projectFilePath?: unknown; relativePath?: unknown }) => {
  if (
    !isAuthorizedMainSender(event) ||
    typeof payload?.projectFilePath !== 'string' ||
    typeof payload?.relativePath !== 'string' ||
    !isAuthorizedProjectPath(payload.projectFilePath)
  ) {
    return { ok: false };
  }
  const target = resolveSafeLinkedImagePath(payload.projectFilePath, payload.relativePath);
  if (!target) return { ok: false };
  const stat = await fs.promises.stat(target).catch(() => null);
  if (!stat?.isFile() || stat.size > 64 * 1024 * 1024) return { ok: false };
  const ext = path.extname(target).toLowerCase();
  const buf = await fs.promises.readFile(target);
  return {
    ok: true,
    fileName: path.basename(target),
    mimeType: LINKED_IMAGE_MIME[ext] || 'image/png',
    lastModified: stat.mtimeMs,
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  };
});

// .clip files opened since the app started: only their own linked videos may be looked up
const openedClipPaths = new Set<string>();
const isClipPath = (filePath: unknown): filePath is string =>
  typeof filePath === 'string' && !filePath.includes('\0') && path.isAbsolute(filePath) && /\.clip$/i.test(filePath);

async function findClipVideo(payload: { clipPath?: unknown; recorded?: unknown } | undefined): Promise<string | null> {
  if (!isClipPath(payload?.clipPath) || !openedClipPaths.has(path.resolve(payload.clipPath)) || typeof payload.recorded !== 'string') return null;
  for (const candidate of clipVideoCandidates(payload.clipPath, payload.recorded)) {
    const stat = await fs.promises.stat(candidate).catch(() => null);
    if (stat?.isFile() && stat.size <= MAX_CLIP_VIDEO_BYTES) return candidate;
  }
  return null;
}

ipcMain.handle('lumina:find-clip-video', async (event, payload: { clipPath?: unknown; recorded?: unknown }) => {
  const filePath = isAuthorizedMainSender(event) ? await findClipVideo(payload) : null;
  return filePath ? { ok: true, filePath } : { ok: false };
});

ipcMain.handle('lumina:read-clip-video', async (event, payload: { clipPath?: unknown; recorded?: unknown }) => {
  const filePath = isAuthorizedMainSender(event) ? await findClipVideo(payload) : null;
  if (!filePath) return { ok: false };
  const buf = await fs.promises.readFile(filePath);
  return {
    ok: true, fileName: path.basename(filePath), mimeType: clipVideoMime(filePath),
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  };
});

ipcMain.handle('lumina:bind-dropped-project', async (event, filePath: unknown) => {
  if (isAuthorizedMainSender(event) && isClipPath(filePath)) return void openedClipPaths.add(path.resolve(filePath));
  if (!isAuthorizedMainSender(event) || typeof filePath !== 'string' || getAuthorizedProjectPathKey(filePath) === undefined) return;

  const file = await fs.promises.stat(path.resolve(filePath)).catch(() => null);
  if (file?.isFile()) {
    registerAuthorizedProjectPath(filePath);
  }
});

ipcMain.handle(
  'lumina:save-file',
  async (
    event,
    payload: { defaultName: string; existingFilePath?: string; onlyExisting?: boolean; format?: ProjectSaveFormat; data: Uint8Array }
  ): Promise<{ saved: boolean; filePath?: string }> => {
    if (!isAuthorizedMainSender(event)) return { saved: false };
    const format = resolveProjectSaveFormat(payload.format);
    const existingPath = payload.existingFilePath;
    const existingPathAuthorized = isAuthorizedProjectPath(existingPath);
    let targetPath = existingPathAuthorized && path.isAbsolute(existingPath) ? path.resolve(existingPath) : undefined;
    if (targetPath) {
      const validPath = path.extname(targetPath).toLowerCase() === `.${format}`;
      const dir = validPath ? await fs.promises.stat(path.dirname(targetPath)).catch(() => null) : null;
      if (!dir?.isDirectory()) targetPath = undefined;
    }
    if (!targetPath) {
      if (existingPathAuthorized && payload.onlyExisting) throw new Error('上次的專案儲存資料夾已無法存取，請另存新檔。');
      const result = await pickProjectSavePath(payload.defaultName, format, false);
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      targetPath = result.filePath;
    }

    await writeProjectAtomically(targetPath, payload.data, format);
    return { saved: true, filePath: targetPath };
  }
);

// 動畫專案資料夾 (multi-shot project kept as a folder)
const lockedShotFolders = new Set<string>();

ipcMain.handle('lumina:pick-shot-folder', async (event, payload: { defaultName: string }) => {
  if (!isAuthorizedMainSender(event)) return { canceled: true };
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: '儲存動畫專案資料夾',
    defaultPath: (payload?.defaultName || 'animation').replace(/\.(luminaproj|lumina)$/i, ''),
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const dir = result.filePath.replace(/\.(luminaproj|lumina|json)$/i, '');
  if (await checkShotFolderTarget(dir) !== 'ok') return { canceled: false, error: 'not-project-folder' };
  await fs.promises.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, SHOT_FOLDER_JSON);
  registerAuthorizedProjectPath(filePath);
  return { canceled: false, filePath };
});

ipcMain.handle('lumina:shot-folder-digests', async (event, projectPath: string) => {
  if (!isAuthorizedMainSender(event) || !isShotFolderProjectPath(projectPath) || !isAuthorizedProjectPath(projectPath)) return { digests: {} };
  return { digests: await readShotFolderDigests(path.dirname(path.resolve(projectPath))) };
});

ipcMain.handle('lumina:write-shot-folder', async (event, payload: ShotFolderWrite & { projectPath: string }) => {
  if (!isAuthorizedMainSender(event)) return { saved: false };
  const projectPath = payload?.projectPath;
  if (!isShotFolderProjectPath(projectPath) || !isAuthorizedProjectPath(projectPath) || !path.isAbsolute(projectPath)) {
    return { saved: false, error: 'not-project-folder' };
  }
  const dir = path.dirname(path.resolve(projectPath));
  if (await checkShotFolderTarget(dir) !== 'ok') return { saved: false, error: 'not-project-folder' };
  const lock = await otherShotFolderLock(dir);
  if (lock) return { saved: false, error: 'locked', lockHost: lock.host, lockSameComputer: lock.host === os.hostname() };
  await fs.promises.mkdir(dir, { recursive: true });
  await writeShotFolderLock(dir);
  lockedShotFolders.add(dir);
  await writeShotFolder(dir, payload);
  return { saved: true, filePath: path.join(dir, SHOT_FOLDER_JSON) };
});

ipcMain.handle(
  'lumina:save-file-native',
  async (
    event,
    payload: {
      defaultName: string;
      existingFilePath?: string;
      onlyExisting?: boolean;
      mimetype: string;
      previewPngBytes?: Uint8Array;
      hierarchyJson: string;
      vectorsJson: string;
      animationJson: string;
      projectJson: string;
      changedLayers: NativeLuminaSaveLayer[];
      reuseLayerIds?: string[];
      expectedSourceFingerprint?: string;
      extraEntries?: NativeLuminaExtraEntry[];
    }
  ): Promise<NativeLuminaSaveResult> => {
    if (!isAuthorizedMainSender(event)) return { saved: false };
    const existingPath = payload.existingFilePath;
    const existingPathAuthorized = isAuthorizedProjectPath(existingPath);
    let targetPath = existingPathAuthorized && path.isAbsolute(existingPath!) ? path.resolve(existingPath!) : undefined;
    if (targetPath) {
      const validPath = path.extname(targetPath).toLowerCase() === '.lumina';
      const dir = validPath ? await fs.promises.stat(path.dirname(targetPath)).catch(() => null) : null;
      if (!dir?.isDirectory()) targetPath = undefined;
    }
    if (!targetPath) {
      if (existingPathAuthorized && payload.onlyExisting) {
        throw new Error('上次的專案儲存資料夾已無法存取，請另存新檔。');
      }
      const result = await pickProjectSavePath(payload.defaultName, 'lumina', false);
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      targetPath = result.filePath;
    }

    const sourcePath = existingPathAuthorized && path.isAbsolute(existingPath!) ? path.resolve(existingPath!) : undefined;
    return writeLuminaZipNative({
      targetPath,
      existingSourcePath: sourcePath,
      mimetype: payload.mimetype,
      previewPngBytes: payload.previewPngBytes,
      hierarchyJson: payload.hierarchyJson,
      vectorsJson: payload.vectorsJson,
      animationJson: payload.animationJson,
      projectJson: payload.projectJson,
      changedLayers: payload.changedLayers,
      reuseLayerIds: payload.reuseLayerIds,
      expectedSourceFingerprint: payload.expectedSourceFingerprint,
      extraEntries: payload.extraEntries,
    });
  }
);

ipcMain.handle(
  'lumina:read-parsed-file',
  async (event, filePath: string): Promise<NativeParsedLumina | null> => {
    if (!isAuthorizedMainSender(event)) return null;
    if (!filePath || !/\.lumina$/i.test(filePath) || !isAuthorizedProjectPath(filePath)) return null;
    return readLuminaNative(path.resolve(filePath)).catch(() => null);
  }
);

ipcMain.handle(
  'lumina:open-file',
  async (event): Promise<{ opened: boolean; filePath?: string; data?: Uint8Array; parsedLumina?: NativeParsedLumina }> => {
    if (!isAuthorizedMainSender(event)) return { opened: false };
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '開啟專案 (.lumina / .luminaproj / .psd / .kra / .clip / .svg / .ora / .procreate / XDTS .zip)',
      properties: ['openFile'],
      filters: [
        { name: '支援的繪圖專案與動畫互通包', extensions: ['lumina', 'luminaproj', 'psd', 'kra', 'clip', 'svg', 'ora', 'procreate', 'zip'] },
        { name: 'XDTS 動畫互通包 (.zip)', extensions: ['zip'] },
        { name: 'Lumina Drift Project (.lumina)', extensions: ['lumina'] },
        projectSaveFilters.luminaproj,
        { name: 'Lumina Drift 動畫專案資料夾 (project.json)', extensions: ['json'] },
        { name: 'PSD (.psd)', extensions: ['psd'] },
        { name: 'KRA (.kra)', extensions: ['kra'] },
        projectSaveFilters.ora,
        { name: '.clip 專案（非官方相容） (.clip)', extensions: ['clip'] },
        { name: 'Scalable Vector Graphics (.svg)', extensions: ['svg'] },
        { name: '.procreate 專案（非官方相容） (.procreate)', extensions: ['procreate'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { opened: false };
    }
    const filePath = result.filePaths[0];
    registerAuthorizedProjectPath(filePath);
    if (isClipPath(filePath)) openedClipPaths.add(path.resolve(filePath));
    if (/\.lumina$/i.test(filePath)) {
      const parsedLumina = await readLuminaNative(filePath).catch(() => null);
      if (parsedLumina) {
        return { opened: true, filePath, parsedLumina };
      }
    }
    if (isShotFolderProjectPath(filePath)) return { opened: true, filePath, data: await zipShotFolder(path.dirname(filePath)) };
    const buf = await fs.promises.readFile(filePath);
    return {
      opened: true,
      filePath,
      data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    };
  }
);

ipcMain.handle(
  'lumina:consume-pending',
  async (event): Promise<{ filePath: string; data?: Uint8Array; parsedLumina?: NativeParsedLumina } | null> => {
    if (!isAuthorizedMainSender(event) || !pendingLuminaPath) return null;
    const target = pendingLuminaPath;
    pendingLuminaPath = null;
    registerAuthorizedProjectPath(target);
    try {
      if (/\.lumina$/i.test(target)) {
        const parsedLumina = await readLuminaNative(target).catch(() => null);
        if (parsedLumina) {
          return { filePath: target, parsedLumina };
        }
      }
      if (isShotFolderProjectPath(target)) return { filePath: target, data: await zipShotFolder(path.dirname(target)) };
      const buf = await fs.promises.readFile(target);
      return {
        filePath: target,
        data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      };
    } catch {
      return null;
    }
  }
);

const AUTH_STORE_FILE = 'auth-credentials.json';

function isAuthorizedMainSender(event: Electron.IpcMainInvokeEvent): boolean {
  return Boolean(
    mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame
  );
}

function normalizeCredentialOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  return trimmed;
}

function getAuthStorePath(): string {
  return path.join(app.getPath('userData'), AUTH_STORE_FILE);
}

function readAuthStore(): Record<string, string> {
  try {
    const filePath = getAuthStorePath();
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function writeAuthStore(store: Record<string, string>): boolean {
  try {
    const filePath = getAuthStorePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function canEncryptCredentials(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

ipcMain.handle('atelier:auth-available', (event) => {
  if (!isAuthorizedMainSender(event)) return false;
  return canEncryptCredentials();
});

ipcMain.handle('atelier:auth-get-saved', (event, rawOrigin: unknown) => {
  if (!isAuthorizedMainSender(event) || !canEncryptCredentials()) return null;
  const origin = normalizeCredentialOrigin(rawOrigin);
  if (!origin) return null;
  const encoded = readAuthStore()[origin];
  if (typeof encoded !== 'string' || !encoded) return null;
  try {
    const decrypted = safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    const parsed = JSON.parse(decrypted) as { username?: unknown; password?: unknown };
    if (typeof parsed?.username !== 'string' || typeof parsed?.password !== 'string') return null;
    if (!parsed.username || !parsed.password) return null;
    return { username: parsed.username, password: parsed.password };
  } catch {
    return null;
  }
});

ipcMain.handle(
  'atelier:auth-save-credentials',
  (event, rawOrigin: unknown, rawUsername: unknown, rawPassword: unknown) => {
    if (!isAuthorizedMainSender(event) || !canEncryptCredentials()) return false;
    const origin = normalizeCredentialOrigin(rawOrigin);
    if (!origin || typeof rawUsername !== 'string' || typeof rawPassword !== 'string') return false;
    const username = rawUsername.trim();
    if (!username || username.length > 256 || !rawPassword || rawPassword.length > 1024) return false;
    try {
      const store = readAuthStore();
      const encrypted = safeStorage.encryptString(JSON.stringify({ username, password: rawPassword }));
      store[origin] = encrypted.toString('base64');
      return writeAuthStore(store);
    } catch {
      return false;
    }
  }
);

ipcMain.handle('atelier:auth-clear-credentials', (event, rawOrigin: unknown) => {
  if (!isAuthorizedMainSender(event)) return false;
  const origin = normalizeCredentialOrigin(rawOrigin);
  if (!origin) return false;
  const store = readAuthStore();
  if (!(origin in store)) return true;
  delete store[origin];
  return writeAuthStore(store);
});

// Phase D1 / D4: Authorized directory picker & flat file writer for batch animation exports
const exportDirectories = new Map<string, string>();
const MAX_EXPORT_DIR_SESSIONS = 16;

function isSafeFlatFileName(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed === '.' || trimmed === '..') return false;
  if (/[\\/\x00-\x1f]/.test(trimmed)) return false;
  if (path.basename(trimmed) !== trimmed) return false;
  return true;
}

ipcMain.handle(
  'atelier:export-pick-directory',
  async (event, payload?: { title?: string }): Promise<{ canceled: boolean; dirId?: string; dirPath?: string }> => {
    if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
      return { canceled: true };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: typeof payload?.title === 'string' && payload.title.trim() ? payload.title.trim() : '選擇輸出資料夾',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const dirPath = path.resolve(result.filePaths[0]);
    const dirId = crypto.randomUUID();
    if (exportDirectories.size >= MAX_EXPORT_DIR_SESSIONS) {
      const oldest = exportDirectories.keys().next().value;
      if (oldest) exportDirectories.delete(oldest);
    }
    exportDirectories.set(dirId, dirPath);
    return { canceled: false, dirId, dirPath };
  }
);

ipcMain.handle(
  'atelier:export-write-file',
  async (
    event,
    payload: { dirId?: unknown; fileName?: unknown; data?: unknown }
  ): Promise<{ ok: boolean; filePath?: string; error?: string }> => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, error: 'Unauthorized IPC sender' };
    }
    if (typeof payload?.dirId !== 'string') {
      return { ok: false, error: 'Invalid export directory session' };
    }
    const dirPath = exportDirectories.get(payload.dirId);
    if (!dirPath) {
      return { ok: false, error: 'Export directory session expired or unknown' };
    }
    if (!isSafeFlatFileName(payload.fileName)) {
      return { ok: false, error: 'Invalid export filename' };
    }
    if (!(payload.data instanceof Uint8Array)) {
      return { ok: false, error: 'Invalid binary payload' };
    }
    const targetPath = path.resolve(dirPath, payload.fileName);
    if (path.dirname(targetPath) !== dirPath) {
      return { ok: false, error: 'Path traversal rejected' };
    }
    try {
      await fs.promises.writeFile(
        targetPath,
        Buffer.from(payload.data.buffer, payload.data.byteOffset, payload.data.byteLength)
      );
      return { ok: true, filePath: targetPath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
);

ipcMain.handle(
  'atelier:export-delete-file',
  async (
    event,
    payload: { dirId?: unknown; fileName?: unknown }
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, error: 'Unauthorized IPC sender' };
    }
    if (typeof payload?.dirId !== 'string') {
      return { ok: false, error: 'Invalid export directory session' };
    }
    const dirPath = exportDirectories.get(payload.dirId);
    if (!dirPath) {
      return { ok: false, error: 'Export directory session expired or unknown' };
    }
    if (!isSafeFlatFileName(payload.fileName)) {
      return { ok: false, error: 'Invalid export filename' };
    }
    const targetPath = path.resolve(dirPath, payload.fileName);
    if (path.dirname(targetPath) !== dirPath) {
      return { ok: false, error: 'Path traversal rejected' };
    }
    try {
      await fs.promises.unlink(targetPath);
      return { ok: true };
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ENOENT') return { ok: true };
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
);

ipcMain.handle('atelier:export-close-directory', (event, dirId: unknown): boolean => {
  if (!isAuthorizedMainSender(event) || typeof dirId !== 'string') return false;
  return exportDirectories.delete(dirId);
});

// CSP-style single-file export picker & atomic writer (authorized via session token)
const ALLOWED_EXPORT_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tga', 'psd', 'tif', 'tiff', 'ora', 'kra', 'svg', 'zip', 'lumina', 'glb', 'mp4', 'webm', 'mov', 'wav', 'gif',
]);
const exportFileSessions = new Map<string, { filePath: string; extension: string }>();
const MAX_EXPORT_FILE_SESSIONS = 16;

function normalizeExportExt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^\./, '').toLowerCase();
  return ALLOWED_EXPORT_EXTENSIONS.has(cleaned) ? cleaned : null;
}

async function writeBinaryAtomically(targetPath: string, data: Uint8Array): Promise<void> {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.promises.writeFile(
      tmpPath,
      Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    );
    await fs.promises.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function showExportSaveDialog(payload: {
  title?: unknown;
  defaultName?: unknown;
  extension?: unknown;
  filterName?: unknown;
}): Promise<{ canceled: boolean; filePath?: string; extension?: string }> {
  const ext = normalizeExportExt(payload?.extension) ?? 'png';
  const rawName = typeof payload?.defaultName === 'string' && payload.defaultName.trim()
    ? path.basename(payload.defaultName.trim())
    : `artwork.${ext}`;
  const defaultPath = rawName.toLowerCase().endsWith(`.${ext}`) ? rawName : `${rawName}.${ext}`;
  const filterName = typeof payload?.filterName === 'string' && payload.filterName.trim()
    ? payload.filterName.trim()
    : `${ext.toUpperCase()} (*.${ext})`;
  const extList = ext === 'jpg' ? ['jpg', 'jpeg'] : ext === 'tif' ? ['tif', 'tiff'] : [ext];
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: typeof payload?.title === 'string' && payload.title.trim() ? payload.title.trim() : '寫出檔案',
    defaultPath,
    filters: [{ name: filterName, extensions: extList }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  let chosen = path.resolve(result.filePath);
  const actualExt = path.extname(chosen).replace(/^\./, '').toLowerCase();
  if (!extList.includes(actualExt)) {
    chosen = `${chosen}.${ext}`;
  }
  return { canceled: false, filePath: chosen, extension: ext };
}

ipcMain.handle(
  'atelier:export-pick-save-file',
  async (
    event,
    payload?: { title?: unknown; defaultName?: unknown; extension?: unknown; filterName?: unknown }
  ): Promise<{ canceled: boolean; fileId?: string; filePath?: string }> => {
    if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
      return { canceled: true };
    }
    const picked = await showExportSaveDialog(payload ?? {});
    if (picked.canceled || !picked.filePath || !picked.extension) return { canceled: true };
    const fileId = crypto.randomUUID();
    if (exportFileSessions.size >= MAX_EXPORT_FILE_SESSIONS) {
      const oldest = exportFileSessions.keys().next().value;
      if (oldest) exportFileSessions.delete(oldest);
    }
    exportFileSessions.set(fileId, { filePath: picked.filePath, extension: picked.extension });
    return { canceled: false, fileId, filePath: picked.filePath };
  }
);

ipcMain.handle(
  'atelier:export-write-picked-file',
  async (
    event,
    payload: { fileId?: unknown; data?: unknown }
  ): Promise<{ saved: boolean; filePath?: string; error?: string }> => {
    if (!isAuthorizedMainSender(event)) {
      return { saved: false, error: 'Unauthorized IPC sender' };
    }
    if (typeof payload?.fileId !== 'string') {
      return { saved: false, error: 'Invalid export file session' };
    }
    const session = exportFileSessions.get(payload.fileId);
    if (!session) {
      return { saved: false, error: 'Export file session expired or unknown' };
    }
    if (!(payload.data instanceof Uint8Array)) {
      return { saved: false, error: 'Invalid binary payload' };
    }
    try {
      await writeBinaryAtomically(session.filePath, payload.data);
      exportFileSessions.delete(payload.fileId);
      return { saved: true, filePath: session.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
);

ipcMain.handle(
  'atelier:export-save-file',
  async (
    event,
    payload: { title?: unknown; defaultName?: unknown; extension?: unknown; filterName?: unknown; data?: unknown }
  ): Promise<{ saved: boolean; canceled?: boolean; filePath?: string; error?: string }> => {
    if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
      return { saved: false, error: 'Unauthorized IPC sender' };
    }
    if (!(payload?.data instanceof Uint8Array)) {
      return { saved: false, error: 'Invalid binary payload' };
    }
    const picked = await showExportSaveDialog(payload);
    if (picked.canceled || !picked.filePath) {
      return { saved: false, canceled: true };
    }
    try {
      await writeBinaryAtomically(picked.filePath, payload.data);
      return { saved: true, filePath: picked.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
);

// Plugin API v3.0: Isolated desktop bridge & local loopback MCP server/client
const pluginV3Bridge = new PluginV3BridgeManager();
const pendingMcpCanvasCalls = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
>();

const localMcpServer = new LocalMcpServer(async (toolName, args, allowWrite) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Lumina Drift window is unavailable.');
  }
  const requestId = crypto.randomUUID();
  return await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMcpCanvasCalls.delete(requestId);
      reject(new Error('MCP canvas execution timed out.'));
    }, 55000);
    pendingMcpCanvasCalls.set(requestId, { resolve, reject, timer });
    mainWindow!.webContents.send('lumina:mcp-canvas-request', {
      requestId,
      toolName,
      args,
      allowWrite,
    });
  });
});

ipcMain.on(
  'lumina:mcp-canvas-response',
  (event, payload: { requestId?: unknown; ok?: unknown; result?: unknown; error?: unknown }) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    if (typeof payload?.requestId !== 'string') return;
    const pending = pendingMcpCanvasCalls.get(payload.requestId);
    if (!pending) return;
    pendingMcpCanvasCalls.delete(payload.requestId);
    clearTimeout(pending.timer);
    if (payload.ok === true) {
      pending.resolve(payload.result);
    } else {
      pending.reject(new Error(typeof payload.error === 'string' ? payload.error : 'MCP canvas call failed.'));
    }
  },
);

ipcMain.handle('atelier:plugin-v3-list-profiles', (event) => {
  if (!isAuthorizedMainSender(event)) return { tools: [], mcpClients: [] };
  return pluginV3Bridge.listProfiles();
});

ipcMain.handle('atelier:plugin-v3-pick-exe', async (event) => {
  if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
    return { canceled: true };
  }
  return pluginV3Bridge.pickExecutable(mainWindow);
});

ipcMain.handle(
  'atelier:plugin-v3-save-tool',
  (
    event,
    input: {
      id: string;
      label: string;
      executablePath: string;
      argTemplate?: string[];
      expectsOutputFile?: boolean;
      timeoutMs?: number;
    },
  ) => {
    if (!isAuthorizedMainSender(event)) throw new Error('Unauthorized IPC sender.');
    return pluginV3Bridge.saveToolProfile(input);
  },
);

ipcMain.handle('atelier:plugin-v3-remove-tool', (event, id: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof id !== 'string') return false;
  return pluginV3Bridge.removeToolProfile(id);
});

ipcMain.handle(
  'atelier:plugin-v3-invoke-tool',
  async (event, req: BridgeInvokeRequest) => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, runId: '', durationMs: 0, error: 'Unauthorized IPC sender.' };
    }
    return pluginV3Bridge.invokeLocalTool(req);
  },
);

ipcMain.handle('atelier:plugin-v3-abort-run', (event, runId: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof runId !== 'string') return false;
  return pluginV3Bridge.abortRun(runId);
});

ipcMain.handle('atelier:plugin-v3-kill-all', async (event) => {
  if (!isAuthorizedMainSender(event)) return { stoppedRuns: 0, mcpStopped: false };
  const stoppedRuns = pluginV3Bridge.killAll();
  const wasRunning = localMcpServer.getStatus().running;
  await stopMcp();
  for (const [id, pending] of pendingMcpCanvasCalls.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new Error('Stopped by emergency kill switch.'));
    pendingMcpCanvasCalls.delete(id);
  }
  return { stoppedRuns, mcpStopped: wasRunning };
});

type McpPreferences = { autoStart: boolean; preferredPort: number; token: string; allowWrite: boolean };
const mcpFile = (name: string) => path.join(app.getPath('userData'), name);
const validPort = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1024 && p <= 65535;
function readMcpPreferences(): McpPreferences {
  let data: Partial<McpPreferences> = {};
  try { data = JSON.parse(fs.readFileSync(mcpFile('mcp-server-config.json'), 'utf8')) ?? {}; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Cannot read MCP preferences. Using safe defaults.');
  }
  return {
    autoStart: data.autoStart === true, allowWrite: data.allowWrite === true,
    preferredPort: validPort(data.preferredPort) ? data.preferredPort : 47831,
    token: typeof data.token === 'string' && /^[a-f0-9]{32,}$/i.test(data.token) ? data.token : crypto.randomBytes(32).toString('hex'),
  };
}
const mcpPrefs = readMcpPreferences();
function writeMcpFile(name: string, data: unknown) {
  const file = mcpFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function mcpStatus() {
  const bridge = path.resolve(__dirname, '../scripts/mcp-stdio-bridge.mjs');
  return {
    ...localMcpServer.getStatus(), preferredPort: mcpPrefs.preferredPort, autoStart: mcpPrefs.autoStart,
    persistWrite: mcpPrefs.allowWrite, connectionFilePath: mcpFile('mcp-connection.json'),
    bridgePath: !app.isPackaged && fs.existsSync(bridge) ? bridge : null,
  };
}
function publishMcpStatus() {
  const status = mcpStatus();
  const { running, port, endpointUrl, token, allowWrite } = status;
  writeMcpFile('mcp-connection.json', { running, port, endpointUrl, token, allowWrite, pid: process.pid, updatedAt: new Date().toISOString() });
  return status;
}
let startingMcp: Promise<ReturnType<typeof mcpStatus>> | undefined;
let mcpGeneration = 0;
async function startMcp(options?: { port?: number; allowWrite?: boolean }) {
  if (startingMcp) return startingMcp;
  const generation = mcpGeneration;
  writeMcpFile('mcp-server-config.json', mcpPrefs);
  startingMcp = (async () => {
    await localMcpServer.start({
      port: validPort(options?.port) ? options.port : mcpPrefs.preferredPort,
      allowWrite: options?.allowWrite ?? mcpPrefs.allowWrite, token: mcpPrefs.token,
    });
    if (generation !== mcpGeneration) await localMcpServer.stop();
    try { return publishMcpStatus(); }
    catch (error) { await localMcpServer.stop(); throw error; }
  })();
  try { return await startingMcp; } finally { startingMcp = undefined; }
}
async function stopMcp() {
  mcpGeneration++;
  const closing = localMcpServer.stop();
  // stop() clears the live credentials synchronously, before waiting for open requests.
  try { return publishMcpStatus(); } finally { await closing; }
}
async function initializeMcp() {
  if (!gotSingleLock) return;
  try {
    if (mcpPrefs.autoStart) await startMcp();
    else publishMcpStatus();
  } catch (error) { console.warn('MCP startup failed', error); }
}
function shutdownMcp() {
  if (gotSingleLock) void stopMcp().catch(error => console.warn('MCP shutdown failed', error));
}

ipcMain.handle('atelier:plugin-v3-mcp-server-set-config', (event, patch: {
  autoStart?: boolean; preferredPort?: number; persistWrite?: boolean;
}) => {
  if (!isAuthorizedMainSender(event)) throw new Error('Unauthorized IPC sender.');
  const next = { ...mcpPrefs };
  if (patch.preferredPort !== undefined) {
    if (!validPort(patch.preferredPort)) throw new Error('Port must be between 1024 and 65535.');
    next.preferredPort = patch.preferredPort;
  }
  if (typeof patch.autoStart === 'boolean') next.autoStart = patch.autoStart;
  if (typeof patch.persistWrite === 'boolean') next.allowWrite = patch.persistWrite;
  writeMcpFile('mcp-server-config.json', next);
  Object.assign(mcpPrefs, next);
  if (typeof patch.persistWrite === 'boolean' && localMcpServer.getStatus().running) localMcpServer.setAllowWrite(next.allowWrite);
  return publishMcpStatus();
});

ipcMain.handle('atelier:plugin-v3-mcp-server-status', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return mcpStatus();
});

ipcMain.handle(
  'atelier:plugin-v3-mcp-server-start',
  async (event, options?: { port?: number; allowWrite?: boolean }) => {
    if (!isAuthorizedMainSender(event)) throw new Error('Unauthorized IPC sender.');
    return startMcp(options);
  },
);

ipcMain.handle('atelier:plugin-v3-mcp-server-stop', async (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  return stopMcp();
});

ipcMain.handle('atelier:plugin-v3-mcp-server-set-write', (event, allowWrite: unknown) => {
  if (!isAuthorizedMainSender(event)) return null;
  localMcpServer.setAllowWrite(allowWrite === true);
  if (allowWrite !== true && mcpPrefs.allowWrite) {
    mcpPrefs.allowWrite = false;
    writeMcpFile('mcp-server-config.json', mcpPrefs);
  }
  return publishMcpStatus();
});

ipcMain.handle('atelier:plugin-v3-mcp-server-rotate-token', (event) => {
  if (!isAuthorizedMainSender(event)) return null;
  mcpPrefs.token = localMcpServer.rotateToken().token ?? crypto.randomBytes(32).toString('hex');
  writeMcpFile('mcp-server-config.json', mcpPrefs);
  return publishMcpStatus();
});

ipcMain.handle(
  'atelier:plugin-v3-save-mcp-client',
  (
    event,
    input: { id: string; label: string; endpointUrl: string; bearerToken?: string },
  ) => {
    if (!isAuthorizedMainSender(event)) throw new Error('Unauthorized IPC sender.');
    return pluginV3Bridge.saveMcpClientProfile(input);
  },
);

ipcMain.handle('atelier:plugin-v3-remove-mcp-client', (event, id: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof id !== 'string') return false;
  return pluginV3Bridge.removeMcpClientProfile(id);
});

ipcMain.handle(
  'atelier:plugin-v3-mcp-client-call',
  async (
    event,
    payload: { serverId: string; method: string; params?: unknown; timeoutMs?: number },
  ) => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, error: 'Unauthorized IPC sender.' };
    }
    if (typeof payload?.serverId !== 'string' || typeof payload?.method !== 'string') {
      return { ok: false, error: 'Invalid MCP client call payload.' };
    }
    return pluginV3Bridge.callLocalMcpJsonRpc(
      payload.serverId,
      payload.method,
      payload.params,
      payload.timeoutMs,
    );
  },
);

app.whenReady().then(async () => {
  if (gotSingleLock) {
    try {
      authorizedProjectPaths = parseAuthorizedProjectPaths(fs.readFileSync(getProjectPathAuthorizationFile(), 'utf8'));
    } catch {
      // The authorization list may not exist yet.
    }
    registerAuthorizedProjectPath(pendingLuminaPath);
  }
  Menu.setApplicationMenu(null);
  createWindow();
  await initializeMcp();

  // Check if local server is already running in background (non-blocking)
  void checkServerHealth(SERVER_PORT).then((isUp) => {
    if (isUp) isServerRunning = true;
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      void initializeMcp();
    }
  });
});

function flushWebStorage(window?: BrowserWindow | null) {
  try {
    const target = window && !window.isDestroyed() ? window.webContents.session : null;
    (target ?? session.defaultSession).flushStorageData();
  } catch (err) {
    console.warn('[Storage] Flush failed:', err);
  }
}

app.on('before-quit', () => flushWebStorage(mainWindow));
app.on('before-quit', shutdownMcp);
// The browser may hold small settings back for minutes; 3D scenes are among them and a crash would lose them
setInterval(() => flushWebStorage(mainWindow), 10_000).unref();
ipcMain.handle('atelier:ffmpeg-probe', async (event, payload?: { customPath?: unknown }) => {
  if (!isAuthorizedMainSender(event)) {
    return { available: false, encoders: { prores_ks: false, dnxhd: false, libvpx_vp9: false, png: false }, error: 'Unauthorized IPC sender' };
  }
  const customPath = typeof payload?.customPath === 'string' ? payload.customPath : undefined;
  return probeSystemFfmpeg(customPath);
});

ipcMain.handle('atelier:ffmpeg-pick-executable', async (event) => {
  if (!isAuthorizedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
    return { canceled: true };
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '選擇系統 FFmpeg 執行檔',
    properties: ['openFile'],
    filters: process.platform === 'win32'
      ? [{ name: 'Executable', extensions: ['exe'] }]
      : undefined,
  });
  if (result.canceled || result.filePaths.length === 0) return { canceled: true };
  const filePath = path.resolve(result.filePaths[0]);
  const probe = await probeSystemFfmpeg(filePath);
  return { canceled: false, filePath, probe };
});

const ALLOWED_FFMPEG_FORMATS = new Set<FfmpegIntermediateFormat>(['prores-422-hq', 'prores-4444', 'dnxhr-hqx']);

ipcMain.handle(
  'atelier:ffmpeg-start',
  async (
    event,
    payload: {
      exePath?: unknown;
      fileId?: unknown;
      dirId?: unknown;
      fileName?: unknown;
      width?: unknown;
      height?: unknown;
      fps?: unknown;
      format?: unknown;
      color?: { primaries?: unknown; trc?: unknown; colorspace?: unknown; range?: unknown };
      audioWavBytes?: unknown;
    },
  ) => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, error: 'Unauthorized IPC sender' };
    }
    if (typeof payload?.exePath !== 'string' || !payload.exePath.trim()) {
      return { ok: false, error: 'Invalid FFmpeg executable path' };
    }
    if (typeof payload?.format !== 'string' || !ALLOWED_FFMPEG_FORMATS.has(payload.format as FfmpegIntermediateFormat)) {
      return { ok: false, error: 'Unsupported FFmpeg intermediate format' };
    }
    // Output destination must come from an authorized picker session (single file or directory)
    let outputPath: string | null = null;
    if (typeof payload?.fileId === 'string') {
      const fileSession = exportFileSessions.get(payload.fileId);
      if (fileSession) {
        outputPath = fileSession.filePath;
        exportFileSessions.delete(payload.fileId);
      }
    } else if (typeof payload?.dirId === 'string' && isSafeFlatFileName(payload?.fileName)) {
      const dirPath = exportDirectories.get(payload.dirId);
      if (dirPath) {
        const resolved = path.resolve(dirPath, payload.fileName);
        if (path.dirname(resolved) === dirPath) outputPath = resolved;
      }
    }
    if (!outputPath) {
      return { ok: false, error: 'Export output destination is not authorized' };
    }
    const width = Number(payload?.width);
    const height = Number(payload?.height);
    const fps = Number(payload?.fps);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
      return { ok: false, error: 'Invalid video dimensions' };
    }
    const audioWavBytes = payload?.audioWavBytes instanceof Uint8Array ? payload.audioWavBytes : undefined;
    return startFfmpegSession({
      exePath: payload.exePath.trim(),
      outputPath,
      width,
      height,
      fps: Number.isFinite(fps) ? fps : 24,
      format: payload.format as FfmpegIntermediateFormat,
      color: {
        primaries: typeof payload?.color?.primaries === 'string' ? payload.color.primaries : 'bt709',
        trc: typeof payload?.color?.trc === 'string' ? payload.color.trc : 'bt709',
        colorspace: typeof payload?.color?.colorspace === 'string' ? payload.color.colorspace : 'bt709',
        range: payload?.color?.range === 'pc' ? 'pc' : 'tv',
      },
      audioWavBytes,
    });
  },
);

ipcMain.handle(
  'atelier:ffmpeg-write-frame',
  async (
    event,
    payload: { sessionId?: unknown; rgbaBytes?: unknown; repeatCount?: unknown; frameIndex?: unknown },
  ) => {
    if (!isAuthorizedMainSender(event)) {
      return { ok: false, error: 'Unauthorized IPC sender' };
    }
    if (typeof payload?.sessionId !== 'string' || !(payload?.rgbaBytes instanceof Uint8Array)) {
      return { ok: false, error: 'Invalid FFmpeg frame payload' };
    }
    const repeatCount = Number(payload?.repeatCount);
    const frameIndex = Number(payload?.frameIndex);
    return writeFfmpegFrame(
      payload.sessionId,
      payload.rgbaBytes,
      Number.isFinite(repeatCount) ? repeatCount : 1,
      Number.isFinite(frameIndex) ? frameIndex : 0,
    );
  },
);

ipcMain.handle('atelier:ffmpeg-finish', async (event, sessionId: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof sessionId !== 'string') {
    return { ok: false, error: 'Unauthorized or invalid session ID' };
  }
  return finishFfmpegSession(sessionId);
});

ipcMain.handle('atelier:ffmpeg-abort', async (event, sessionId: unknown) => {
  if (!isAuthorizedMainSender(event) || typeof sessionId !== 'string') return false;
  return abortFfmpegSession(sessionId);
});

app.on('before-quit', () => {
  void lanSignaling.stop();
  for (const dir of lockedShotFolders) void releaseShotFolderLock(dir);
  void abortAllFfmpegSessions();
});

app.on('window-all-closed', () => {
  void lanSignaling.stop();
  pluginV3Bridge.killAll('Application closing.');
  shutdownMcp();
  stopCloudflareTunnel();
  stopLocalServer();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
