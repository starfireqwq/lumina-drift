/* Keeps the fixed web app usable without a network, one complete version at a time. The build fills in the list
   (web/plugin.ts). A new version waits until the painter asks for it, or until no page is open any more. */
const APP = '__APP_VERSION__';
const BUILD = '__BUILD__';
/** path: [hash, bytes, 1 = needed to paint and animate offline; 0 = kept once it was used] */
const FILES = {/* __FILES__ */};

const PREFIX = 'lumina-app-';
const CURRENT = PREFIX + BUILD;
const LIST = '__files';
const url = (path) => new URL(path, self.registration.scope).href;
const pathOf = (href) => {
  const at = new URL(href);
  const base = new URL(self.registration.scope);
  if (at.origin !== base.origin || !at.pathname.startsWith(base.pathname)) return null;
  return decodeURIComponent(at.pathname.slice(base.pathname.length)) || 'index.html';
};
const olderCaches = async () => (await caches.keys()).filter((key) => key.startsWith(PREFIX) && key !== CURRENT);

async function hashOf(buffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The file itself, checked: a half-finished deployment or an error page must not become part of the app */
async function download(path, request) {
  // A file with a hash in its name never changes, so the copy the page has just loaded will do
  const response = await fetch(request || url(path), { cache: /^assets\/.+-[\w-]{8}\.\w+$/.test(path) ? 'default' : 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const body = await response.arrayBuffer();
  if (await hashOf(body) !== FILES[path][0]) throw new Error(`${path}: other version`);
  const headers = new Headers();
  for (const name of ['content-type', 'last-modified']) if (response.headers.has(name)) headers.set(name, response.headers.get(name));
  headers.set('content-length', String(body.byteLength));
  return new Response(body, { headers });
}

async function inTurns(items, count, work) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: count }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CURRENT);
    const have = new Set((await cache.keys()).map((request) => pathOf(request.url)));
    // What an earlier version already keeps is not downloaded again
    for (const key of await olderCaches()) {
      const older = await caches.open(key);
      const list = await (await older.match(url(LIST)))?.json().catch(() => null);
      if (!list) continue;
      for (const path of Object.keys(FILES)) {
        if (have.has(path) || list[path] !== FILES[path][0]) continue;
        const kept = await older.match(url(path));
        if (kept) { await cache.put(url(path), kept); have.add(path); }
      }
    }
    await inTurns(Object.keys(FILES).filter((path) => FILES[path][2] && !have.has(path)), 6, async (path) => {
      await cache.put(url(path), await download(path));
    });
    await cache.put(url(LIST), new Response(JSON.stringify(Object.fromEntries(Object.entries(FILES).map(([path, [hash]]) => [path, hash])))));
  })());
});

self.addEventListener('activate', (event) => {
  // The first visit works offline without another reload. Older files stay for pages that still run them (see tidy)
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const path = pathOf(request.url);
  if (path === null) return;
  if (request.mode === 'navigate') {
    if (path === 'index.html') event.respondWith(caches.open(CURRENT).then((cache) => cache.match(url(path))).then((kept) => kept || fetch(request)));
    return;
  }
  if (!FILES[path]) {
    // A page of the version before asks for one of its own files
    if (path.startsWith('assets/')) event.respondWith(caches.match(url(path)).then((kept) => kept || fetch(request)));
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CURRENT);
    const kept = await cache.match(url(path));
    if (kept) return kept;
    try {
      const fresh = await download(path);
      event.waitUntil(cache.put(url(path), fresh.clone()).catch(() => {}));
      return fresh;
    } catch {
      return fetch(request);
    }
  })());
});

self.addEventListener('message', (event) => {
  const { type, urls } = event.data || {};
  const port = event.ports[0];
  if (type === 'use-now') event.waitUntil(self.skipWaiting());
  if (type === 'tidy') {
    event.waitUntil((async () => {
      if ((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length > 1 || self.registration.waiting || self.registration.installing) return;
      for (const key of await olderCaches()) await caches.delete(key);
    })());
  }
  // Files the page loaded before this worker was there, such as its language
  if (type === 'keep') {
    event.waitUntil((async () => {
      const cache = await caches.open(CURRENT);
      await inTurns((urls || []).map(pathOf).filter((path) => path && FILES[path]), 4, async (path) => {
        if (!await cache.match(url(path))) await cache.put(url(path), await download(path)).catch(() => {});
      });
    })().catch(() => {}));
  }
  if (type === 'status' && port) {
    event.waitUntil((async () => {
      const kept = new Set((await (await caches.open(CURRENT)).keys()).map((request) => pathOf(request.url)));
      const sum = (paths) => paths.reduce((bytes, path) => bytes + FILES[path][1], 0);
      const paths = Object.keys(FILES);
      const missing = paths.filter((path) => !kept.has(path));
      port.postMessage({ app: APP, build: BUILD, bytes: sum(paths), missingBytes: sum(missing), missing: missing.map((path) => [url(path), FILES[path][1]]) });
    })());
  }
});
