import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalMcpServer } from '../electron/mcpServer';
import { MCP_READ_ONLY_TOOLS, MCP_WRITE_TOOLS, assertMcpToolAllowed, assertNoStabilizerMutation } from '../src/plugins/pluginV3Policy';
import { executeMcpCanvasTool } from '../src/plugins/pluginV3Client';
import { PluginCanvasTransaction, type PluginCanvasHostAdapter } from '../src/plugins/pluginCanvasBridge';
import { createHeadlessSelectionBridge } from '../src/plugins/pluginSelectionBridge';
import { PLUGIN_LIMITS } from '../src/plugins/pluginApi';

const server = () => new LocalMcpServer(async name => ({ name }));
const token = 'ac'.repeat(32);
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const newWriteTools = [
  'layers.sketch_cleanup', 'animation.sketch_cleanup_folder', 'animation.convert_layers_to_folder',
  'animation.assign_cel', 'animation.batch_rename_cels', 'animation.convert_cel_type',
];
async function request(s: LocalMcpServer, body: unknown = list) {
  const status = s.getStatus();
  return (await fetch(status.endpointUrl!, { method: 'POST', headers: {
    Authorization: 'Bearer ' + status.token, 'Content-Type': 'application/json',
  }, body: JSON.stringify(body) })).json();
}

test('preferred port, busy fallback, default read-only and exact tool inventory', async () => {
  const a = server(), b = server();
  try {
    const first = await a.start();
    assert.equal(first.allowWrite, false);
    assert.match(first.token!, /^[a-f0-9]{64}$/);
    const second = await b.start({ port: first.port!, token, allowWrite: false });
    assert.notEqual(second.port, first.port);
    assert.equal(second.token, token);
    const names = async () => (await request(b)).result.tools.map((t: { name: string }) => t.name).sort();
    assert.deepEqual(await names(), [...MCP_READ_ONLY_TOOLS].sort());
    assert.equal(second.toolCount, MCP_READ_ONLY_TOOLS.length);
    await b.stop();
    await a.stop();
    const full = await b.start({ port: first.port!, token, allowWrite: true });
    assert.equal(full.port, first.port);
    assert.equal(full.token, token);
    const all = [...MCP_READ_ONLY_TOOLS, ...MCP_WRITE_TOOLS];
    assert.ok(all.length >= 35);
    assert.equal(full.toolCount, all.length);
    assert.deepEqual(await names(), all.sort());
    const call = (args: unknown) => request(b, { ...list, method: 'tools/call', params: { name: 'brush.set_state', arguments: args } });
    assert.match((await call({ patch: { stabilizerMode: 1 } })).error.message, /stabilizer/i);
    assert.equal((await call({ padding: 'x'.repeat(5 * 1024 * 1024) })).result.structuredContent.name, 'brush.set_state');
    b.setAllowWrite(false);
    assert.match((await call({ size: 1 })).error.message, /read-only/);
    for (const name of newWriteTools) {
      assert.ok(MCP_WRITE_TOOLS.some(tool => tool === name));
      const body = { ...list, method: 'tools/call', params: { name, arguments: {} } };
      assert.match((await request(b, body)).error.message, /read-only/);
      b.setAllowWrite(true);
      assert.match((await request(b, { ...body, params: { name, arguments: { nested: { stabilizer: 0 } } } })).error.message, /stabilizer/i);
      assert.equal((await request(b, body)).result.structuredContent.name, name);
      b.setAllowWrite(false);
    }
  } finally { await a.stop(); await b.stop(); }
});

test('policy covers every listed tool and immutable field', () => {
  for (const name of MCP_READ_ONLY_TOOLS) assertMcpToolAllowed(name, false);
  for (const name of MCP_WRITE_TOOLS) {
    assert.throws(() => assertMcpToolAllowed(name, false), /read-only/);
    assertMcpToolAllowed(name, true);
  }
  for (const key of ['stabilizer', 'stabilizerLevel', 'stabilizerMode']) {
    assert.throws(() => assertNoStabilizerMutation({ [key]: 0 }));
    assert.throws(() => assertNoStabilizerMutation({ nested: [{ [key]: null }] }));
  }
  assert.throws(() => assertMcpToolAllowed('unknown', true));
});

