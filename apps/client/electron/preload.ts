import type { McpServerStatus } from './mcpServer';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { WinTabUpdate } from './tabletProtocol';
import type { LanSignalingRoomMeta } from './lanSignaling';
import type { WebDavConfig } from './cloudSync';

type ProjectSaveFormat = 'lumina' | 'psd' | 'ora';

const tabletListeners = new Set<(update: WinTabUpdate) => void>();
let beforeClose: (() => Promise<'close' | 'cancel' | void>) | undefined;
ipcRenderer.on('lumina:prepare-close', async () => {
  try {
    const decision = await beforeClose?.();
    if (decision === 'cancel') {
      ipcRenderer.send('lumina:close-ready', { action: 'cancel' });
    } else {
      ipcRenderer.send('lumina:close-ready', { action: 'close' });
    }
  } catch (error) {
    ipcRenderer.send('lumina:close-ready', {
      action: 'close',
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
if (process.platform === 'win32') {
  ipcRenderer.once('atelier:tablet-port', (event) => {
    const port = event.ports[0];
    port.onmessage = event => {
      for (const listener of tabletListeners) listener(event.data);
    };
  });
  ipcRenderer.send('atelier:tablet-connect');
}

contextBridge.exposeInMainWorld('atelierDesktop', {
  cloudSync: {
    encryptedConfig: true,
    folder: {
      pick: () => ipcRenderer.invoke('atelier:cloud-sync-folder-pick'),
      getStatus: () => ipcRenderer.invoke('atelier:cloud-sync-folder-status'),
      clear: () => ipcRenderer.invoke('atelier:cloud-sync-folder-clear'),
      test: () => ipcRenderer.invoke('atelier:cloud-sync-folder-test'),
      list: () => ipcRenderer.invoke('atelier:cloud-sync-folder-list'),
      read: (name: string) => ipcRenderer.invoke('atelier:cloud-sync-folder-read', name),
      write: (name: string, data: Uint8Array | string) => ipcRenderer.invoke('atelier:cloud-sync-folder-write', name, data),
      remove: (name: string) => ipcRenderer.invoke('atelier:cloud-sync-folder-remove', name),
    },
    webdav: {
      getConfig: () => ipcRenderer.invoke('atelier:cloud-sync-webdav-get-config'),
      saveConfig: (config: WebDavConfig) => ipcRenderer.invoke('atelier:cloud-sync-webdav-save-config', config),
      clearConfig: () => ipcRenderer.invoke('atelier:cloud-sync-webdav-clear-config'),
      test: () => ipcRenderer.invoke('atelier:cloud-sync-webdav-test'),
      list: () => ipcRenderer.invoke('atelier:cloud-sync-webdav-list'),
      download: (name: string) => ipcRenderer.invoke('atelier:cloud-sync-webdav-download', name),
      upload: (name: string, data: Uint8Array | string, contentType?: string) => ipcRenderer.invoke('atelier:cloud-sync-webdav-upload', name, data, contentType),
      remove: (name: string) => ipcRenderer.invoke('atelier:cloud-sync-webdav-remove', name),
    },
  },
  lanSignaling: {
    start: (meta: LanSignalingRoomMeta) => ipcRenderer.invoke('atelier:lan-signaling-start', meta),
    update: (meta: Partial<LanSignalingRoomMeta>) => ipcRenderer.invoke('atelier:lan-signaling-update', meta),
    stop: () => ipcRenderer.invoke('atelier:lan-signaling-stop'),
    getStatus: () => ipcRenderer.invoke('atelier:lan-signaling-status'),
    discover: (timeoutMs?: number) => ipcRenderer.invoke('atelier:lan-signaling-discover', timeoutMs),
  },
  isElectron: true,
  platform: process.platform,
  arch: process.arch,
  portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
  linuxPackage: process.env.APPIMAGE ? 'appimage' : (process.platform === 'linux' ? 'deb' : null),
  showUpdateNotification: (payload: { title: string; body: string; releaseUrl: string }): Promise<boolean> =>
    ipcRenderer.invoke('atelier:show-update-notification', payload),
  /** Bytes used by this window, and free and installed on the computer */
  memory: async () => {
    const { private: own } = await process.getProcessMemoryInfo();
    const { free, total } = process.getSystemMemoryInfo();
    return { process: own * 1024, free: free * 1024, total: total * 1024 };
  },
  fonts: {
    listLocal: (force?: boolean) => ipcRenderer.invoke('fonts:listLocal', force) as Promise<string[]>,
  },
  tablet: process.platform === 'win32' ? {
    configure: (enabled: boolean) => ipcRenderer.send('atelier:wintab-configure', enabled),
    subscribe: (callback: (update: WinTabUpdate) => void) => {
      tabletListeners.add(callback);
      return () => tabletListeners.delete(callback);
    },
  } : undefined,
  setTitleBarTheme: (payload: { color: string; symbolColor: string; backgroundColor?: string }) =>
    ipcRenderer.invoke('atelier:set-titlebar-theme', payload),
  getFullscreen: (): Promise<boolean> => ipcRenderer.invoke('atelier:window-get-fullscreen'),
  setFullscreen: (next: boolean): Promise<boolean> => ipcRenderer.invoke('atelier:window-set-fullscreen', Boolean(next)),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('atelier:window-toggle-fullscreen'),
  onFullscreenChange: (callback: (isFullscreen: boolean) => void) => {
    const handler = (_event: unknown, isFullscreen: boolean) => callback(isFullscreen);
    ipcRenderer.on('atelier:fullscreen-changed', handler);
    return () => { ipcRenderer.removeListener('atelier:fullscreen-changed', handler); };
  },
  auth: {
    isAvailable: () => ipcRenderer.invoke('atelier:auth-available') as Promise<boolean>,
    getSaved: (origin: string) =>
      ipcRenderer.invoke('atelier:auth-get-saved', origin) as Promise<{ username: string; password: string } | null>,
    saveCredentials: (origin: string, username: string, password: string) =>
      ipcRenderer.invoke('atelier:auth-save-credentials', origin, username, password) as Promise<boolean>,
    clearCredentials: (origin: string) =>
      ipcRenderer.invoke('atelier:auth-clear-credentials', origin) as Promise<boolean>,
  },
  server: {
    getStatus: () => ipcRenderer.invoke('atelier:get-server-status'),
    start: () => ipcRenderer.invoke('atelier:start-server'),
    stop: () => ipcRenderer.invoke('atelier:stop-server'),
    getNetworkAddresses: () => ipcRenderer.invoke('atelier:get-network-ips'),
    startTunnel: () => ipcRenderer.invoke('atelier:start-tunnel'),
    stopTunnel: () => ipcRenderer.invoke('atelier:stop-tunnel'),
    getTunnelStatus: () => ipcRenderer.invoke('atelier:get-tunnel-status'),
    onTunnelStatus: (callback: (url: string | null) => void) => {
      const handler = (_event: unknown, url: string | null) => callback(url);
      ipcRenderer.on('atelier:tunnel-status', handler);
      return () => ipcRenderer.removeListener('atelier:tunnel-status', handler);
    },
  },
  pickProjectSavePath: (payload: { defaultName: string; preferredFormat?: ProjectSaveFormat; onlyFormat?: boolean }) =>
    ipcRenderer.invoke('lumina:pick-save-path', payload) as Promise<{ canceled: boolean; filePath?: string }>,
  nextIncrementalSavePath: (existingFilePath: string) =>
    ipcRenderer.invoke('lumina:incremental-save-path', existingFilePath) as Promise<{ ok: boolean; filePath?: string }>,
  pickLinkedImage: (projectFilePath?: string | null) =>
    ipcRenderer.invoke('lumina:pick-linked-image', projectFilePath ?? null) as Promise<{
      canceled: boolean;
      fileName?: string;
      relativePath?: string;
      mimeType?: string;
      lastModified?: number;
      data?: Uint8Array;
    }>,
  readLinkedImage: (payload: { projectFilePath: string; relativePath: string }) =>
    ipcRenderer.invoke('lumina:read-linked-image', payload) as Promise<{
      ok: boolean;
      fileName?: string;
      mimeType?: string;
      lastModified?: number;
      data?: Uint8Array;
    }>,
  pickShotFolder: (payload: { defaultName: string }) =>
    ipcRenderer.invoke('lumina:pick-shot-folder', payload) as Promise<{ canceled: boolean; filePath?: string; error?: string }>,
  shotFolderDigests: (projectPath: string) =>
    ipcRenderer.invoke('lumina:shot-folder-digests', projectPath) as Promise<{ digests: Record<string, string> }>,
  writeShotFolder: (payload: {
    projectPath: string;
    projectJson: string;
    previewPng?: Uint8Array;
    groups: Array<{ dir: string; digest: string; files: Array<{ path: string; data: Uint8Array }> }>;
    keepDirs: string[];
    digests: Record<string, string>;
  }) => ipcRenderer.invoke('lumina:write-shot-folder', payload) as Promise<{ saved: boolean; filePath?: string; error?: string; lockHost?: string; lockSameComputer?: boolean }>,
  saveLuminaFile: (payload: {
    defaultName: string;
    existingFilePath?: string;
    onlyExisting?: boolean;
    format?: ProjectSaveFormat;
    data: Uint8Array;
  }) => ipcRenderer.invoke('lumina:save-file', payload),
  saveLuminaNative: (payload: {
    defaultName: string;
    existingFilePath?: string;
    onlyExisting?: boolean;
    mimetype: string;
    previewPngBytes?: Uint8Array;
    hierarchyJson: string;
    vectorsJson: string;
    animationJson: string;
    projectJson: string;
    changedLayers: Array<{ layerId: string; tiles: Array<{ col: number; row: number; width: number; height: number; bitDepth?: 8 | 16; compression: 'raw' | 'lz4' | 'ltile'; data: Uint8Array }> }>;
    reuseLayerIds?: string[];
    expectedSourceFingerprint?: string;
    extraEntries?: Array<{ name: string; data: Uint8Array | string; compression: 'STORE' | 'DEFLATE' }>;
  }) => ipcRenderer.invoke('lumina:save-file-native', payload),
  readParsedLuminaFile: (filePath: string) => ipcRenderer.invoke('lumina:read-parsed-file', filePath),
  getStorageDirectory: () => ipcRenderer.invoke('lumina:storage-directory') as Promise<string>,
  clipboard: {
    /** Transparent PNG bytes onto the system clipboard (nativeImage keeps the alpha for other apps) */
    writePng: (data: Uint8Array) => ipcRenderer.invoke('atelier:clipboard-write-png', data) as Promise<boolean>,
  },
  autosave: {
    getDefaultDir: () => ipcRenderer.invoke('atelier:autosave-get-default-dir') as Promise<string>,
    /** Animation project autosave folder: last digests, and a write of the shots that changed */
    shotFolderDigests: (payload: { directory?: string; folderName: string }) =>
      ipcRenderer.invoke('atelier:autosave-shot-digests', payload) as Promise<{ digests: Record<string, string> }>,
    writeShotFolder: (payload: unknown) =>
      ipcRenderer.invoke('atelier:autosave-write-shot-folder', payload) as Promise<{ saved: boolean; filePath?: string; error?: string }>,
    pickDir: (currentDir?: string) =>
      ipcRenderer.invoke('atelier:autosave-pick-dir', { currentDir }) as Promise<{ canceled: boolean; dirPath?: string }>,
    openDir: (dirPath?: string) =>
      ipcRenderer.invoke('atelier:autosave-open-dir', dirPath) as Promise<{ ok: boolean; dirPath?: string; error?: string }>,
    writeBackup: (payload: { directory?: string; fileName: string; data: Uint8Array }) =>
      ipcRenderer.invoke('atelier:autosave-write', payload) as Promise<{ saved: boolean; filePath?: string; error?: string }>,
    /** P1: the timestamped backups in the autosave folder (one picture when `stem` is given), newest first */
    listVersions: (payload: { directory?: string; stem?: string }) =>
      ipcRenderer.invoke('atelier:autosave-list', payload) as Promise<{
        ok: boolean;
        dirPath?: string;
        versions: Array<{ fileName: string; stem: string; at: number; size: number; legacy: boolean }>;
        error?: string;
      }>,
    readVersion: (payload: { directory?: string; fileName: string }) =>
      ipcRenderer.invoke('atelier:autosave-read', payload) as Promise<{ ok: boolean; data?: Uint8Array; error?: string }>,
  },
  onBeforeClose: (callback: () => Promise<'close' | 'cancel' | void>) => {
    beforeClose = callback;
    return () => {
      if (beforeClose === callback) beforeClose = undefined;
    };
  },
  findClipVideo: (payload: { clipPath: string; recorded: string }) =>
    ipcRenderer.invoke('lumina:find-clip-video', payload) as Promise<{ ok: boolean; filePath?: string }>,
  readClipVideo: (payload: { clipPath: string; recorded: string }) =>
    ipcRenderer.invoke('lumina:read-clip-video', payload) as Promise<{
      ok: boolean;
      fileName?: string;
      mimeType?: string;
      data?: Uint8Array;
    }>,
  openLuminaFile: () => ipcRenderer.invoke('lumina:open-file'),
  getPathForFile: async (file: File) => {
    // Only paths resolved by Electron from a user-provided File can reach this IPC.
    const filePath = webUtils.getPathForFile(file);
    if (/\.(lumina|psd|ora|clip)$/i.test(filePath)) await ipcRenderer.invoke('lumina:bind-dropped-project', filePath);
    return filePath;
  },
  exportFolder: {
    pickDirectory: (title?: string) =>
      ipcRenderer.invoke('atelier:export-pick-directory', { title }) as Promise<{
        canceled: boolean;
        dirId?: string;
        dirPath?: string;
      }>,
    writeFile: (dirId: string, fileName: string, data: Uint8Array) =>
      ipcRenderer.invoke('atelier:export-write-file', { dirId, fileName, data }) as Promise<{
        ok: boolean;
        filePath?: string;
        error?: string;
      }>,
    deleteFile: (dirId: string, fileName: string) =>
      ipcRenderer.invoke('atelier:export-delete-file', { dirId, fileName }) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    closeDirectory: (dirId: string) =>
      ipcRenderer.invoke('atelier:export-close-directory', dirId) as Promise<boolean>,
  },
  ffmpeg: {
    probe: (customPath?: string) =>
      ipcRenderer.invoke('atelier:ffmpeg-probe', { customPath }) as Promise<{
        available: boolean;
        path?: string;
        version?: string;
        encoders: { prores_ks: boolean; dnxhd: boolean; libvpx_vp9: boolean; png: boolean };
        error?: string;
      }>,
    pickExecutable: () =>
      ipcRenderer.invoke('atelier:ffmpeg-pick-executable') as Promise<{
        canceled: boolean;
        filePath?: string;
        probe?: {
          available: boolean;
          path?: string;
          version?: string;
          encoders: { prores_ks: boolean; dnxhd: boolean; libvpx_vp9: boolean; png: boolean };
          error?: string;
        };
      }>,
    start: (payload: {
      exePath: string;
      fileId?: string;
      dirId?: string;
      fileName?: string;
      width: number;
      height: number;
      fps: number;
      format: 'prores-422-hq' | 'prores-4444' | 'dnxhr-hqx';
      color: { primaries: string; trc: string; colorspace: string; range: 'tv' | 'pc' };
      audioWavBytes?: Uint8Array;
    }) =>
      ipcRenderer.invoke('atelier:ffmpeg-start', payload) as Promise<{
        ok: boolean;
        sessionId?: string;
        error?: string;
      }>,
    writeFrame: (payload: {
      sessionId: string;
      rgbaBytes: Uint8Array;
      repeatCount: number;
      frameIndex: number;
    }) =>
      ipcRenderer.invoke('atelier:ffmpeg-write-frame', payload) as Promise<{
        ok: boolean;
        failedFrameIndex?: number;
        error?: string;
      }>,
    finish: (sessionId: string) =>
      ipcRenderer.invoke('atelier:ffmpeg-finish', sessionId) as Promise<{
        ok: boolean;
        filePath?: string;
        error?: string;
      }>,
    abort: (sessionId: string) =>
      ipcRenderer.invoke('atelier:ffmpeg-abort', sessionId) as Promise<boolean>,
  },
  exportFile: {
    pickSavePath: (payload: { title?: string; defaultName: string; extension: string; filterName?: string }) =>
      ipcRenderer.invoke('atelier:export-pick-save-file', payload) as Promise<{
        canceled: boolean;
        fileId?: string;
        filePath?: string;
      }>,
    writePickedFile: (payload: { fileId: string; data: Uint8Array }) =>
      ipcRenderer.invoke('atelier:export-write-picked-file', payload) as Promise<{
        saved: boolean;
        filePath?: string;
        error?: string;
      }>,
    save: (payload: { title?: string; defaultName: string; extension: string; filterName?: string; data: Uint8Array }) =>
      ipcRenderer.invoke('atelier:export-save-file', payload) as Promise<{
        saved: boolean;
        canceled?: boolean;
        filePath?: string;
        error?: string;
      }>,
  },
  pluginV3: {
    listProfiles: () => ipcRenderer.invoke('atelier:plugin-v3-list-profiles'),
    pickExecutable: () => ipcRenderer.invoke('atelier:plugin-v3-pick-exe'),
    saveToolProfile: (input: {
      id: string;
      label: string;
      executablePath: string;
      argTemplate?: string[];
      expectsOutputFile?: boolean;
      timeoutMs?: number;
    }) => ipcRenderer.invoke('atelier:plugin-v3-save-tool', input),
    removeToolProfile: (id: string) => ipcRenderer.invoke('atelier:plugin-v3-remove-tool', id),
    invokeTool: (req: {
      runId?: string;
      toolId: string;
      args?: Record<string, unknown>;
      stdinText?: string;
      inputFileName?: string;
      inputBytes?: Uint8Array;
      outputFileName?: string;
      timeoutMs?: number;
    }) => ipcRenderer.invoke('atelier:plugin-v3-invoke-tool', req),
    abortRun: (runId: string) => ipcRenderer.invoke('atelier:plugin-v3-abort-run', runId),
    killAll: () => ipcRenderer.invoke('atelier:plugin-v3-kill-all'),
    mcpServer: {
      setConfig: (config: { autoStart?: boolean; preferredPort?: number; persistWrite?: boolean }): Promise<McpServerStatus> =>
        ipcRenderer.invoke('atelier:plugin-v3-mcp-server-set-config', config),
      getStatus: (): Promise<McpServerStatus | null> => ipcRenderer.invoke('atelier:plugin-v3-mcp-server-status'),
      start: (options?: { port?: number; allowWrite?: boolean }): Promise<McpServerStatus> =>
        ipcRenderer.invoke('atelier:plugin-v3-mcp-server-start', options),
      stop: (): Promise<McpServerStatus | null> => ipcRenderer.invoke('atelier:plugin-v3-mcp-server-stop'),
      setAllowWrite: (allowWrite: boolean): Promise<McpServerStatus | null> =>
        ipcRenderer.invoke('atelier:plugin-v3-mcp-server-set-write', allowWrite),
      rotateToken: (): Promise<McpServerStatus | null> => ipcRenderer.invoke('atelier:plugin-v3-mcp-server-rotate-token'),
      onCanvasRequest: (
        callback: (payload: {
          requestId: string;
          toolName: string;
          args: Record<string, unknown>;
          allowWrite: boolean;
        }) => void,
      ) => {
        const handler = (
          _event: unknown,
          payload: { requestId: string; toolName: string; args: Record<string, unknown>; allowWrite: boolean },
        ) => callback(payload);
        ipcRenderer.on('lumina:mcp-canvas-request', handler);
        return () => {
          ipcRenderer.removeListener('lumina:mcp-canvas-request', handler);
        };
      },
      sendCanvasResponse: (payload: { requestId: string; ok: boolean; result?: unknown; error?: string }) => {
        ipcRenderer.send('lumina:mcp-canvas-response', payload);
      },
    },
    mcpClient: {
      saveProfile: (input: { id: string; label: string; endpointUrl: string; bearerToken?: string }) =>
        ipcRenderer.invoke('atelier:plugin-v3-save-mcp-client', input),
      removeProfile: (id: string) => ipcRenderer.invoke('atelier:plugin-v3-remove-mcp-client', id),
      call: (payload: { serverId: string; method: string; params?: unknown; timeoutMs?: number }) =>
        ipcRenderer.invoke('atelier:plugin-v3-mcp-client-call', payload),
    },
  },
  /** 獨立視窗: a panel window was moved (released) somewhere on screen */
  onPopoutMoved: (callback: (payload: { name: string; bounds: { x: number; y: number; width: number; height: number } }) => void) => {
    const handler = (_event: unknown, payload: { name: string; bounds: { x: number; y: number; width: number; height: number } }) => callback(payload);
    ipcRenderer.on('atelier:popout-moved', handler);
    return () => {
      ipcRenderer.removeListener('atelier:popout-moved', handler);
    };
  },
  consumePendingLumina: () => ipcRenderer.invoke('lumina:consume-pending'),
  onOpenLumina: (
    callback: (payload: { filePath: string; data: Uint8Array }) => void
  ) => {
    const handler = (_event: unknown, payload: { filePath: string; data: Uint8Array }) =>
      callback(payload);
    ipcRenderer.on('lumina:open-file-event', handler);
    return () => {
      ipcRenderer.removeListener('lumina:open-file-event', handler);
    };
  },
});
