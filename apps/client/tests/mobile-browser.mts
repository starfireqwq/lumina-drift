import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { chromium } from '../../server/node_modules/playwright-core/index.mjs';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

// Fresh, isolated origin per test. Requests are fulfilled in memory without a local server.
export async function inBrowser<T>(imports: string, run: () => Promise<T>): Promise<T> {
  const client = existsSync('apps/client/src') ? resolve('apps/client') : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const bundle = await build({
    absWorkingDir: client, write: false, bundle: true, platform: 'browser', format: 'iife',
    // tsx preserves names on nested functions using this helper outside the callback.
    stdin: { contents: imports + '\nconst __name = fn => fn; window.runTest = ' + run.toString(), resolveDir: client, loader: 'tsx' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent', jsx: 'automatic',
  });
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
  try {
    const page = await browser.newPage({ hasTouch: true });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.stack ?? e.message));
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://canvas.test/');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    if (errors.length) throw Error(errors.join('\n'));
    const result = await page.evaluate(() => (window as any).runTest());
    if (errors.length) throw Error(errors.join('\n'));
    return result;
  } finally {
    await browser.close();
  }
}