const bridge = fileURLToPath(new URL('../scripts/mcp-stdio-bridge.mjs', import.meta.url));
for (const direct of [false, true]) {
  test('stdio discovery, rotation and restart ' + (direct ? 'with stale direct credentials' : 'via explicit file'), { timeout: 20000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'lumina-mcp-'));
    const file = join(root, 'mcp-connection.json');
    const a = server(), b = server();
    const initial = await a.start();
    const save = (data: unknown) => writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    save(initial);
    const env = { ...process.env, APPDATA: root, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root,
      LUMINA_MCP_CONNECTION_FILE: direct ? '' : file, LUMINA_MCP_URL: direct ? initial.endpointUrl! : '',
      LUMINA_MCP_TOKEN: direct ? initial.token! : '' };
    const child = spawn(process.execPath, [bridge], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function query() {
      child.stdin.write(JSON.stringify(list) + '\n');
      const line = await lines.next();
      assert.ok(!line.done);
      return JSON.parse(line.value);
    }
    try {
      assert.equal((await query()).result.tools.length, MCP_READ_ONLY_TOOLS.length);
      const publish = (state: unknown) => {
        if (direct) {
          const path = process.platform === 'darwin' ? join(root, 'Library', 'Application Support') : root;
          const folder = join(path, 'Lumina Drift');
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, 'mcp-connection.json'), JSON.stringify(state), { mode: 0o600 });
        } else save(state);
      };
      publish(a.rotateToken());
      assert.ok((await query()).result);
      await a.stop();
      const next = await b.start({ allowWrite: true });
      assert.notEqual(next.token, initial.token);
      publish(next);
      assert.equal((await query()).result.tools.length, MCP_READ_ONLY_TOOLS.length + MCP_WRITE_TOOLS.length);
      assert.equal(b.getStatus().requestCount, 1);
      if (!direct) {
        save({ ...next, endpointUrl: 'http://192.0.2.1:1234/mcp' });
        assert.match((await query()).error.message, /loopback/);
        save({ ...next, running: false });
        assert.match((await query()).error.message, /not running/);
      }
    } finally {
      child.stdin.end();
      child.kill();
      await a.stop(); await b.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

function fixture(width = 25, height = 25, timestamps: { createdAt?: number; updatedAt?: number } = {}) {
  const data = new Uint8Array(width * height * 4), reference = data.slice();
  const selection = createHeadlessSelectionBridge(width, height);
  const undo: unknown[] = [];
  const cut = (bytes: Uint8Array, rect: {x: number; y: number; width: number; height: number}) => {
    const out = new Uint8Array(rect.width * rect.height * 4);
    for (let j = 0; j < rect.height; j++) {
      const start = ((rect.y + j) * width + rect.x) * 4;
      out.set(bytes.subarray(start, start + rect.width * 4), j * rect.width * 4);
    }
    return out;
  };
  const adapter = {
    canvasWidth: width, canvasHeight: height, tileSize: Math.max(width, height),
    acl: { user: { id: 'owner' }, isGuest: false }, selection,
    getLayers: () => [{ id: 'paint', name: 'Paint', ownerId: 'owner', layerType: 'raster', isVisible: true }],
    getActiveLayerId: () => 'paint', getOccupiedTiles: () => null,
    readCompositeRect: async rect => cut(reference, rect),
    readLayerRect: async (_, rect) => cut(data, rect),
    readLayerTile: async () => data.slice(),
    applyLayerTiles: (_, tiles) => data.set(tiles[0].data),
    pushUndoOp: op => undo.push(op), commitTilePatch: () => {},
  } as PluginCanvasHostAdapter;
  const run = async (toolName: string, args: Record<string, unknown> = {}, collab = false) => {
    const tx = new PluginCanvasTransaction(adapter);
    const result = await executeMcpCanvasTool({
      tx, canvasInfo: { width, height, dpi: 300, tileSize: adapter.tileSize!, ...timestamps },
      toolName, args: { layerId: 'paint', ...args }, allowWrite: true, isCollaborativeRoom: collab,
    });
    if (result.mutated) tx.commit(toolName);
    else await tx.rollback();
    return result;
  };
  const at = (x: number, y: number) => Array.from(data.slice((x + width * y) * 4, (x + width * y) * 4 + 4));
  return { run, data, reference, at, selection, undo, adapter };
}

test('real canvas transactions, bucket, selection, filters and pixel I/O', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { atelierDesktop: { isElectron: true, pluginV3: {} } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window'); });
  const meta = fixture(8, 8, { createdAt: 1700000000000, updatedAt: 1700000005000 });
  const model = { ...meta.adapter.getLayers()[0], opacity: 0.7, blendMode: 'multiply' as const, clipToBelow: true, alphaLocked: true, isVisible: false };
  const layers = [model];
  meta.adapter.getLayers = () => layers;
  meta.adapter.createLayer = async opts => {
    const copy = { ...model, ...opts, id: 'copy', alphaLocked: false, clipToBelow: false, isVisible: true };
    layers.push(copy);
    return copy;
  };
  meta.adapter.updateLayerProps = async (id, patch) => { Object.assign(layers.find(l => l.id === id)!, patch); };
  const info = await meta.run('canvas.get_info');
  assert.equal((info.result as any).activeLayerId, 'paint');
  assert.equal((info.result as any).layerCount, 1);
  assert.equal((info.result as any).hasSelection, false);
  assert.equal((info.result as any).createdAt, 1700000000000);
  assert.equal((info.result as any).updatedAt, 1700000005000);
  const withoutTimestamps = (await fixture(8, 8).run('canvas.get_info')).result as { createdAt: unknown; updatedAt: unknown };
  assert.deepEqual([withoutTimestamps.createdAt, withoutTimestamps.updatedAt], [null, null]);
  for (const tool of newWriteTools) {
    await assert.rejects(meta.run(tool, {}, true), /collaborat|room/i);
    await assert.rejects(meta.run(tool, { stabilizerMode: 0 }), /stabilizer/i);
  }
  meta.data.set([44, 55, 66, 255], 4);
  let copied: number[] = [];
  meta.adapter.applyLayerTiles = (id, tiles) => {
    assert.equal(id, 'copy');
    copied = Array.from(tiles[0].data.slice(4, 8));
  };
  const duplicate = await meta.run('layers.duplicate');
  assert.equal(duplicate.mutated, true);
  assert.deepEqual(copied, [44,55,66,255]);
  assert.equal(meta.undo.length, 1);
  for (const key of ['name', 'isVisible', 'opacity', 'blendMode', 'alphaLocked', 'clipToBelow'] as const) {
    assert.equal((duplicate.result as any)[key], model[key]);
  }
  await meta.run('selection.set_rect', { x: 0, y: 0, width: 3, height: 3 });
  assert.equal((await meta.run('selection.get_state')).mutated, false);
  assert.ok(meta.selection.getInfo().hasSelection);
  const calls: string[] = [];
  for (const toolName of ['history.undo', 'history.redo']) {
    const tx = new PluginCanvasTransaction(meta.adapter);
    const result = await executeMcpCanvasTool({ tx, toolName, args: {}, canvasInfo: { width: 8, height: 8, dpi: 300, tileSize: 8 },
      allowWrite: true, isCollaborativeRoom: false, onUndo: () => { calls.push('undo'); }, onRedo: () => { calls.push('redo'); } });
    assert.ok(result.mutated);
    tx.commit(toolName);
  }
  assert.deepEqual(calls, ['undo', 'redo']);
  const f = fixture();
  await assert.rejects(f.run('pixels.flood_fill', {}, true), /collaborative/);
  await assert.rejects(f.run('brush.set_state', { stabilizer: 1 }), /stabilizer/i);
  for (let y = 0; y < 25; y++) if (y !== 12) f.reference[(y * 25 + 12) * 4 + 3] = 255;
  const bucket = { x: 5, y: 12, color: '#ff0000' };
  assert.ok((await f.run('pixels.flood_fill', bucket)).mutated);
  assert.equal(f.at(21, 12)[0], 255);
  f.data.fill(0);
  assert.ok((await f.run('pixels.flood_fill', { ...bucket, gapClosing: 2 })).mutated);
  assert.equal(f.at(21, 12)[3], 0);
  assert.equal(f.at(12, 5)[3], 0);
  assert.equal(f.at(11, 5)[3], 255);
  await f.run('pixels.flood_fill', { ...bucket, gapClosing: 2, expandPx: 1 });
  assert.equal(f.at(12, 5)[3], 255);
  assert.equal(f.undo.length, 3);
  assert.ok((await f.run('selection.from_layer')).mutated);
  assert.ok(f.selection.getInfo().hasSelection);
  assert.equal(f.selection.readMaskRect({ x: 21, y: 12, width: 1, height: 1 })![0], 0);
  f.data.set([0, 255, 0, 255], (21 + 25 * 12) * 4);
  assert.ok((await f.run('layers.clear')).mutated);
  assert.deepEqual(f.at(5, 5), [0, 0, 0, 0]);
  assert.deepEqual(f.at(21, 12), [0, 255, 0, 255]);
  await f.run('selection.modify', { action: 'clear' });
  const rect = { x: 5, y: 5, width: 1, height: 1 };
  const rgbaBase64 = Buffer.from([255, 0, 0, 255]).toString('base64');
  assert.ok((await f.run('pixels.write_region', { ...rect, rgbaBase64 })).mutated);
  const sample = await f.run('pixels.sample_color', rect);
  assert.equal(sample.mutated, false);
  assert.deepEqual(sample.result, { r: 255, g: 0, b: 0, a: 255, hex: '#FF0000FF' });
  await f.run('pixels.write_region', { ...rect, rgbaBase64: 'AAD//w==', blendMode: 'source-over', opacity: 0.5 });
  assert.deepEqual(f.at(5, 5), [128, 0, 128, 255]);
  for (const [kind, expected] of [['invert', [0,255,255]], ['grayscale', [54,54,54]], ['hsl', [0,255,0]], ['brightness_contrast', [255,51,51]], ['gaussian_blur', null]] as const) {
    f.data.fill(0);
    await f.run('pixels.write_region', { ...rect, rgbaBase64 });
    assert.ok((await f.run('filters.apply', { kind, hue: 120, brightness: 20, radius: 2 })).mutated);
    if (expected) assert.deepEqual(f.at(5, 5), [...expected, 255]);
    else { assert.ok(f.at(5, 5)[3] < 255); assert.ok(f.at(6, 5)[3] > 0); }
  }
  const wide = fixture(1024, 2);
  const area = { x: 0, y: 0, width: 1024, height: 2 };
  await wide.run('pixels.fill_rect', { ...area, color: '#224466' });
  assert.equal(wide.undo.length, 1);
  const region = await wide.run('pixels.read_region', area);
  assert.equal((region.result as { rgbaBase64: string }).rgbaBase64, Buffer.from(wide.data).toString('base64'));
  assert.deepEqual(wide.at(1023, 1), [34, 68, 102, 255]);
});

// Exercise native antialiasing and PNG codecs without opening the desktop app.
// Load the two runtime modules into a blank page, omitting unrelated scene/material imports.
test('native 2D stroke, eraser, shape, PNG region and scaled preview', async () => {
  const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
  const { chromium } = requireServer('playwright-core');
  const systemBrowser = process.env.MCP_TEST_BROWSER
    || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
  const browser = await chromium.launch({
    ...(systemBrowser ? { executablePath: systemBrowser } :
      process.platform === 'win32' ? { channel: 'msedge' } : {}),
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const runtime = (name: string) => stripTypeScriptTypes(
      readFileSync(new URL('../src/plugins/' + name + '.ts', import.meta.url), 'utf8'),
    ).replace(/^import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?/gm, '').replace(/^export /gm, '');
    await page.addScriptTag({ content: [
      'window.atelierDesktop = { isElectron: true, pluginV3: {} };',
      'const PLUGIN_LIMITS = ' + JSON.stringify({ maxTileRegionDim: PLUGIN_LIMITS.maxTileRegionDim }) + ';',
      runtime('pluginV3Policy'), runtime('pluginV3Client'),
    ].join('\n') });
    const result = await page.evaluate(`(async () => {
      const width = 48, height = 32;
      const dest = new Uint8Array(width * height * 4);
      const at = (x, y) => Array.from(dest.slice((x + y * width) * 4, (x + y * width + 1) * 4));
      const writes = [];
      const tx = { createRpcHandler: () => async (method, params, buffer) => {
        const r = params.rect ?? params.patch;
        const bytes = buffer ? new Uint8Array(buffer) : new Uint8Array(r.width * r.height * 4);
        if (method === 'pixels.write') writes.push(r.width);
        for (let y = 0; y < r.height; y++) {
          const start = ((y + r.y) * width + r.x) * 4, off = y * r.width * 4;
          if (buffer) dest.set(bytes.subarray(off, off + r.width * 4), start);
          else bytes.set(dest.subarray(start, start + r.width * 4), off);
        }
        return { result: r, buffer: bytes.buffer };
      } };
      const run = (toolName, args) =>
        window.executeMcpCanvasTool({ tx, canvasInfo: { width, height }, toolName, args: { layerId: 'paint', ...args },
          allowWrite: true, isCollaborativeRoom: false });
      const stroke = { points: [{ x: 4, y: 6 }, { x: 20, y: 6, pressure: 0.8 }], size: 5, color: '#ff0000' };
      const line = await run('pixels.draw_stroke', stroke);
      const red = at(10, 6);
      await run('pixels.draw_stroke', { ...stroke, eraser: true });
      const erased = at(10, 6);
      const area = { x: 12, y: 12, width: 12, height: 12 };
      const shape = await run('pixels.draw_shape', { shape: 'ellipse', fillColor: '#00ff00', ...area });
      const green = at(18, 18);
      const png = await run('pixels.read_region', { ...area, format: 'png' });
      const copy = await run('pixels.write_region', { ...area, x: 30, pngBase64: png.result.pngBase64 });
      const preview = await run('canvas.capture_preview', { maxSide: 24 });
      return { red, erased, green, copied: at(36, 18), writes, preview: preview.result,
        flags: [line.mutated, shape.mutated, png.mutated, copy.mutated, preview.mutated] };
    })()`);
    assert.deepEqual(result.red, [255, 0, 0, 255]);
    assert.deepEqual(result.erased, [0, 0, 0, 0]);
    assert.deepEqual(result.green, [0, 255, 0, 255]);
    assert.deepEqual(result.copied, result.green);
    assert.deepEqual(result.flags, [true, true, false, true, false]);
    assert.ok(result.writes.every((n: number) => n < 48));
    assert.equal(result.preview.width, 24);
    assert.equal(result.preview.height, 16);
    assert.match(result.preview.pngBase64, /^iVBOR/);
  } finally { await browser.close(); }
});

// Run only the MCP handlers with a temporary userData folder. No app, window or resident server.
test('persistent IPC preferences, connection publication, restart and revocation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lumina-mcp-settings-'));
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const handlers = main.slice(main.indexOf('type McpPreferences ='), main.indexOf("ipcMain.handle(\n  'atelier:plugin-v3-save-mcp-client'"));
  assert.match(main, /createWindow\(\);\s+await initializeMcp\(\);/);
  const live = () => JSON.parse(readFileSync(join(root, 'mcp-connection.json'), 'utf8'));
  const servers: LocalMcpServer[] = [];
  const boot = async () => {
    const instance = server();
    servers.push(instance);
    const calls = new Map<string, Function>();
    const ipcMain = { handle: (name: string, fn: Function) => calls.set(name, fn) };
    const body = stripTypeScriptTypes(handlers);
    const init = new Function('app', 'ipcMain', 'localMcpServer', 'fs', 'path', 'crypto', 'process', '__dirname',
      'isAuthorizedMainSender', 'gotSingleLock', body + '\nreturn initializeMcp();');
    await init({ getPath: () => root, isPackaged: true }, ipcMain, instance, fs, path, crypto, process, root, () => true, true);
    return (action: string, arg?: unknown) => calls.get('atelier:plugin-v3-mcp-server-' + action)!({}, arg);
  };
  try {
    const first = await boot();
    assert.equal(first('status').preferredPort, 47831);
    assert.equal(live().running, false);
    assert.throws(() => first('set-config', { preferredPort: 80 }));
    const unused = server();
    const port = (await unused.start()).port;
    await unused.stop();
    first('set-config', { autoStart: true, preferredPort: port, persistWrite: true });
    const started = await first('start');
    assert.equal(started.allowWrite, true);
    assert.equal(live().port, port);
    const rotated = first('rotate-token').token;
    assert.notEqual(rotated, started.token);
    assert.equal(live().token, rotated);
    await first('stop');
    assert.equal(live().running, false);
    assert.equal(live().token, null);
    const second = await boot();
    assert.equal(live().token, rotated);
    assert.equal(live().allowWrite, true);
    assert.equal(live().port, port);
    second('set-write', false);
    assert.equal(live().allowWrite, false);
    assert.equal(second('status').persistWrite, false);
    await second('stop');
    const third = await boot();
    assert.equal(live().allowWrite, false);
    assert.equal(live().running, true);
    assert.equal(third('status').connectionFilePath, join(root, 'mcp-connection.json'));
    await third('stop');
    assert.equal(live().running, false);
    assert.equal(fs.readdirSync(root).length, 2);
  } finally {
    for (const instance of servers) await instance.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
