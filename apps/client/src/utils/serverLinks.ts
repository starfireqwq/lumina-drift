// Keep the authority checks in sync with the signaling worker's isSafePublicHttpsUrl.
export function normalizePublicHttpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https:\/\/[^/]/i.test(value)
    || /[\s\\?#\u0000-\u001f\u007f]/.test(value) || value.split('/')[2].includes('@')) return null;
  try {
    const parsed = new URL(value);
    const { hostname, protocol, username, password } = parsed;
    if (protocol !== 'https:' || username || password || hostname.length > 253
      || /(?:^|\.)(?:localhost|local|internal|localdomain|lan|home\.arpa)$/i.test(hostname)
      || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) return null;
    return parsed.origin;
  } catch { return null; }
}

export function parseServerLink(raw: string): URL | null {
  const value = raw.trim();
  if (!value || /[\s\\]/.test(value)) return null;
  const hasHttp = /^https?:\/\//i.test(value);
  if (!hasHttp && /^[a-z][a-z\d+.-]*:\/\//i.test(value)) return null;
  try {
    const url = new URL(hasHttp ? value : `http://${value}`);
    if (url.username || url.password) return null;
    if (!hasHttp && !url.port && publicServerOrigin(url.origin)) {
      url.protocol = 'https:';
    }
    return url;
  } catch {
    return null;
  }
}

/**
 * Resolves the actual backend server origin from a pasted link.
 * If a user pastes a fixed web portal share link (?server=https://...), unwraps the inner server origin
 * so desktop and Android apps connect directly to the host server while still reading ?room=.
 */
export function resolveServerTargetOrigin(raw: string): string | null {
  const parsed = parseServerLink(raw);
  if (!parsed) return null;
  const nested = parsed.searchParams.get('server');
  if (nested) {
    const inner = parseServerLink(nested);
    if (inner && inner.origin !== parsed.origin) {
      return inner.origin;
    }
  }
  return parsed.origin;
}

export function publicServerOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.replace(/\.$/, '');
    if (/\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)) return null;
    if (host.startsWith('[')) {
      // Global unicast IPv6 addresses begin with 2 or 3.
      return /^\[[23]/.test(host) ? url.origin : null;
    }
    if (!host.includes('.')) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [first, second] = host.split('.').map(Number);
      if (first === 0 || first === 10 || first === 127 || first >= 224 ||
        (first === 100 && second >= 64 && second <= 127) ||
        (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168)) return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function isLoopbackServer(value: string): boolean {
  const host = parseServerLink(value)?.hostname;
  return Boolean(host && (host === 'localhost' || host === '[::1]' || /^127\./.test(host)));
}

const WEB_PORTAL_STORAGE_KEY = 'atelier_web_portal_url';
const WEB_PORTAL_OFF = '__off__';
export const WEB_PORTAL_EVENT = 'atelier:web-portal-changed';

export const DEFAULT_WEB_PORTAL_URL: string = (() => {
  try {
    const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.VITE_DEFAULT_WEB_PORTAL_URL;
    if (envVal && envVal.trim()) return envVal.trim();
  } catch {
    // non-Vite runtime (e.g. tsx checks)
  }
  return 'https://starfireqwq.github.io/lumina-drift/';
})();

function normalizePortalUrl(raw: string): string {
  const parsed = parseServerLink(raw);
  if (!parsed || parsed.protocol !== 'https:') return '';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function getWebPortalUrl(): string {
  if (typeof localStorage === 'undefined') return normalizePortalUrl(DEFAULT_WEB_PORTAL_URL);
  const stored = localStorage.getItem(WEB_PORTAL_STORAGE_KEY);
  if (stored === WEB_PORTAL_OFF) return '';
  if (stored && stored.trim()) return normalizePortalUrl(stored);
  return normalizePortalUrl(DEFAULT_WEB_PORTAL_URL);
}

export function setWebPortalUrl(raw: string): string {
  const trimmed = raw.trim();
  let result = '';
  if (!trimmed) {
    if (typeof localStorage !== 'undefined') localStorage.setItem(WEB_PORTAL_STORAGE_KEY, WEB_PORTAL_OFF);
    result = '';
  } else {
    const normalized = normalizePortalUrl(trimmed);
    if (!normalized) return getWebPortalUrl();
    if (typeof localStorage !== 'undefined') {
      if (normalized === normalizePortalUrl(DEFAULT_WEB_PORTAL_URL)) {
        localStorage.removeItem(WEB_PORTAL_STORAGE_KEY);
      } else {
        localStorage.setItem(WEB_PORTAL_STORAGE_KEY, normalized);
      }
    }
    result = normalized;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(WEB_PORTAL_EVENT));
  }
  return result;
}

export function resetWebPortalUrl(): string {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(WEB_PORTAL_STORAGE_KEY);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WEB_PORTAL_EVENT));
  return normalizePortalUrl(DEFAULT_WEB_PORTAL_URL);
}

