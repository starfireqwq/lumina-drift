import test from 'node:test';
import assert from 'node:assert/strict';
import { foilExportSize, foilExportSizes, foilExportTooLong } from '../src/engine/foilMotionExport.ts';
import { cardCorner } from '../src/engine/foilCard.ts';
import { gifDelay } from '../src/engine/ExportEngine.ts';
import { foilMotionHome, foilMotionOf } from '../src/components/workspace/useFoilLayer.ts';

test('video is offered in 1080p, 2K and 4K, GIF and APNG up to 1080p', () => {
  assert.deepEqual([foilExportSizes('mp4'), foilExportSizes('webm')], [['1080p', '2k', '4k'], ['1080p', '2k', '4k']]);
  for (const format of ['gif', 'apng'] as const) assert.deepEqual(foilExportSizes(format), ['480p', '720p', '1080p']);
  const at = (w: number, h: number) => (['1080p', '2k', '4k'] as const).map((s) => Object.values(foilExportSize(w, h, s)).join('x'));
  assert.deepEqual(at(1920, 1080), ['1920x1080', '2560x1440', '3840x2160']);
  assert.deepEqual(at(600, 600), ['1080x1080', '1440x1440', '2160x2160']);
  assert.deepEqual(at(2160, 3840), ['1080x1920', '1440x2560', '2160x3840']);
  assert.deepEqual(foilExportSize(600, 600, '480p'), { width: 480, height: 480 });
});
test('GIF and APNG stop at ten seconds, video does not', () => {
  for (const format of ['gif', 'apng'] as const) assert.deepEqual([foilExportTooLong(format, { fps: 24, length: 240 }), foilExportTooLong(format, { fps: 24, length: 241 })], [false, true]);
  assert.equal(foilExportTooLong('mp4', { fps: 60, length: 1800 }), false);
});
test('no work, however large or long, gets past 4K, and its proportions stay', () => {
  for (const [w, h] of [[8600, 6000], [6000, 8600], [20000, 400], [400, 20000], [1, 1], [16384, 16384]]) {
    const { width, height } = foilExportSize(w, h, '4k');
    assert.ok(Math.max(width, height) <= 3840 && Math.min(width, height) <= 2160, `${w}x${h}: ${width}x${height}`);
    assert.ok(width % 2 === 0 && height % 2 === 0 && Math.abs(width - (height * w) / h) <= 2 + (2 * w) / h, `${w}x${h}: ${width}x${height}`);
  }
});
test('the card stays in the picture however far it leans', () => {
  for (const [w, h] of [[1920, 1080], [1080, 1920], [1000, 1000], [3000, 400]]) for (const x of [-1, -.5, 0, .5, 1]) for (const y of [-1, 0, 1]) for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const [px, py, pw] = cardCorner(u, v, x, y, w, h);
    assert.ok(pw > 0 && Math.abs(px / pw) <= 1 && Math.abs(py / pw) <= 1, `${w}x${h} ${x},${y}: ${px / pw},${py / pw}`);
  }
});
test('a GIF is as long as its pictures say', () => {
  for (const fps of [12, 24, 25, 30, 50]) {
    let total = 0;
    for (let i = 0; i < fps * 3; i++) total += gifDelay(i, 1, fps);
    assert.equal(total, 3000, `${fps} FPS`);
  }
});
test('the motion of the user comes before that of somebody else, and is written on a foil layer of the user', () => {
  const foil = { enabled: true, foil: { enabled: true, opacity: 1 } }, motion = { fps: 30, length: 90, keys: [{ frame: 0, x: 0, y: 0, easing: 'linear' }] };
  const layer = (id: string, sortOrder: number, meta: object) => ({ id, sortOrder, meta }) as never;
  const mine = (l: { id: string }) => l.id.startsWith('me');
  const other = layer('other', 9, { effects: foil, foilMotion: motion }), plain = layer('me-plain', 8, {}), low = layer('me-low', 1, { effects: foil }), high = layer('me-high', 2, { effects: foil });
  assert.equal(foilMotionOf([plain, low], mine), null);
  assert.equal(foilMotionHome([plain], mine), null);
  assert.equal(foilMotionOf([other, low, high], mine)?.mine, false);
  assert.equal(foilMotionHome([other, low, high], mine), high);
  const kept = layer('me-kept', 0, { effects: foil, foilMotion: motion });
  assert.equal(foilMotionOf([other, high, kept], mine)?.layer, kept);
  assert.equal(foilMotionHome([other, high, kept], mine), kept);
});
