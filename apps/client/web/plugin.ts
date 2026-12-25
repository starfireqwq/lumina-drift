import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/** Kept once it was used, or with "download everything" in the settings: models, pictures, the other languages */
const LATER = /^(?:figures|cc0-scenes|plugins)\/|^assets\/(?:zh-TW|zh-CN|en-US|ja-JP)-|^(?:share-preview\.png|THIRD_PARTY_NOTICES\.txt|icon-\w+\.png|app\.webmanifest)$/;

export const isNeededOffline = (file: string) => !LATER.test(file);

export function listFiles(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  }).sort();
}

/** The worker with the list of everything in the finished build */
export function buildWorker(source: string, outDir: string, version: string): string {
  const files = Object.fromEntries(listFiles(outDir).filter((file) => file !== 'sw.js' && !file.endsWith('.map')).map((file) => {
    const body = fs.readFileSync(path.join(outDir, file));
    return [file, [createHash('sha256').update(body).digest('hex').slice(0, 16), body.byteLength, isNeededOffline(file) ? 1 : 0]];
  }));
  const list = JSON.stringify(files);
  const build = createHash('sha256').update(source + list).digest('hex').slice(0, 12);
  return source.replace('{/* __FILES__ */}', () => list).replace('__APP_VERSION__', version).replace('__BUILD__', build);
}

/** What only the fixed web address gets: offline files, the name and icons for the home screen */
export function webAppFiles(version: string): Plugin {
  let outDir = 'dist';
  let here = 'web';
  return {
    name: 'fixed-web-app',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      here = path.resolve(config.root, 'web');
    },
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: './app.webmanifest' }, injectTo: 'head' },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './icon-180.png' }, injectTo: 'head' },
      { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'Lumina Drift' }, injectTo: 'head' },
    ],
    closeBundle() {
      for (const file of fs.readdirSync(here)) if (/\.(?:png|webmanifest)$/.test(file)) fs.copyFileSync(path.join(here, file), path.join(outDir, file));
      fs.writeFileSync(path.join(outDir, 'sw.js'), buildWorker(fs.readFileSync(path.join(here, 'sw.js'), 'utf8'), outDir, version));
    },
  };
}
