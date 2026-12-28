import { validateWebDavEndpoint } from './environmentGuard.ts';

function checkSegment(segment: string) {
  if (!segment || segment === '.' || segment.includes('..') || /[/\\\x00-\x1f\x7f]|%(?:25|2e|2f|5c)/i.test(segment)) {
    throw new Error('Unsafe WebDAV path segment');
  }
}

export function normalizeWebDavBasePath(raw?: string): string {
  const segments = (raw?.trim() || '/LuminaDrift').split('/').filter(Boolean);
  segments.forEach(checkSegment);
  return '/' + segments.join('/');
}

export function joinWebDavUrl(baseUrl: string, basePath: string, relativeName?: string): string {
  const endpoint = validateWebDavEndpoint(baseUrl);
  if (!endpoint.ok) throw new Error(endpoint.error);
  const url = new URL(endpoint.normalizedUrl);
  const segments = normalizeWebDavBasePath(basePath).split('/').filter(Boolean);
  if (relativeName !== undefined) {
    checkSegment(relativeName);
    segments.push(relativeName);
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + segments.map(encodeURIComponent).join('/');
  return url.href;
}

export function buildBasicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(username + ':' + password);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = 'Basic ';
  for (let i = 0; i < bytes.length; i += 3) {
    const word = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    result += alphabet[word >>> 18] + alphabet[(word >>> 12) & 63]
      + (i + 1 < bytes.length ? alphabet[(word >>> 6) & 63] : '=')
      + (i + 2 < bytes.length ? alphabet[word & 63] : '=');
  }
  return result;
}

export const PROPFIND_REQUEST_BODY = '<?xml version="1.0" encoding="utf-8"?>'
  + '<D:propfind xmlns:D="DAV:"><D:prop><D:getcontentlength/><D:getlastmodified/>'
  + '<D:getetag/><D:resourcetype/></D:prop></D:propfind>';

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (raw, key: string) => {
    if (key[0] !== '#') return entities[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : raw;
  });
}

// Only flat DAV fields are consumed. Do not resolve DTDs or external entities.
function elements(xml: string, tag: string): string[] {
  const pattern = new RegExp('<' + tag + '(?:\\s[^>]*[^/>])?>([\\s\\S]*?)</' + tag + '\\s*>', 'gi');
  return Array.from(xml.matchAll(pattern), match => match[1]);
}

function field(xml: string, tag: string) {
  return unescapeXml(elements(xml, tag)[0]?.trim() ?? '');
}

function decodePath(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function hrefPath(href: string) {
  try { return new URL(href, 'https://dav.invalid/').pathname.replace(/\/+$/, ''); }
  catch { return href.replace(/\/+$/, ''); }
}

interface DavEntry {
  href: string;
  name: string;
  isCollection: boolean;
  size: number;
  modifiedAt: number;
  etag?: string;
}

export function parsePropfindXml(xml: string, collectionHrefPath?: string): DavEntry[] {
  const entries: DavEntry[] = [];
  const self = collectionHrefPath === undefined ? undefined : decodePath(hrefPath(collectionHrefPath));
  const plain = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/(<\/?)[\w.-]+:/g, '$1');
  for (const response of elements(plain, 'response')) {
    const href = field(response, 'href');
    if (!href) continue;
    const path = hrefPath(href);
    if (!path || decodePath(path) === self) continue;
    const name = decodePath(path.slice(path.lastIndexOf('/') + 1));
    if (!name || /[/\\\x00]/.test(name)) continue;
    const blocks = elements(response, 'propstat');
    const props = (blocks.length ? blocks : [response]).filter(block => {
      const status = field(block, 'status');
      return !status || /\b2\d\d\b/.test(status);
    }).join('\n');
    if (!props) continue;
    const size = Number(field(props, 'getcontentlength'));
    const etag = field(props, 'getetag');
    entries.push({
      href, name, isCollection: /<collection(?=[\s/>])/i.test(props),
      size: Number.isSafeInteger(size) && size >= 0 ? size : 0,
      modifiedAt: Date.parse(field(props, 'getlastmodified')) || 0,
      ...(etag ? { etag } : {}),
    });
  }
  return entries;
}
