import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalMcpServer } from '../electron/mcpServer.ts';
import { assertMcpToolAllowed, MCP_READ_ONLY_TOOLS, MCP_WRITE_TOOLS } from '../src/plugins/pluginV3Policy.ts';
import { executeMcpCanvasTool, type McpCanvasHostExtras } from '../src/plugins/pluginV3Client.ts';

function drawHollowBox(buf: Uint8Array, w: number, x0: number, y0: number, bw: number, bh: number, thickness = 2) {
  for (let y = y0; y < y0 + bh; y++) {
    for (let x = x0; x < x0 + bw; x++) {
      const border = x < x0 + thickness || x >= x0 + bw - thickness || y < y0 + thickness || y >= y0 + bh - thickness;
      if (!border) continue;
      const o = (y * w + x) * 4;
      buf[o] = 20; buf[o + 1] = 20; buf[o + 2] = 25; buf[o + 3] = 255;
    }
  }
}

function fillInterior(buf: Uint8Array, w: number, x0: number, y0: number, bw: number, bh: number, rgba: [number, number, number, number]) {
  for (let y = y0; y < y0 + bh; y++) {
    for (let x = x0; x < x0 + bw; x++) {
      const o = (y * w + x) * 4;
      buf[o] = rgba[0]; buf[o + 1] = rgba[1]; buf[o + 2] = rgba[2]; buf[o + 3] = rgba[3];
    }
  }
}

function createMemoryTx(width: number, height: number, initial: Record<string, Uint8Array>) {
  const layers = new Map<string, Uint8Array>(Object.entries(initial));
  let seq = 1;
  const tx = {
    createRpcHandler: () => async (method: string, params: Record<string, unknown>, buffer?: ArrayBuffer) => {
      if (method === 'layers.create') {
        const id = `created_${seq++}`;
        layers.set(id, new Uint8Array(width * height * 4));
        return { result: { id, name: params.name ?? id } };
      }
      if (method === 'pixels.read') {
        const layer = layers.get(String(params.layerId));
        if (!layer) throw new Error(`Missing layer ${String(params.layerId)}`);
        const r = params.rect as { x: number; y: number; width: number; height: number };
        const out = new Uint8Array(r.width * r.height * 4);
        for (let row = 0; row < r.height; row++) {
          const srcOff = ((r.y + row) * width + r.x) * 4;
          out.set(layer.subarray(srcOff, srcOff + r.width * 4), row * r.width * 4);
        }
        return { result: r, buffer: out.buffer };
      }
      if (method === 'pixels.write') {
        const layer = layers.get(String(params.layerId));
        if (!layer) throw new Error(`Missing layer ${String(params.layerId)}`);
        const p = params.patch as { x: number; y: number; width: number; height: number };
        const bytes = new Uint8Array(buffer!);
        for (let row = 0; row < p.height; row++) {
          const dstOff = ((p.y + row) * width + p.x) * 4;
          layer.set(bytes.subarray(row * p.width * 4, (row + 1) * p.width * 4), dstOff);
        }
        return { result: p };
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };
  return { tx: tx as never, layers };
}

test('advanced animation, camera and layer effects tools obey policy and server registry', async () => {
  const newWrite = ['animation.inbetween', 'animation.auto_color', 'animation.create_folder', 'animation.add_cel', 'camera.set', 'layers.set_effects'] as const;
  assert.ok((MCP_READ_ONLY_TOOLS as readonly string[]).includes('camera.get_state'));
  for (const tool of newWrite) {
    assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes(tool));
    assert.throws(() => assertMcpToolAllowed(tool, false), /read-only/);
    assert.doesNotThrow(() => assertMcpToolAllowed(tool, true));
  }
  const srv = new LocalMcpServer(async () => ({}));
  const status = await srv.start({ allowWrite: true });
  try {
    assert.ok((status.toolCount ?? 0) >= 48);
  } finally {
    await srv.stop();
  }
});

test('animation.inbetween draws centered mid-frame pixels between two keyframe layers', async () => {
  const width = 96, height = 64;
  const frameA = new Uint8Array(width * height * 4);
  const frameB = new Uint8Array(width * height * 4);
  drawHollowBox(frameA, width, 12, 16, 24, 24, 2);
  drawHollowBox(frameB, width, 56, 16, 24, 24, 2);
  const { tx, layers } = createMemoryTx(width, height, { keyA: frameA, keyB: frameB });
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const out = await executeMcpCanvasTool({
      tx,
      canvasInfo: { width, height, dpi: 300, tileSize: 256 },
      toolName: 'animation.inbetween',
      args: { fromLayerId: 'keyA', toLayerId: 'keyB', t: 0.5, namePrefix: 'Mid' },
      allowWrite: true,
      isCollaborativeRoom: false,
    });
    assert.equal(out.mutated, true);
    const res = out.result as { createdLayerIds: string[]; targetLayerIds: string[] };
    assert.equal(res.createdLayerIds.length, 1);
    const mid = layers.get(res.targetLayerIds[0])!;
    let sumX = 0, count = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (mid[(y * width + x) * 4 + 3] > 60) { sumX += x; count++; }
      }
    }
    assert.ok(count > 40, `Expected non-empty in-between line pixels, got ${count}`);
    const centroidX = sumX / count;
    assert.ok(centroidX > 36 && centroidX < 56, `Expected mid-frame centroid near ~46, got ${centroidX.toFixed(1)}`);
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});

