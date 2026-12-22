/**
 * Makes the models drawn in code (`own/`: cat, car, school bag, umbrella) and writes them to `public/figures`:
 *   node scripts/figures/own.cjs [--maps <folder>] [name ...]
 * Needs meshoptimizer (MESHOPT=<its folder> if it is not installed here) and a Chrome (CHROME_PATH). Never part of the app build.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const client = path.resolve(__dirname, '../..'), root = path.resolve(client, '../..');
const need = (name, ...from) => require(require.resolve(name, { paths: [client, path.resolve(client, '../server'), ...from] }));
const store = path.resolve(root, 'node_modules/.pnpm/node_modules');
const { chromium } = need('playwright-core', store);
const esbuild = need('esbuild', store);

const args = process.argv.slice(2);
const maps = args[0] === '--maps' ? args.splice(0, 2)[1] : null;
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
  esbuild.buildSync({
    stdin: { resolveDir: path.join(__dirname, 'own'), loader: 'ts', contents: `import { OWN } from './index';
      window.names = Object.keys(OWN);
      window.make = async (name) => { const { out, map, info } = await OWN[name](); let s = ''; for (let i = 0; i < out.length; i += 8192) s += String.fromCharCode(...out.subarray(i, i + 8192)); return [btoa(s), map, info]; };` },
    bundle: true, format: 'iife', outfile: path.join(dir, 'page.js'), nodePaths: [store], ...(process.env.MESHOPT ? { alias: { meshoptimizer: process.env.MESHOPT } } : {}),
  });
  fs.writeFileSync(path.join(dir, 'page.html'), '<script src="page.js"></script>');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--headless=new', '--allow-file-access-from-files'] });
  const url = `file:///${path.join(dir, 'page.html').replace(/\\/g, '/')}`;
  const first = await browser.newPage(); await first.goto(url);
  const names = (await first.evaluate(() => window.names)).filter((n) => !args.length || args.includes(n));
  await Promise.all(names.map(async (name) => {
    const page = await browser.newPage(); page.on('pageerror', (e) => console.error(name, e)); await page.goto(url); page.setDefaultTimeout(0);
    const [data, map, info] = await page.evaluate((n) => window.make(n), name);
    fs.writeFileSync(path.join(client, 'public/figures', `${name}.bin`), Buffer.from(data, 'base64'));
    if (maps) fs.writeFileSync(path.join(maps, `${name}-map.png`), Buffer.from(map.split(',')[1], 'base64'));
    console.log(name, JSON.stringify(info));
  }));
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
