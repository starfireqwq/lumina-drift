import { isFixedWebApp } from '../../utils/webApp.ts';
import { SETTINGS_BUNDLE_FILENAME, SYNC_INDEX_FILENAME } from './types.ts';

function canonicalHost(host: string) {
  return host.toLowerCase().replace(/\.+$/, '');
}

export function isTryCloudflareHost(hostname: string): boolean {
  return /(^|\.)trycloudflare\.com$/.test(canonicalHost(hostname));
}

type Environment = {
  isElectron?: boolean;
  isAndroid?: boolean;
  isFixedWebApp?: boolean;
  origin?: string;
  protocol?: string;
};

export function isCloudSyncEnvironmentAllowed(override: Environment = {}): {
  allowed: boolean;
  platform: 'electron' | 'android' | 'web-fixed' | 'web-local' | 'blocked';
  reason?: 'cloudflare-tunnel' | 'untrusted-origin' | 'unsupported-protocol';
} {
  const page = typeof window === 'undefined' ? undefined : window as Window & {
    atelierDesktop?: { isElectron?: boolean };
    atelierMobile?: { isAndroid?: boolean };
  };
  const href = override.origin ?? page?.location?.href;
  let url: URL | undefined;
  try { if (href) url = new URL(href); } catch { /* opaque origin */ }
  const host = canonicalHost(url?.hostname ?? '');
  if (isTryCloudflareHost(host) || isTryCloudflareHost(page?.location?.hostname ?? '')) {
    return { allowed: false, platform: 'blocked', reason: 'cloudflare-tunnel' };
  }
  if (override.isElectron ?? page?.atelierDesktop?.isElectron) return { allowed: true, platform: 'electron' };
  if (override.isAndroid ?? page?.atelierMobile?.isAndroid) return { allowed: true, platform: 'android' };
  if (override.isFixedWebApp ?? isFixedWebApp(href)) return { allowed: true, platform: 'web-fixed' };
  if (!/^https?:$/.test(override.protocol ?? url?.protocol ?? '')) {
    return { allowed: false, platform: 'blocked', reason: 'unsupported-protocol' };
  }
  if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return { allowed: true, platform: 'web-local' };
  return { allowed: false, platform: 'blocked', reason: 'untrusted-origin' };
}

type EndpointError = 'empty' | 'invalid-url' | 'embedded-credentials' | 'disallowed-protocol'
  | 'ssrf-blocked' | 'public-http-disallowed';

// URL canonicalizes IPv4 literals and writes IPv4-mapped IPv6 as two hex words.
function endpointHost(hostname: string) {
  const host = canonicalHost(hostname);
  const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/.exec(host);
  if (!mapped) return host;
  const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join('.');
}

export function validateWebDavEndpoint(rawUrl: string):
  | { ok: true; normalizedUrl: string; isLanHttp: boolean }
  | { ok: false; errorCode: EndpointError; error: string } {
  const fail = (errorCode: EndpointError, error: string) => ({ ok: false as const, errorCode, error });
  const raw = rawUrl.trim();
  if (!raw) return fail('empty', '請輸入 WebDAV 網址');
  let url: URL;
  try { url = new URL(raw); } catch { return fail('invalid-url', '網址格式錯誤'); }
  if (!/^https?:$/.test(url.protocol)) return fail('disallowed-protocol', '僅支援 HTTP 或 HTTPS');
  if (url.username || url.password) return fail('embedded-credentials', '請另外填寫帳號與密碼');
  const host = endpointHost(url.hostname);
  if (!host || !/^https?:\/\/[^/\\\s]/i.test(raw) || /[\x00-\x1f\\]/.test(raw)) {
    return fail('invalid-url', '網址格式錯誤');
  }
  if (['metadata.google.internal', 'metadata.goog', '0.0.0.0', '[::]'].includes(host)
    || /^169\.254\./.test(host) || /^\[fe[89ab][\da-f]:/.test(host)) {
    return fail('ssrf-blocked', '禁止存取此位址');
  }
  const isLanHttp = url.protocol === 'http:';
  if (isLanHttp) {
    const [a, b] = host.split('.').map(Number);
    const privateIp = /^\d+\.\d+\.\d+\.\d+$/.test(host) && (a === 127 || a === 10
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127));
    if (!privateIp && host !== 'localhost' && host !== '[::1]' && !host.endsWith('.local')) {
      return fail('public-http-disallowed', '公網連線必須使用 HTTPS');
    }
  }
  url.hash = '';
  return { ok: true, normalizedUrl: url.href.replace(/\/+$/, ''), isLanHttp };
}

const jsonCopy = /^(?:lumina-settings-bundle|\.lumina-sync-index)\.conflict-\d{8}-\d{6}-[a-zA-Z0-9_-]+\.json$/;
const invalidChars = /[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/;
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i;

export function isSafeSyncFileName(name: string): boolean {
  if (!name || name.length > 180 || name !== name.trim() || name.includes('..')
    || invalidChars.test(name) || reserved.test(name) || /%(?:2e|2f|5c|00)/i.test(name)) return false;
  return name === SETTINGS_BUNDLE_FILENAME || name === SYNC_INDEX_FILENAME || jsonCopy.test(name)
    || /^.+\.lumina(?:proj)?$/i.test(name);
}

export function sanitizeSyncFileName(raw: string): string {
  return isSafeSyncFileName(raw) ? raw : '';
}
