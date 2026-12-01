import assert from 'node:assert/strict';
import { compressTileBuffer, decodePacket, decompressTileBuffer, type CanvasSnapshotBundle, type TileData } from '@atelier/shared';
import { buildApp } from '../src/app';

async function main() {
  const fastify = await buildApp();
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  const addr = fastify.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Login as admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };

    // Create a 4000×4000 large canvas
    const createRes = await fetch(`${baseUrl}/api/canvases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Phase2.6 Large Stream Canvas', width: 4000, height: 4000 }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { canvas: { id: string }; layers: Array<{ id: string }> };
    const canvasId = created.canvas.id;
    const layerId = created.layers[0].id;

    // Build realistic 80-tile snapshot (raw + lz4 mixed) and save at seq 0
    const rawRgba = new Uint8Array(256 * 256 * 4);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const i = (y * 256 + x) * 4;
        rawRgba[i] = y % 16 === 0 ? 40 : 210;
        rawRgba[i + 1] = 190;
        rawRgba[i + 2] = 240;
        rawRgba[i + 3] = 255;
      }
    }
    const packed = compressTileBuffer(rawRgba, 'lz4');
    const tiles: TileData[] = Array.from({ length: 80 }, (_, idx) => ({
      col: idx % 16,
      row: Math.floor(idx / 16),
      width: 256,
      height: 256,
      compression: 'lz4',
      data: Array.from(packed.data) as unknown as Uint8Array,
      byteLength: packed.data.byteLength,
    }));

    const bundle: CanvasSnapshotBundle = {
      canvasId,
      seq: 0,
      width: 4000,
      height: 4000,
      layers: [{ layerId, tiles, vectorStrokes: [] }],
      createdAt: Date.now(),
    };

    const saveRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bundle, seq: 0 }),
    });
    assert.equal(saveRes.status, 201);

    // 1. Compare JSON vs MessagePack wire payload size and verify lossless tile decode
    const jsonRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(jsonRes.status, 200);
    const jsonBuf = Buffer.from(await jsonRes.arrayBuffer());

    const msgpackRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot?format=msgpack`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/x-msgpack' },
    });
    assert.equal(msgpackRes.status, 200);
    assert.ok((msgpackRes.headers.get('content-type') || '').includes('application/x-msgpack'));
    const msgpackBuf = Buffer.from(await msgpackRes.arrayBuffer());

    assert.ok(
      msgpackBuf.byteLength < jsonBuf.byteLength * 0.6,
      `msgpack snapshot (${msgpackBuf.byteLength}B) should be >40% smaller than JSON (${jsonBuf.byteLength}B)`,
    );
    const decodedSnap = decodePacket(new Uint8Array(msgpackBuf)) as any;
    assert.equal(decodedSnap.bundle.layers.length, 1);
    assert.equal(decodedSnap.bundle.layers[0].tiles.length, 80);
    const firstTile = decodedSnap.bundle.layers[0].tiles[0];
    const restoredRgba = decompressTileBuffer(firstTile.data, 'lz4', rawRgba.byteLength);
    assert.deepEqual(restoredRgba, rawRgba, 'msgpack snapshot tile must decode 100% losslessly');

    // 2. Verify /snapshot/manifest + /snapshot/chunk paginated binary streaming
    const manifestRes = await fetch(`${baseUrl}/api/canvases/${canvasId}/snapshot/manifest`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(manifestRes.status, 200);
    const manifest = (await manifestRes.json()) as {
      seq: number;
      layers: Array<{ layerId: string; tileCount: number }>;
    };
    assert.equal(manifest.layers.length, 1);
    assert.equal(manifest.layers[0].layerId, layerId);
    assert.equal(manifest.layers[0].tileCount, 80);

    const streamedTiles: TileData[] = [];
    let offset = 0;
    let pages = 0;
    while (true) {
      const chunkRes = await fetch(
        `${baseUrl}/api/canvases/${canvasId}/snapshot/chunk?layerId=${encodeURIComponent(layerId)}&offset=${offset}&limit=32&format=msgpack`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      assert.equal(chunkRes.status, 200);
      assert.ok((chunkRes.headers.get('content-type') || '').includes('application/x-msgpack'));
      const chunk = decodePacket(new Uint8Array(await chunkRes.arrayBuffer())) as {
        tiles: TileData[];
        hasMore: boolean;
        total: number;
      };
      pages++;
      streamedTiles.push(...chunk.tiles);
      if (!chunk.hasMore) break;
      offset += chunk.tiles.length;
    }
    assert.equal(pages, 3, '80 tiles at limit=32 should stream in 3 chunks (32+32+16)');
    assert.equal(streamedTiles.length, 80);
    const lastRestored = decompressTileBuffer(streamedTiles[79].data as Uint8Array, 'lz4', rawRgba.byteLength);
    assert.deepEqual(lastRestored, rawRgba, 'chunk-streamed last tile must decode 100% losslessly');

    const savingsPct = ((1 - msgpackBuf.byteLength / jsonBuf.byteLength) * 100).toFixed(1);
    console.log(
      `✅ v1.5.7 Phase 2.6 snapshot msgpack (${msgpackBuf.byteLength}B vs JSON ${jsonBuf.byteLength}B, -${savingsPct}%) & chunked streaming (3 pages / 80 tiles) passed!`,
    );
  } finally {
    await fastify.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
