import assert from 'node:assert/strict';
import {
  BrushPackageManager,
  decodeBrushShareCode,
  encodeBrushQrCardPng,
  encodeBrushShareCode,
  encodeRgbaToPng,
  extractBrushFromQrPng,
  generateQrMatrix,
  parseBundleBrushes,
  parseGbrBrush,
  parseGihBrush,
  parseKppBrush,
  type AtelierBrushPreset,
} from '@atelier/shared';
import {
  compareSemver,
  computeSha256Hex,
  fetchAndVerifyMarketplacePlugin,
  getBuiltinMarketplaceEntries,
  loadMarketplaceCatalog,
  validateMarketplaceUrl,
} from '../src/plugins/pluginMarketplace';

function writeU32BE(buf: Uint8Array, off: number, val: number) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function makeTestGbr(name: string, w: number, h: number, spacing = 35): Uint8Array {
  const nameBytes = new TextEncoder().encode(`${name}\0`);
  const headerSize = 28 + nameBytes.length;
  const buf = new Uint8Array(headerSize + w * h);
  writeU32BE(buf, 0, headerSize);
  writeU32BE(buf, 4, 2);
  writeU32BE(buf, 8, w);
  writeU32BE(buf, 12, h);
  writeU32BE(buf, 16, 1);
  // Magic bytes
  buf[20] = 0x47; buf[21] = 0x49; buf[22] = 0x4d; buf[23] = 0x50;
  writeU32BE(buf, 24, spacing);
  buf.set(nameBytes, 28);
  buf.fill(200, headerSize);
  return buf;
}

function makeStoredZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = new TextEncoder().encode(f.name);
    const local = new Uint8Array(30 + nameBytes.length + f.data.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(8, 0, true); // stored
    dv.setUint32(18, f.data.length, true);
    dv.setUint32(22, f.data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(f.data, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(20, f.data.length, true);
    cdv.setUint32(24, f.data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

async function main() {
  // 1. .gbr parser
  const gbr = makeTestGbr('Soft Chalk', 16, 16, 40);
  const gbrTips = parseGbrBrush(gbr, 'chalk.gbr');
  assert.equal(gbrTips.length, 1);
  assert.equal(gbrTips[0].name, 'Soft Chalk');
  assert.ok(gbrTips[0].dataUrl?.startsWith('data:image/png;base64,'));
  assert.ok(Math.abs((gbrTips[0].spacing ?? 0) - 0.4) < 0.01);

  // 2. .gih multi-frame hose parser
  const f1 = makeTestGbr('Leaf 1', 8, 8, 25);
  const f2 = makeTestGbr('Leaf 2', 8, 8, 25);
  const gihHeader = new TextEncoder().encode('Autumn Leaves\n2 ncells:2 dim:1 rank0:2 sel0:random\n');
  const gihBytes = new Uint8Array(gihHeader.length + f1.length + f2.length);
  gihBytes.set(gihHeader, 0);
  gihBytes.set(f1, gihHeader.length);
  gihBytes.set(f2, gihHeader.length + f1.length);
  const gihTips = parseGihBrush(gihBytes, 'leaves.gih');
  assert.equal(gihTips.length, 1);
  assert.equal(gihTips[0].name, 'Autumn Leaves');
  assert.equal(gihTips[0].tipUrls?.length, 2);
  assert.equal(gihTips[0].tipPlayMode, 'random');

  // 3. .kpp PNG-embedded XML preset parser
  const kppXml = `<Preset name="Ink Nib"><param name="brush_definition"><![CDATA[<Brush diameter="42" spacing="0.14" fade="0.92" ratio="0.75" angle="15" />]]></param><param name="OpacityValue">0.9</param></Preset>`;
  const kppPng = encodeRgbaToPng(new Uint8Array(4 * 4 * 4).fill(255), 4, 4, { preset: kppXml });
  const kppTips = parseKppBrush(kppPng, 'ink.kpp');
  assert.equal(kppTips.length, 1);
  assert.equal(kppTips[0].name, 'Ink Nib');
  assert.equal(kppTips[0].size, 42);
  assert.ok(Math.abs((kppTips[0].roundness ?? 1) - 0.75) < 0.01);

  // 4. .bundle ZIP archive parser
  const metaXml = new TextEncoder().encode('<meta><dc:title>Ink Essentials</dc:title></meta>');
  const bundleZip = makeStoredZip([
    { name: 'meta.xml', data: metaXml },
    { name: 'paintoppresets/ink.kpp', data: kppPng },
    { name: 'brushes/chalk.gbr', data: gbr },
  ]);
  const bundleParsed = parseBundleBrushes(bundleZip, 'pack.bundle');
  assert.equal(bundleParsed.bundleName, 'Ink Essentials');
  assert.equal(bundleParsed.tips.length, 2);

  // BrushPackageManager unified entrypoint
  const unifiedBundle = await BrushPackageManager.parseBrushFile(bundleZip, 'pack.bundle');
  assert.equal(unifiedBundle.length, 2);
  assert.equal(unifiedBundle[0].category, 'Ink Essentials');

  // 5. QR Code Brush Share Card round-trip
  const sampleBrush: AtelierBrushPreset = {
    id: 'b1',
    name: 'Foil Star Pen',
    category: 'Special',
    version: '1.0',
    properties: {
      size: 28,
      minSize: 3,
      color: '#f5c542',
      opacity: 0.95,
      flow: 0.88,
      hardness: 0.9,
      spacing: 0.11,
      isEraser: false,
      stabilizerLevel: 5,
      scatter: 0.08,
      colorMixing: 0.12,
      paintAmount: 0.8,
      pressureCurve: 's-curve',
      roundness: 0.85,
      tipAngle: 20,
    },
    createdAt: Date.now(),
  };
  const code = encodeBrushShareCode(sampleBrush);
  assert.ok(code.startsWith('LD-BRUSH-V1:'));
  const qr = generateQrMatrix(code);
  assert.ok(qr.size >= 21 && qr.modules.length === qr.size * qr.size);
  const decodedCode = decodeBrushShareCode(code);
  assert.equal(decodedCode?.name, 'Foil Star Pen');
  assert.equal(decodedCode?.properties.size, 28);

  const qrPng = encodeBrushQrCardPng(sampleBrush);
  const restoredFromPng = extractBrushFromQrPng(qrPng);
  assert.equal(restoredFromPng?.name, 'Foil Star Pen');
  assert.equal(restoredFromPng?.properties.stabilizerLevel, 5);

  const viaUnifiedPng = await BrushPackageManager.parseBrushFile(qrPng, 'foil-star-qr.png');
  assert.equal(viaUnifiedPng.length, 1);
  assert.equal(viaUnifiedPng[0].name, 'Foil Star Pen');

  // 6. Built-in Plugin Marketplace (HTTPS, SHA-256 verification, SemVer, Catalog)
  assert.equal(validateMarketplaceUrl('https://plugins.example.org/index.json'), 'https://plugins.example.org/index.json');
  assert.throws(() => validateMarketplaceUrl('http://insecure.example.org/index.json'), /Only HTTPS/);
  assert.throws(() => validateMarketplaceUrl('javascript:alert(1)'), /Only HTTPS/);

  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('0.9.5', '1.0.0'), -1);

  const builtins = await getBuiltinMarketplaceEntries();
  assert.ok(builtins.length >= 3);
  const verified = await fetchAndVerifyMarketplacePlugin(builtins[0]);
  assert.equal(verified.manifest.id, builtins[0].id);
  assert.equal(verified.verifiedSha256, builtins[0].sha256);

  // Tampered SHA-256 must be rejected
  await assert.rejects(
    () => fetchAndVerifyMarketplacePlugin({ ...builtins[0], sha256: '0'.repeat(64) }),
    /SHA-256 integrity mismatch/,
  );

  // Remote index loading with mock fetch + SHA-256 verification
  const remotePkg = JSON.stringify({
    id: 'community-grid-helper',
    name: 'Grid Helper',
    version: '1.0.0',
    apiVersion: 2,
    author: 'Tester',
    permissions: ['commands'],
    commands: [{ id: 'ping', label: 'Ping' }],
    filters: [],
    panels: [],
    tools: [],
    script: 'api.notify("ok");',
  });
  const remoteSha = await computeSha256Hex(remotePkg);
  const mockFetch = (async (url: RequestInfo | URL) => {
    const s = String(url);
    if (s.endsWith('index.json')) {
      return new Response(JSON.stringify({
        schemaVersion: 1,
        items: [{
          id: 'community-grid-helper',
          name: 'Grid Helper',
          version: '1.0.0',
          apiVersion: 2,
          author: 'Tester',
          category: 'workflow',
          permissions: ['commands'],
          tags: ['grid'],
          updatedAt: '2026-12-20',
          packageUrl: 'https://community.example.org/grid-helper.lumina-plugin',
          sha256: remoteSha,
        }],
      }), { status: 200 });
    }
    return new Response(remotePkg, { status: 200 });
  }) as typeof fetch;

  const loaded = await loadMarketplaceCatalog(
    [{ url: 'https://community.example.org/index.json', label: 'Community', enabled: true, addedAt: Date.now() }],
    mockFetch,
  );
  const remoteEntry = loaded.items.find((i) => i.id === 'community-grid-helper');
  assert.ok(remoteEntry, 'Remote index item should be loaded');
  const verifiedRemote = await fetchAndVerifyMarketplacePlugin(remoteEntry!, mockFetch);
  assert.equal(verifiedRemote.manifest.id, 'community-grid-helper');

  console.log('v19-m4b.checks.ts: ALL PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
