import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type DeformAnimMeta,
  buildSubdividedMeshGrid,
  computeBoundsSignatureFromAlpha,
  computeDeformedMeshPositions,
  computePuppetPinWeights,
  deformStateSignature,
  detectDeformShapeChange,
  evaluateDeformKeyframeAt,
  layerAttachmentHashes,
  packDeformMeshAttachment,
  unpackDeformMeshAttachment,
  upsertDeformKeyframe,
} from '@atelier/shared';
import { rasterizeDeformedMeshRgba } from '../src/engine/deformMeshAttachments.ts';

test('A3.1 LDFM binary attachment pack/unpack round-trip & compact meta', () => {
  const bounds = { minX: 10, minY: 20, width: 120, height: 80 };
  const mesh = buildSubdividedMeshGrid(bounds, 200, 160, 4, 4, 2);
  const packed = packDeformMeshAttachment(mesh);
  assert.ok(packed.byteLength > 24);
  const unpacked = unpackDeformMeshAttachment(packed);
  assert.ok(unpacked);
  assert.equal(unpacked.mode, 'mesh');
  assert.equal(unpacked.vertexCount, mesh.vertexCount);
  assert.equal(unpacked.triangleCount, mesh.triangleCount);
  assert.deepEqual(Array.from(unpacked.indices), Array.from(mesh.indices));
  for (let i = 0; i < mesh.restPositions.length; i++) {
    assert.ok(Math.abs(unpacked.restPositions[i] - mesh.restPositions[i]) < 1e-5);
  }
  // Meta holds only the hash & compact keyframe deltas (well under 32 KB server limit)
  const fakeHash = 'a'.repeat(64);
  const meta: DeformAnimMeta = {
    enabled: true,
    mode: 'mesh',
    meshHash: fakeHash,
    gridCols: 4,
    gridRows: 4,
    bounds,
    keyframes: upsertDeformKeyframe([], {
      frame: 0,
      easing: 'easeInOut',
      gridDeltas: new Array(25 * 2).fill(0),
    }),
  };
  assert.ok(JSON.stringify(meta).length < 4096);
  assert.deepEqual(layerAttachmentHashes({ meta: { deformAnim: meta } }), [fakeHash]);
});

test('A3.1 puppet pin weights sum to 1, easing curves interpolate & rest pose is exact', () => {
  const bounds = { minX: 0, minY: 0, width: 100, height: 100 };
  const mesh = buildSubdividedMeshGrid(bounds, 100, 100, 2, 2, 2);
  const pins = [
    { id: 'p0', restX: 20, restY: 20, weight: 1 },
    { id: 'p1', restX: 80, restY: 80, weight: 1 },
  ];
  const weights = computePuppetPinWeights(mesh.restPositions, pins, 141);
  for (let v = 0; v < mesh.vertexCount; v++) {
    const sum = weights[v * 2] + weights[v * 2 + 1];
    assert.ok(Math.abs(sum - 1) < 1e-5, `row ${v} weights sum=${sum}`);
  }
  const puppetData = { ...mesh, mode: 'puppet' as const, controlCount: 2, weights };
  const meta: DeformAnimMeta = {
    enabled: true,
    mode: 'puppet',
    meshHash: 'b'.repeat(64),
    bounds,
    pins,
    keyframes: [
      { frame: 0, easing: 'easeIn', pins: { p0: { dx: 0, dy: 0 }, p1: { dx: 0, dy: 0 } } },
      { frame: 10, easing: 'linear', pins: { p0: { dx: 20, dy: 0 }, p1: { dx: 20, dy: 0 } } },
    ],
  };

  // Rest pose at frame 0 matches vertex positions identically
  const at0 = computeDeformedMeshPositions(puppetData, meta, 0);
  for (let i = 0; i < at0.length; i++) {
    assert.ok(Math.abs(at0[i] - mesh.restPositions[i]) < 1e-4);
  }
  // easeIn at t=0.5 => 0.125 * 20 = 2.5px shift on all vertices (uniform rigid translation)
  const midEval = evaluateDeformKeyframeAt(meta, 5);
  assert.ok(Math.abs(midEval.pins.p0.dx - 2.5) < 1e-4);
  const at5 = computeDeformedMeshPositions(puppetData, meta, 5);
  for (let v = 0; v < mesh.vertexCount; v++) {
    assert.ok(Math.abs((at5[v * 2] - mesh.restPositions[v * 2]) - 2.5) < 1e-3);
  }
  assert.notEqual(deformStateSignature(meta, 0), deformStateSignature(meta, 5));
});

test('A3.1 silhouette shape-change detection flags drastic edits only', () => {
  const w = 64;
  const h = 64;
  const makeRect = (x0: number, y0: number, x1: number, y1: number) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 200; rgba[i + 1] = 100; rgba[i + 2] = 50; rgba[i + 3] = 255;
      }
    }
    return computeBoundsSignatureFromAlpha(rgba, w, h);
  };
  const base = makeRect(16, 16, 48, 48);
  const minor = makeRect(16, 16, 49, 49);
  const drastic = makeRect(4, 4, 60, 60);
  assert.equal(detectDeformShapeChange(base, minor).changed, false);
  assert.equal(detectDeformShapeChange(base, drastic).changed, true);
});

test('A3.1 CPU rasterizer matches un-deformed image within <= 2 per channel', () => {
  const w = 64;
  const h = 64;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 8; y < 56; y++) {
    for (let x = 8; x < 56; x++) {
      const i = (y * w + x) * 4;
      src[i] = (x * 4) & 255;
      src[i + 1] = (y * 4) & 255;
      src[i + 2] = 180;
      src[i + 3] = 255;
    }
  }
  const mesh = buildSubdividedMeshGrid({ minX: 0, minY: 0, width: w, height: h }, w, h, 4, 4, 2);
  const out = rasterizeDeformedMeshRgba(src, w, h, mesh, mesh.restPositions);
  let maxDiff = 0;
  for (let y = 10; y < 54; y++) {
    for (let x = 10; x < 54; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        maxDiff = Math.max(maxDiff, Math.abs(out[i + c] - src[i + c]));
      }
    }
  }
  assert.ok(maxDiff <= 2, `Expected max channel diff <= 2, got ${maxDiff}`);
});