export function buildRoomShareUrl(
  baseUrl: string,
  canvasId?: string | null,
  preview?: string,
  webPortalUrl?: string | null
): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const hasRoom = Boolean(canvasId && !/^(offline-|local_)/.test(canvasId));
  const parsedBase = parseServerLink(trimmed);
  const resolvedPortal =
    webPortalUrl === undefined ? getWebPortalUrl() : webPortalUrl ? normalizePortalUrl(webPortalUrl) : '';
  const defaultPortal = normalizePortalUrl(DEFAULT_WEB_PORTAL_URL);
  const isPublicHttps = Boolean(
    parsedBase &&
    parsedBase.protocol === 'https:' &&
    publicServerOrigin(parsedBase.origin)
  );

  // If the user configured a CUSTOM (non-default) HTTPS web portal, wrap via ?server= directly.
  // When using the default official portal, share the host's public HTTPS URL directly so social
  // link-preview crawlers (Discord / LINE / Telegram) fetch live room canvas OG thumbnails from the
  // host server, while real browsers are seamlessly 302-redirected by the host server to the fixed
  // web portal (?server=<origin>) for automatic ECDSA re-login.
  if (isPublicHttps && parsedBase && resolvedPortal && resolvedPortal !== defaultPortal) {
    try {
      const portal = new URL(resolvedPortal);
      if (portal.origin !== parsedBase.origin) {
        portal.searchParams.set('server', parsedBase.origin);
        if (hasRoom && canvasId) portal.searchParams.set('room', canvasId);
        if (hasRoom && preview) portal.searchParams.set('preview', preview);
        return portal.toString();
      }
    } catch {
      // fall back to direct URL
    }
  }

  // If the user explicitly disabled the web portal for a public HTTPS server, append ?direct=1
  // so the host server skips its default 302 portal redirect.
  const appendDirectFlag = isPublicHttps && !resolvedPortal;

  if ((!hasRoom || !canvasId) && !appendDirectFlag) return trimmed;
  const params = new URLSearchParams();
  if (hasRoom && canvasId) params.set('room', canvasId);
  if (hasRoom && preview) params.set('preview', preview);
  if (appendDirectFlag) params.set('direct', '1');
  try {
    const url = new URL(trimmed);
    for (const [key, value] of params) url.searchParams.set(key, value);
    return url.toString();
  } catch {
    return `${trimmed}/?${params}`;
  }
}

export function sharedRoomFromLocation(): string | null {
  if (typeof window === 'undefined' || !/^https?:$/.test(window.location.protocol)) return null;
  const room = new URLSearchParams(window.location.search).get('room');
  return room && /^[\w-]{1,128}$/.test(room) && !room.startsWith('offline-') ? room : null;
}

export function sharedServerFromLocation(): string | null {
  if (typeof window === 'undefined' || !/^https?:$/.test(window.location.protocol)) return null;
  const raw = new URLSearchParams(window.location.search).get('server');
  if (!raw) return null;
  const parsed = parseServerLink(raw);
  if (!parsed) return null;
  if (parsed.origin === window.location.origin) return null;
  // Block HTTPS -> HTTP Mixed Content unless loopback
  if (window.location.protocol === 'https:' && parsed.protocol === 'http:' && !isLoopbackServer(parsed.origin)) {
    return null;
  }
  return parsed.origin;
}
