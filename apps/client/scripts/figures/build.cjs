/**
 * Rebuilds `public/figures/*.bin` from the CC0 originals (sources: `engine/reference3d/CREDITS.md`):
 *   node scripts/figures/build.cjs <folder with vroid/, ubc/ and polyhaven/> [name ...]
 * Needs meshoptimizer (npm i --no-save meshoptimizer) and a Chrome (CHROME_PATH). Never part of the app build.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const client = path.resolve(__dirname, '../..');
const need = (name, ...from) => require(require.resolve(name, { paths: [client, path.resolve(client, '../server'), ...from] }));
const { chromium } = need('playwright-core');
const esbuild = need('esbuild', path.resolve(client, '../../node_modules/.pnpm/node_modules'));

const [src, ...only] = process.argv.slice(2);
const girl = (name, file, opts = {}) => [name, 'figure', `vroid/${file}.vrm`, { atlas: 2048, shorts: true, ...opts }];
const boy = (name, file) => girl(name, file, { shorts: false });
const body = (name, file) => [name, 'figure', `ubc/${file}.gltf`, { atlas: 128, dropTextures: true }];
const prop = (name, parts, axis, size, opts = {}) =>
  [name, 'prop', [].concat(parts).map((p) => (typeof p === 'string' ? { f: `polyhaven/${p}/m.gltf` } : { ...p, f: `polyhaven/${p.f}/m.gltf` })), { axis, size, tris: 8000, atlas: 512, ...opts }];

const LIST = [
  girl('shino', 'Sendagaya_Shino'), girl('shibu', 'Sendagaya_Shibu'), girl('vita', 'Vita'), girl('vivi', 'Vivi'), girl('twintail', 'HairSample_Female'),
  boy('fumiriya', 'Sakurada_Fumiriya'), boy('hoodie', 'HairSample_Male'),
  girl('head', 'Sendagaya_Shibu', { atlas: 1024, headOnly: 0.42 }),
  body('female', 'Superhero_Female_FullBody'), body('male', 'Superhero_Male_FullBody'),
  ['hand', 'hand', 'ubc/Superhero_Male_FullBody.gltf', 0.5],
  prop('camera', 'Camera_01', 'x', 0.17, { erase: { Camera_01_body: [[622, 564, 284, 132, '#0b0b0b']], Camera_01_lens_body: [[0, 212, 640, 20, '#161412']] } }),
  prop('guitar', 'Ukulele_01', 'y', 1.1),
  prop('katana', 'antique_katana_01', 'y', 1.07),
  prop('laptop', 'classic_laptop', 'x', 0.34, { erase: { classic_laptop: [[456, 485, 52, 30, '#cbcbbd'], [566, 768, 34, 62, '#cbcbbd']] } }),
  prop('bench', 'painted_wooden_bench', 'x', 1.15),
  prop('street_lamp', 'street_lamp_01', 'y', 3.7),
  prop('school_desk', ['SchoolDesk_01', { f: 'SchoolChair_01', at: [0, 0, 0.45], yaw: 180 }], 'y', 0.8),
  prop('bar_stool', 'metal_stool_02', 'y', 0.76),
  prop('chair', 'dining_chair_02', 'y', 0.92),
  prop('table', 'painted_wooden_table', 'y', 0.74),
  prop('bed', { f: 'vintage_day_bed', yaw: 90 }, 'z', 2.05),
  prop('bookshelf', 'wooden_bookshelf_worn', 'y', 1.8),
  prop('sofa', 'sofa_02', 'x', 1.9),
  prop('marble_bust', 'marble_bust_01', 'y', 0.55, { tris: 14000 }),
  prop('lion_head', 'lion_head', 'y', 0.5, { tris: 16000 }),
  prop('cat_statue', 'concrete_cat_statue', 'y', 0.4),
  prop('horse_statue', 'horse_statue_01', 'y', 0.5, { tris: 14000 }),
];

const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A model as base64; a .gltf gets its buffers and colour pictures folded in */
function load(file) {
  const full = path.join(src, file);
  if (!file.endsWith('.gltf')) return fs.readFileSync(full).toString('base64');
  const gltf = JSON.parse(fs.readFileSync(full, 'utf8')), dir = path.dirname(full), plain = file.startsWith('ubc/');
  for (const b of gltf.buffers) b.uri = `data:application/octet-stream;base64,${fs.readFileSync(path.join(dir, b.uri)).toString('base64')}`;
  for (const m of gltf.materials) {
    if (plain) m.pbrMetallicRoughness = {};
    else delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    for (const k of ['normalTexture', 'occlusionTexture', 'emissiveTexture', 'extensions']) delete m[k];
  }
  if (plain) { delete gltf.images; delete gltf.textures; }
  for (const image of gltf.images ?? []) {
    const p = path.join(dir, image.uri);
    image.uri = fs.existsSync(p) ? `data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}` : BLANK;
  }
  return Buffer.from(JSON.stringify(gltf)).toString('base64');
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'figures-'));
  esbuild.buildSync({
    stdin: {
      resolveDir: __dirname,
      loader: 'ts',
      contents: `import { convertFigure, convertProp, convertHand } from './convert';
        const get = async (f) => Uint8Array.from(atob(await window.model(f)), (c) => c.charCodeAt(0)).buffer;
        window.conv = async (kind, from, o) => {
          const { out, info } = kind === 'prop' ? await convertProp(await Promise.all(from.map(async (s) => ({ ...s, bytes: await get(s.f) }))), o)
            : kind === 'hand' ? await convertHand(await get(from), o) : await convertFigure(await get(from), o);
          let s = ''; for (let i = 0; i < out.length; i += 8192) s += String.fromCharCode(...out.subarray(i, i + 8192));
          return [btoa(s), info];
        };`,
    },
    bundle: true, format: 'iife', outfile: path.join(dir, 'page.js'), nodePaths: (process.env.NODE_PATH ?? '').split(path.delimiter).filter(Boolean),
  });
  fs.writeFileSync(path.join(dir, 'page.html'), '<script src="page.js"></script>');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--headless=new', '--allow-file-access-from-files'] });
  const todo = LIST.filter(([name]) => !only.length || only.includes(name));
  await Promise.all([0, 1, 2, 3].map(async (lane) => {
    for (let i = lane; i < todo.length; i += 4) {
      const [name, kind, from, opts] = todo[i];
      const page = await browser.newPage();
      await page.exposeFunction('model', load);
      await page.goto(`file:///${path.join(dir, 'page.html').replace(/\\/g, '/')}`);
      const [data, info] = await page.evaluate(([k, f, o]) => window.conv(k, f, o), [kind, from, opts]);
      fs.writeFileSync(path.join(client, 'public/figures', `${name}.bin`), Buffer.from(data, 'base64'));
      console.log(name, JSON.stringify(info));
      await page.close();
    }
  }));
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
