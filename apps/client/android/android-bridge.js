(() => {
  'use strict';
  // Lumina Drift Android bridge. Loaded before the app bundle by scripts/package-android.mjs.
  // Project saves prefer loopback. Videos go straight to bounded native staging.
  const BRIDGE = '/__lumina/bridge/';
  const TOKEN_HEADER = 'X-Lumina-Bridge-Token';
  const nativeFetch = window.fetch.bind(window);

  // ---- Network policy (mirrors NetworkPolicy.java) --------------------------------------------
  const LOCAL_SUFFIXES = ['.localhost', '.local', '.lan', '.home.arpa', '.internal', '.ts.net'];
  const parseIpv4 = (host) => {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    const out = [];
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const value = Number(part);
      if (value > 255) return null;
      out.push(value);
    }
    return out;
  };
  const normalizeHost = (raw) => {
    let host = String(raw || '').trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    const zone = host.indexOf('%');
    if (zone >= 0) host = host.slice(0, zone);
    return host.replace(/\.+$/, '');
  };
  const isLoopbackHost = (raw) => {
    const host = normalizeHost(raw);
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
    const ip = parseIpv4(host);
    return Boolean(ip && ip[0] === 127);
  };
  const isLocalHost = (raw) => {
    const host = normalizeHost(raw);
    if (!host) return false;
    if (isLoopbackHost(host)) return true;
    const ip = parseIpv4(host);
    if (ip) {
      return ip[0] === 10 || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] === 192 && ip[1] === 168)
        || (ip[0] === 169 && ip[1] === 254) || (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127);
    }
    if (host.includes(':')) {
      const head = host.split(':')[0];
      if (!/^[0-9a-f]{1,4}$/.test(head)) return false;
      const value = parseInt(head, 16);
      return (value & 0xfe00) === 0xfc00 || (value & 0xffc0) === 0xfe80;
    }
    if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host)) return false;
    if (!host.includes('.')) return true;
    return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
  };
  /** kind: 'secure' | 'loopback' | 'lan' | 'public-insecure' | 'other' */
  const classify = (input) => {
    let url;
    try {
      url = new URL(String(input), window.location.href);
    } catch {
      return { kind: 'other' };
    }
    if (url.protocol === 'https:' || url.protocol === 'wss:') return { kind: 'secure', url };
    if (url.protocol !== 'http:' && url.protocol !== 'ws:') return { kind: 'other', url };
    if (isLoopbackHost(url.hostname)) return { kind: 'loopback', url };
    return { kind: isLocalHost(url.hostname) ? 'lan' : 'public-insecure', url };
  };
  const insecureMessage = '公網伺服器必須使用 HTTPS／WSS 連線。';

  // ---- On-demand LAN mixed-content unlock -------------------------------------------------------
  let lanOpen = false;
  let lanPending;
  const unlockLan = (url) => {
    if (lanOpen) return Promise.resolve();
    if (!lanPending) {
      lanPending = nativeFetch(`${BRIDGE}network?url=${encodeURIComponent(url.origin)}`, { cache: 'no-store' })
        .then((response) => response.json().then((body) => {
          if (!response.ok || body.error) throw new Error(body.error || `HTTP ${response.status}`);
          if (body.mode === 'lan') lanOpen = true;
        }))
        .finally(() => { lanPending = undefined; });
    }
    return lanPending;
  };
  const urlOf = (input) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url);
  window.fetch = function luminaFetch(input, init) {
    const target = classify(urlOf(input));
    if (target.kind === 'public-insecure') return Promise.reject(new TypeError(insecureMessage));
    if (target.kind === 'lan' && !lanOpen) {
      return unlockLan(target.url).then(() => nativeFetch(input, init).catch((error) => {
        // The renderer may apply the new mixed-content setting a moment after the unlock reply.
        if (!(error instanceof TypeError)) throw error;
        return new Promise((resolve) => setTimeout(resolve, 60)).then(() => nativeFetch(input, init));
      }));
    }
    return nativeFetch(input, init);
  };
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function luminaOpen(method, url, ...rest) {
    this.__luminaTarget = classify(url);
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function luminaSend(body) {
    const target = this.__luminaTarget;
    if (target?.kind === 'public-insecure') throw new DOMException(insecureMessage, 'NetworkError');
    if (target?.kind === 'lan' && !lanOpen) {
      unlockLan(target.url).then(() => xhrSend.call(this, body), () => {
        this.dispatchEvent(new ProgressEvent('error'));
        this.dispatchEvent(new ProgressEvent('loadend'));
      });
      return undefined;
    }
    return xhrSend.call(this, body);
  };
  const NativeWebSocket = window.WebSocket;
  if (NativeWebSocket) {
    const LuminaWebSocket = function WebSocket(url, protocols) {
      const target = classify(url);
      if (target.kind === 'public-insecure') throw new DOMException(insecureMessage, 'SecurityError');
      // socket.io reconnects automatically if this first attempt races the unlock.
      if (target.kind === 'lan' && !lanOpen) unlockLan(target.url).catch(() => {});
      return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
    };
    LuminaWebSocket.prototype = NativeWebSocket.prototype;
    for (const key of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
      Object.defineProperty(LuminaWebSocket, key, { value: NativeWebSocket[key] });
    }
    window.WebSocket = LuminaWebSocket;
  }
  try {
    // Unlock early for the last room server so the first socket connection does not race.
    const stored = classify(window.localStorage.getItem('atelier_server_url') || '');
    if (stored.kind === 'lan') unlockLan(stored.url).catch(() => {});
  } catch {
    // localStorage unavailable
  }

  // ---- Loopback streaming save ------------------------------------------------------------------
  let configPromise;
  const loadConfig = () => {
    if (!configPromise) {
      configPromise = nativeFetch(`${BRIDGE}config`, { cache: 'no-store' })
        .then((response) => response.json().then((body) => {
          if (!response.ok || body.error || (!body.port && !body.hasNativeSave) || !body.token) throw new Error(body.error || '本機傳輸通道無法使用。');
          return body;
        }))
        .catch((error) => {
          configPromise = undefined;
          throw error;
        });
    }
    return configPromise;
  };
  const readJson = async (response) => {
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`本機傳輸通道回應異常（HTTP ${response.status}）。`);
    }
    if (!response.ok && !body.error) body.error = `HTTP ${response.status}`;
    if (body.error) throw new Error(body.error);
    return body;
  };
  const bridgeRequest = async (path, init = {}) => {
    const config = await loadConfig();
    const headers = new Headers(init.headers || {});
    headers.set(TOKEN_HEADER, config.token);
    const response = await nativeFetch(`http://127.0.0.1:${config.port}${path}`, {
      ...init, headers, cache: 'no-store', credentials: 'omit', mode: 'cors', redirect: 'error',
    });
    return readJson(response);
  };
  const progressListeners = new Map();
  window.addEventListener('lumina-native-save-progress', (event) => {
    const detail = event.detail || {};
    const listener = progressListeners.get(detail.session);
    if (!listener) return;
    const total = Math.max(1, Number(detail.total) || 1);
    const done = Math.min(total, Math.max(0, Number(detail.done) || 0));
    const fraction = done / total;
    // Streaming into native staging is the first half, the SAF write the second half.
    const percent = Math.round(detail.phase === 'write' ? 50 + fraction * 50 : fraction * 50);
    try {
      listener({ phase: detail.phase, done, total, percent });
    } catch {
      // Progress UI must never break the save.
    }
  });
  const isNetworkTransportError = (error) => error instanceof TypeError
    || /Failed to fetch|Load failed|NetworkError/i.test(String(error?.message || error));
  const toFriendlySaveError = (error) => {
    if (!isNetworkTransportError(error)) return error;
    const friendly = new Error('本機存檔通道無法連線。此功能為純本機存檔，無需聯網。請確認系統、VPN 或代理軟體未阻擋本機連線後再試。');
    friendly.luminaSaveErrorCode = 'LOOPBACK_BLOCKED';
    return friendly;
  };
  const nativeSave = (config, method, ...args) => {
    const raw = window.__luminaNativeSave[method](config.token, ...args);
    const result = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (result?.error) throw new Error(result.error);
    return result;
  };
  const withTransportFallback = async (config, request, fallback, loopback) => {
    if (loopback && !config.port) {
      if (window.__luminaNativeSave) return fallback();
      throw toFriendlySaveError(new TypeError());
    }
    try {
      return await request();
    } catch (error) {
      if (!isNetworkTransportError(error)) throw error;
      if (loopback && !lanOpen) {
        await unlockLan(new URL('http://127.0.0.1:' + config.port)).catch(() => {});
        try {
          return await request();
        } catch (retryError) {
          if (!isNetworkTransportError(retryError)) throw retryError;
        }
      }
      if (!window.__luminaNativeSave) throw toFriendlySaveError(error);
      return fallback();
    }
  };
  const sameOrigin = async (path) => readJson(await nativeFetch(BRIDGE + path, { cache: 'no-store' }));
  const waitForPicker = (config, ticket, useNative) => new Promise((resolve, reject) => {
    let timer;
    let finished = false;
    const poll = () => useNative ? nativeSave(config, 'pollPrepare', ticket)
      : withTransportFallback(config, () => sameOrigin('save-poll?ticket=' + encodeURIComponent(ticket)),
        () => nativeSave(config, 'pollPrepare', ticket), false);
    const finish = (result, error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      window.removeEventListener('lumina-native-save-prepared', onPrepared);
      if (error) reject(error);
      else resolve(result);
    };
    const onPrepared = ({ detail }) => {
      if (detail?.ticket !== ticket) return;
      finish(detail, detail.error ? new Error(detail.error) : null);
      // Consume the terminal ticket even when the event wins the race.
      Promise.resolve().then(poll).catch(() => {});
    };
    const check = async () => {
      if (finished) return;
      try {
        const result = await poll();
        if (finished) return;
        if (result.pending) timer = setTimeout(check, 800);
        else finish(result);
      } catch (error) {
        finish(null, error);
      }
    };
    window.addEventListener('lumina-native-save-prepared', onPrepared);
    timer = setTimeout(check, 800);
  });
  const prepareSave = async (config, blob, payload) => {
    const name = payload.defaultName || 'artwork.lumina';
    const params = new URLSearchParams({ name, size: String(blob.size) });
    if (payload.existingFilePath) params.set('existing', payload.existingFilePath);
    if (payload.onlyExisting) params.set('onlyExisting', '1');
    let useNative = false;
    const prepared = await withTransportFallback(config, () => config.hasBridgePrepare
      ? sameOrigin('save-prepare?' + params)
      : bridgeRequest('/v1/save/prepare?' + params, { method: 'POST' }), () => {
      useNative = true;
      return nativeSave(config, 'prepare', name, payload.existingFilePath || '', Boolean(payload.onlyExisting), blob.size);
    }, !config.hasBridgePrepare);
    return prepared.pending ? waitForPicker(config, prepared.ticket, useNative) : prepared;
  };
  const transferViaNativeChunks = async (config, session, blob) => {
    const chunkSize = 256 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, blob.size);
      const bytes = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
      if (bytes.byteLength !== end - offset) throw new Error('檔案讀取不完整。');
      let chunk = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        chunk += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      nativeSave(config, 'writeChunk', session, chunk, blob.size);
    }
    // Avoid blocking the WebView JS thread for the entire provider write.
    const result = config.hasBridgeCommit
      ? await readJson(await nativeFetch(BRIDGE + 'save-commit?' + new URLSearchParams({
          session, size: String(blob.size),
        }), { method: 'POST', headers: { [TOKEN_HEADER]: config.token }, cache: 'no-store' }))
      : nativeSave(config, 'commit', session, blob.size);
    return { saved: Boolean(result.saved), filePath: result.filePath };
  };
  let saving = false;
  const save = async (blob, payload = {}) => {
    if (saving) throw new Error('請等待目前的檔案儲存完成。');
    saving = true;
    let session;
    let config;
    try {
      config = await loadConfig();
      const prepared = await prepareSave(config, blob, payload);
      if (!prepared.session) return { saved: false };
      session = prepared.session;
      if (typeof payload.onProgress === 'function') progressListeners.set(session, payload.onProgress);
      const chunks = () => transferViaNativeChunks(config, session, blob);
      const video = /^video\//i.test(blob.type) || /\.(webm|mp4|mov)$/i.test(payload.defaultName || '');
      const result = video && window.__luminaNativeSave?.writeChunk
        ? await chunks()
        : await withTransportFallback(config, () => bridgeRequest(`/v1/save/${encodeURIComponent(session)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: blob,
          }), chunks, true);
      if (result.saved) session = undefined;
      return { saved: Boolean(result.saved), filePath: result.filePath };
    } catch (error) {
      throw toFriendlySaveError(error);
    } finally {
      if (session) {
        const discardHttp = () => bridgeRequest(`/v1/save/${encodeURIComponent(session)}`, { method: 'DELETE' }).catch(() => {});
        if (window.__luminaNativeSave?.discard) {
          try {
            nativeSave(config, 'discard', session);
          } catch {
            if (config.port) void discardHttp();
          }
        } else if (config.port) {
          void discardHttp();
        }
      }
      progressListeners.clear();
      saving = false;
    }
  };

  const syncInputPreferences = async (prefs = {}) => {
    const params = new URLSearchParams();
    if (prefs.pressureTouchToStylus !== undefined) {
      params.set('pressureTouchToStylus', prefs.pressureTouchToStylus ? '1' : '0');
    }
    const response = await nativeFetch(`${BRIDGE}input?${params}`, { cache: 'no-store' });
    return readJson(response);
  };
  const getInputDiagnostics = async () => {
    const response = await nativeFetch(`${BRIDGE}input-diag`, { cache: 'no-store' });
    return readJson(response);
  };
  const setExpressKeyConfig = async (cfg = {}) => {
    const params = new URLSearchParams();
    if (cfg.enabled !== undefined) params.set('enabled', cfg.enabled ? '1' : '0');
    if (cfg.capture !== undefined) params.set('capture', cfg.capture ? '1' : '0');
    if (Array.isArray(cfg.mappedIds)) params.set('ids', cfg.mappedIds.join(','));
    const response = await nativeFetch(`${BRIDGE}express-keys?${params}`, { cache: 'no-store' });
    return readJson(response);
  };
  const getExpressKeyDiagnostics = async () => {
    const response = await nativeFetch(`${BRIDGE}express-keys-diag`, { cache: 'no-store' });
    return readJson(response);
  };
  const controlUsbDial = async (action = 'status') => {
    const response = await nativeFetch(`${BRIDGE}usb-dial?action=${encodeURIComponent(action)}`, { cache: 'no-store' });
    return readJson(response);
  };
  const setStylusProConfig = async (cfg = {}) => {
    const params = new URLSearchParams();
    if (typeof cfg.parallaxMm === 'number') params.set('parallaxMm', String(cfg.parallaxMm));
    if (cfg.lowLatencyInk !== undefined) params.set('lowLatencyInk', cfg.lowLatencyInk ? '1' : '0');
    if (typeof cfg.horizonMs === 'number') params.set('horizonMs', String(cfg.horizonMs));
    if (typeof cfg.inkColor === 'string') params.set('inkColor', cfg.inkColor);
    if (typeof cfg.inkWidth === 'number') params.set('inkWidth', String(cfg.inkWidth));
    const response = await nativeFetch(`${BRIDGE}stylus-pro?${params}`, { cache: 'no-store' });
    return readJson(response);
  };
  const getNativeGamepadState = async (deadzone) => {
    const qs = typeof deadzone === 'number' ? `?deadzone=${encodeURIComponent(String(deadzone))}` : '';
    const response = await nativeFetch(`${BRIDGE}gamepad-state${qs}`, { cache: 'no-store' });
    return readJson(response);
  };
  try {
    const saved = window.localStorage.getItem('atelier_pressure_touch_as_stylus');
    if (saved === '1' || saved === 'true') {
      syncInputPreferences({ pressureTouchToStylus: true }).catch(() => {});
    }
    const savedExpress = JSON.parse(window.localStorage.getItem('atelier_tablet_express_keys_v1') || 'null');
    if (savedExpress && typeof savedExpress === 'object') {
      const ids = Array.isArray(savedExpress.bindings)
        ? savedExpress.bindings.map((b) => (b && typeof b.id === 'string' && b.actionId ? b.id : '')).filter(Boolean)
        : [];
      setExpressKeyConfig({ enabled: Boolean(savedExpress.enabled), capture: false, mappedIds: ids }).catch(() => {});
    }
  } catch {
    // localStorage unavailable
  }

  let beforeClose;
  const lanRequest = async (action, meta = {}) => {
    const query = new URLSearchParams({ action });
    for (const key of ['roomCode', 'title', 'hostName', 'onlineCount', 'maxMembers', 'hasPassword', 'timeoutMs']) {
      if (meta[key] != null) query.set(key, String(meta[key]));
    }
    const result = await readJson(await nativeFetch(`${BRIDGE}lan-signaling?${query}`, { cache: 'no-store' }));
    // Complete the asynchronous permission change before the caller constructs a WebSocket.
    const origins = Array.isArray(result) ? result.map((room) => room.signalingUrl) : [result.primaryUrl];
    for (const origin of origins) {
      if (!origin) continue;
      const target = classify(origin);
      if (target.kind === 'lan') {
        await unlockLan(target.url);
        break;
      }
    }
    return result;
  };

  const cloudControl = async (action, params = {}) => {
    const config = await loadConfig();
    const query = new URLSearchParams({ action, ...params });
    const response = await nativeFetch(BRIDGE + 'cloud-sync?' + query, {
      cache: 'no-store', headers: { 'X-Lumina-Cloud': config.token },
    });
    const { value } = await readJson(response);
    if (value?.error) throw new Error(value.error);
    return value;
  };
  const cloudPick = async () => {
    const { ticket } = await cloudControl('pickStart');
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const result = await cloudControl('pickPoll', { id: ticket });
      if (!result?.pending) return result;
    }
  };
  const cloudTransfer = async (action, name, data, type = 'application/octet-stream') => {
    const config = await loadConfig();
    const id = nativeSave(config, 'cloudStart');
    const step = 131072;
    const limit = 512 * 1024 * 1024;
    try {
      if (action === 'write' || action === 'upload') {
        if (typeof data === 'string') {
          if (data.length > Math.ceil(limit / 3) * 4) throw new Error('File exceeds 512 MB');
          data = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        }
        if (!(data instanceof Uint8Array) || data.length > limit) throw new Error('Invalid transfer size');
        for (let offset = 0; offset < data.length; offset += step) {
          let chunk = '';
          for (let i = offset; i < Math.min(offset + step, data.length); i += 8192)
            chunk += String.fromCharCode.apply(null, data.subarray(i, i + 8192));
          nativeSave(config, 'cloudAppend', id, chunk);
          if (offset % (step * 8) === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }
        return await cloudControl(action, { name, id, size: data.length, type });
      }
      const size = await cloudControl(action, { name, id });
      if (!Number.isSafeInteger(size) || size < 0 || size > limit) throw new Error('Invalid transfer size');
      const bytes = new Uint8Array(size);
      for (let offset = 0; offset < size; offset += step) {
        const chunk = nativeSave(config, 'cloudChunk', id, offset);
        if (chunk.length !== Math.min(step, size - offset)) throw new Error('Incomplete transfer');
        for (let i = 0; i < chunk.length; i++) bytes[offset + i] = chunk.charCodeAt(i);
        if (offset % (step * 8) === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
      return bytes;
    } finally {
      nativeSave(config, 'cloudDiscard', id);
    }
  };

  window.atelierMobile = {
    cloudSync: {
      encryptedConfig: true,
      folder: {
        pick: cloudPick,
        getStatus: () => cloudControl('getStatus'),
        clear: () => cloudControl('clear'),
        test: () => cloudControl('test'),
        list: () => cloudControl('list'),
        read: name => cloudTransfer('read', name),
        write: (name, data) => cloudTransfer('write', name, data),
        remove: name => cloudControl('remove', { name }),
      },
      webdav: {
        getConfig: () => cloudControl('getConfig'),
        saveConfig: async config => nativeSave(await loadConfig(), 'cloudConfig', JSON.stringify(config)),
        clearConfig: () => cloudControl('clearConfig'),
        test: () => cloudControl('davTest'),
        list: () => cloudControl('davList'),
        download: name => cloudTransfer('download', name),
        upload: (name, data, type) => cloudTransfer('upload', name, data, type),
        remove: name => cloudControl('davRemove', { name }),
      },
    },
    lanSignaling: {
      start: async (meta) => lanRequest('start', meta),
      update: async (meta) => lanRequest('update', meta),
      stop: async () => { await lanRequest('stop'); },
      getStatus: async () => lanRequest('status'),
      discover: async (timeoutMs) => lanRequest('discover', { timeoutMs }),
    },
    isAndroid: true,
    bridgeVersion: 3,
    getStorageDirectory: async () => {
      const response = await nativeFetch(`${BRIDGE}storage`, { cache: 'no-store' });
      return (await readJson(response)).path;
    },
    saveLuminaFile: async ({ data, onProgress, ...payload }) =>
      save(data instanceof Blob ? data : new Blob([data]), { ...payload, onProgress }),
    prepareServerOrigin: async (url) => {
      const target = classify(url);
      if (target.kind === 'public-insecure') throw new Error(insecureMessage);
      if (target.kind === 'lan') await unlockLan(target.url);
    },
    setInputPreferences: syncInputPreferences,
    getInputDiagnostics,
    setExpressKeyConfig,
    getExpressKeyDiagnostics,
    controlUsbDial,
    setStylusProConfig,
    getNativeGamepadState,
    onBeforeClose(callback) {
      beforeClose = callback;
      return () => { if (beforeClose === callback) beforeClose = undefined; };
    },
  };
  Object.defineProperty(window, '__luminaAndroidBridgePolicy', {
    value: Object.freeze({ isLocalHost, isLoopbackHost, classify: (url) => classify(url).kind }),
  });
  window.addEventListener('lumina-prepare-close', async () => {
    let error;
    try {
      await beforeClose?.();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    const query = error === undefined ? '' : `?error=${encodeURIComponent(error)}`;
    nativeFetch(`${BRIDGE}close${query}`, { method: 'POST', cache: 'no-store' }).catch(() => {});
  });
  const isDownloadUrl = (href) => /^(blob:|data:)/.test(href);
  const saveDownload = async (href, defaultName) => {
    try {
      const response = await nativeFetch(href);
      if (!response.ok) throw new TypeError();
      const blob = await response.blob();
      await save(blob, { defaultName: defaultName || 'artwork.png' });
    } catch (error) {
      const friendly = toFriendlySaveError(error);
      const message = friendly instanceof Error ? friendly.message : String(friendly);
      window.dispatchEvent(new CustomEvent('lumina-native-download-error', {
        detail: friendly?.luminaSaveErrorCode ? { code: friendly.luminaSaveErrorCode, message } : message,
      }));
    }
  };
  document.addEventListener('click', (event) => {
    const anchor = event.target.closest?.('a[download]');
    if (!anchor || !isDownloadUrl(anchor.href)) return;
    event.preventDefault();
    void saveDownload(anchor.href, anchor.download);
  }, true);
  const Anchor = typeof HTMLAnchorElement === 'function' ? HTMLAnchorElement : null;
  if (Anchor) {
    const nativeAnchorClick = Anchor.prototype.click;
    Anchor.prototype.click = function () {
      if (!this.isConnected && this.hasAttribute('download') && isDownloadUrl(this.href)) {
        // Start fetching before the caller can revoke the object URL.
        void saveDownload(this.href, this.download);
        return;
      }
      nativeAnchorClick.call(this);
    };
  }
})();