test('animation.auto_color transfers closed-region colors to next frame with zero background leak', async () => {
  const width = 96, height = 64;
  const refLine = new Uint8Array(width * height * 4);
  const refColor = new Uint8Array(width * height * 4);
  const nextLine = new Uint8Array(width * height * 4);
  // Two closed boxes: left red, right blue, shifted slightly right in next frame
  drawHollowBox(refLine, width, 12, 16, 26, 26, 2);
  drawHollowBox(refLine, width, 52, 16, 26, 26, 2);
  fillInterior(refColor, width, 14, 18, 22, 22, [220, 40, 40, 255]);
  fillInterior(refColor, width, 54, 18, 22, 22, [40, 90, 230, 255]);

  drawHollowBox(nextLine, width, 16, 16, 26, 26, 2);
  drawHollowBox(nextLine, width, 56, 16, 26, 26, 2);

  const { tx, layers } = createMemoryTx(width, height, { refLine, refColor, nextLine });
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const out = await executeMcpCanvasTool({
      tx,
      canvasInfo: { width, height, dpi: 300, tileSize: 256 },
      toolName: 'animation.auto_color',
      args: {
        referenceLineLayerId: 'refLine',
        referenceColorLayerId: 'refColor',
        targetLineLayerIds: ['nextLine'],
      },
      allowWrite: true,
      isCollaborativeRoom: false,
    });
    assert.equal(out.mutated, true);
    const res = out.result as { frames: Array<{ colorLayerId: string; filledRegions: number }> };
    assert.equal(res.frames.length, 1);
    assert.equal(res.frames[0].filledRegions, 2);
    const colored = layers.get(res.frames[0].colorLayerId)!;
    const sample = (x: number, y: number) => Array.from(colored.slice((y * width + x) * 4, (y * width + x + 1) * 4));
    const leftPx = sample(28, 28);
    const rightPx = sample(68, 28);
    const bgPx = sample(2, 2);
    assert.ok(leftPx[0] > 180 && leftPx[2] < 80 && leftPx[3] === 255, `Expected red in left box, got ${leftPx}`);
    assert.ok(rightPx[2] > 180 && rightPx[0] < 80 && rightPx[3] === 255, `Expected blue in right box, got ${rightPx}`);
    assert.deepEqual(bgPx, [0, 0, 0, 0], 'Background must remain completely unpainted (zero leak)');
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});

test('hostExtras bridges animation folder, cel, 2D camera and 2D foil layer effects', async () => {
  const { tx } = createMemoryTx(32, 32, {});
  let savedCam: Record<string, unknown> = { enabled: false };
  let savedEffects: unknown = null;
  const hostExtras: McpCanvasHostExtras = {
    createAnimationFolder: async ({ name, celCount }) => ({ folderId: 'af_1', celIds: Array.from({ length: celCount ?? 1 }, (_, i) => `cel_${i + 1}`) }),
    addAnimationCel: async ({ folderId, frame }) => ({ layerId: 'cel_new', folderId, frame: frame ?? 0 }),
    getCameraState: () => savedCam,
    setCameraState: async (input) => { savedCam = { ...savedCam, ...input, enabled: true }; return savedCam; },
    setLayerEffects: async (layerId, effects) => { savedEffects = effects; return { layerId, effects }; },
  };
  const prevDesktop = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { atelierDesktop: { isElectron: true, pluginV3: {} } };
  try {
    const folder = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'animation.create_folder', args: { name: 'Walk', celCount: 3 }, allowWrite: true, isCollaborativeRoom: false,
    });
    assert.deepEqual((folder.result as { celIds: string[] }).celIds, ['cel_1', 'cel_2', 'cel_3']);

    await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'camera.set', args: { width: 1920, height: 1080, scale: 1.25 }, allowWrite: true, isCollaborativeRoom: false,
    });
    const cam = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'camera.get_state', args: {}, allowWrite: false, isCollaborativeRoom: false,
    });
    assert.equal((cam.result as { scale: number }).scale, 1.25);

    const fx = await executeMcpCanvasTool({
      tx, hostExtras, canvasInfo: { width: 32, height: 32, dpi: 300, tileSize: 256 },
      toolName: 'layers.set_effects',
      args: { layerId: 'L1', enabled: true, effects: { foil: { enabled: true, color: '#f5c542', opacity: 0.9 } } },
      allowWrite: true, isCollaborativeRoom: false,
    });
    assert.equal(fx.mutated, true);
    assert.ok(savedEffects && (savedEffects as { enabled: boolean; foil?: { enabled: boolean } }).enabled === true);
    assert.equal((savedEffects as { foil?: { enabled: boolean } }).foil?.enabled, true);
  } finally {
    (globalThis as Record<string, unknown>).window = prevDesktop;
  }
});
