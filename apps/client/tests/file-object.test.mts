import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachmentHashesOf, liveFileCorners, liveFileMatrix, normalizeLiveLayerMeta, placeLiveFile, resizedLayerMeta,
  type LayerModel, type LiveAffine, type LiveFileParams, type LiveLayerMeta,
} from '@atelier/shared';
import { decodeScale } from '../src/engine/liveLayer/fileSource.ts';
import { fileRecipeMark } from '../src/engine/liveLayer/LiveLayerHost.ts';
import { multiplyAffine } from '../src/engine/liveLayer/liveTransform.ts';
import { filesInExport } from '../src/utils/export3DNotice.ts';
import { frameOnCorners, transformBoxAffine } from '../src/utils/transformProjection.ts';

const PART = 'a'.repeat(64), NEXT = 'b'.repeat(64);
const params = (more: Partial<LiveFileParams> = {}): LiveFileParams => ({
  fileName: 'photo.png', contentHash: 'abc', width: 4000, height: 3000, placement: { x: 10, y: 20, scale: 0.5 }, parts: [PART, NEXT], mime: 'image/png', ...more,
});
const live = (p = params()): LiveLayerMeta => ({ kind: 'file', params: p, bake: { rev: 3, fingerprint: 'seen' } });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('a file object survives being stored, and damaged data falls back to a plain linked image', () => {
  const stored = normalizeLiveLayerMeta(JSON.parse(JSON.stringify(live(params({ matrix: [0, 1, -1, 0, 5, 6], resample: 'cubic' })))));
  assert.deepEqual(stored?.kind === 'file' && stored.params, params({ matrix: [0, 1, -1, 0, 5, 6], resample: 'cubic' }));
  const bad = normalizeLiveLayerMeta(live(params({ matrix: [0, 0, 0, 0, 1, 1], parts: [PART, 'no hash'], mime: 'text/html' })));
  assert.ok(bad?.kind === 'file');
  assert.equal(bad.params.matrix, undefined);
  assert.equal(bad.params.parts, undefined);
  assert.equal(bad.params.mime, undefined);
  assert.deepEqual(liveFileMatrix(bad.params), [0.5, 0, 0, 0.5, 10, 20]);
});

test('its pieces are attachments of the layer', () => {
  assert.deepEqual(attachmentHashesOf([{ meta: { live: live() } }, { meta: { live: live(params({ parts: [NEXT] })) } }, { meta: null }]), [PART, NEXT]);
});

test('a tenth and back, or four quarter turns, is exactly the first place', () => {
  const first = placeLiveFile(params(), [1, 0, 0, 1, -100, 40]);
  const about = (m: LiveAffine, x: number, y: number): LiveAffine => multiplyAffine([1, 0, 0, 1, x, y], multiplyAffine(m, [1, 0, 0, 1, -x, -y]));
  let now = first;
  for (const s of [0.1, 10, 1 / 3, 3]) now = placeLiveFile(now, multiplyAffine(about([s, 0, 0, s, 0, 0], 333.3, 77.7), liveFileMatrix(now)));
  assert.deepEqual(now.matrix, first.matrix);
  const c = Math.cos(Math.PI / 2), s = Math.sin(Math.PI / 2);
  for (let i = 0; i < 4; i++) now = placeLiveFile(now, multiplyAffine(about([c, s, -s, c, 0, 0], 1900, 1540), liveFileMatrix(now)));
  assert.deepEqual(now.matrix, first.matrix);
});

test('resizing the canvas moves it with the picture and asks for a new drawing', () => {
  const p = placeLiveFile(params(), [0.5, 0.5, -0.5, 0.5, 100, 50]);
  const next = resizedLayerMeta({ live: live(p) }, { dx: 30, dy: -10, from: { width: 100, height: 100 }, to: { width: 200, height: 90 } })!.live!;
  assert.ok(next.kind === 'file');
  assert.deepEqual(next.params.matrix, [0.5, 0.5, -0.5, 0.5, 130, 40]);
  assert.equal(next.bake.fingerprint, '');
  // A recorded transform turns round the same spot of the picture
  const step: LiveAffine = [0, 1, -1, 0, 200, 0];
  const moved = resizedLayerMeta({ live: { kind: 'transform', params: { sourceId: 's', steps: [{ kind: 'affine', matrix: step }] }, bake: { rev: 0, fingerprint: 'x' } } },
    { dx: 30, dy: -10, from: { width: 1, height: 1 }, to: { width: 1, height: 1 } })!.live!;
  assert.ok(moved.kind === 'transform' && moved.params.steps[0].kind === 'affine');
  const m = moved.params.steps[0].matrix;
  // Old point (7, 9) → step → shifted must equal (37, -1) → new step
  near(m[0] * 37 + m[2] * -1 + m[4], step[0] * 7 + step[2] * 9 + step[4] + 30);
  near(m[1] * 37 + m[3] * -1 + m[5], step[1] * 7 + step[3] * 9 + step[5] - 10);
});

test('the transform frame lies on a turned picture and leaves it where it is', () => {
  const p = placeLiveFile(params(), [0.4, 0.3, -0.3, 0.4, 700, 100]);
  const corners = liveFileCorners(p);
  const xs = corners.map((q) => q.x), ys = corners.map((q) => q.y);
  const lifted = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), rotation: 0 };
  const box = frameOnCorners(lifted, corners);
  near(box.width, 2000);
  near(box.height, 1500);
  near(box.rotation, Math.atan2(0.3, 0.4));
  const m = transformBoxAffine(lifted, box);
  [m.a - 1, m.b, m.c, m.d - 1, m.e, m.f].forEach((v) => near(v, 0));
  // Pulled to twice its size along its own axes: still no slant
  const wide = transformBoxAffine(lifted, { ...box, width: box.width * 2, height: box.height * 2 });
  near(wide.a, 2);
  near(wide.b, 0);
  // Slanted or upright pictures get the plain box
  assert.equal(frameOnCorners(lifted, [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 10, y: 15 }, { x: 0, y: 10 }]), lifted);
  assert.equal(frameOnCorners(lifted, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), lifted);
});

test('the mark of a drawing changes with its place and its way of sampling, not with its name', () => {
  const p = placeLiveFile(params(), [1, 0, 0, 1, 0, 0]);
  assert.equal(fileRecipeMark(p), fileRecipeMark({ ...p, fileName: 'other.png' }));
  assert.notEqual(fileRecipeMark(p), fileRecipeMark(placeLiveFile(p, [1, 0, 0, 1, 1, 0])));
  assert.notEqual(fileRecipeMark(p), fileRecipeMark({ ...p, resample: 'nearest' }));
  assert.notEqual(fileRecipeMark(p), fileRecipeMark({ ...p, parts: [NEXT] }));
});

test('a small device decodes a large original smaller', () => {
  assert.equal(decodeScale(4000, 3000, 16_000_000), 1);
  near(decodeScale(8000, 8000, 16_000_000), 0.5);
  near(decodeScale(32_768, 100, 1e9), 0.5);
});

test('only files with layers warn about file objects', () => {
  const layer = (id: string, meta: LayerModel['meta']) => ({ id, name: id, layerType: 'raster', meta }) as LayerModel;
  const layers = [layer('photo', { live: live() }), layer('ink', null), layer('old', { live: { ...live(), detached: true } })];
  assert.deepEqual(filesInExport(layers, 'layered'), ['photo']);
  assert.deepEqual(filesInExport(layers, 'flat'), []);
});
