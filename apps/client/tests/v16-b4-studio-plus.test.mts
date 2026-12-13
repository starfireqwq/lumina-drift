import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';
import {
  evaluateColorDynamics,
  nextStrokeVelocity,
  normalizeBrushDynamics,
  normalizeColorDynamics,
  sanitizeBrushPresetDynamics,
  usesVelocityDynamics,
} from '@atelier/shared';
import { apngDelay, encodeApng, filterRowsSub } from '../src/engine/apngEncoder.ts';
import { buildSpriteAtlas, planSpriteSheet, spriteFrameName } from '../src/engine/spriteSheet.ts';
import { addOpacityFade, animationDisplay } from '../src/engine/AnimationEngine.ts';
import {
  endHoldMs,
  normalizeTimeLapseFinish,
  pacedOpTarget,
  timeLapseCropRect,
} from '../src/engine/timeLapseFinish.ts';
import {
  AUTOSAVE_KEEP,
  autoSaveStem,
  parseAutoSaveName,
  planAutoSavePrune,
  versionedAutoSaveName,
  nextAutoSaveName,
} from '../electron/autosaveVersions.ts';
import { groupAutoSaveVersions } from '../src/components/AutoSaveRestoreModal.tsx';
import { translations } from '../src/locales/all.ts';

const base = { pressure: 0.5, strokeProgress: 0, randH: 0, randS: 0, randL: 0, randMix: 0, strokeRandH: 0, strokeRandS: 0, strokeRandL: 0, strokeRandMix: 0 };

// ── B2 velocity dynamics & FG/BG jitter ──
test('B2: nextStrokeVelocity follows speed with smoothing and the full-speed threshold', () => {
  assert.equal(nextStrokeVelocity(0, 10, { fullSpeed: 2, smoothing: 0 }), 1);
  assert.equal(nextStrokeVelocity(0, 1, { fullSpeed: 2, smoothing: 0 }), 0.5);
  const smoothed = nextStrokeVelocity(0, 10, { fullSpeed: 2, smoothing: 0.5 });
  assert.ok(smoothed > 0 && smoothed < 1, `smoothed ${smoothed}`);
  assert.equal(nextStrokeVelocity(0.4, Number.NaN), nextStrokeVelocity(0.4, 0));
});

test('B2: velocity response is normalized and kept through normalizeBrushDynamics', () => {
  const d = normalizeBrushDynamics({ size: { velocity: true }, velocityResponse: { fullSpeed: 99, smoothing: 5 } } as never);
  assert.ok(d?.velocityResponse);
  assert.ok(d!.velocityResponse!.fullSpeed! <= 8);
  assert.ok(d!.velocityResponse!.smoothing! <= 0.95);
  assert.equal(usesVelocityDynamics(d), true);
  assert.equal(usesVelocityDynamics({ size: { pressure: 1 } } as never), false);
});

test('B2: fgBgJitter mixes towards the background colour by the random value', () => {
  const fg = { r: 0, g: 0, b: 0 };
  const bg = { r: 200, g: 200, b: 200 };
  const none = evaluateColorDynamics(fg, bg, { fgBgJitter: 1 }, { ...base, randFgBg: 0 });
  const full = evaluateColorDynamics(fg, bg, { fgBgJitter: 1 }, { ...base, randFgBg: 1 });
  const half = evaluateColorDynamics(fg, bg, { fgBgJitter: 0.5 }, { ...base, randFgBg: 1 });
  assert.equal(Math.round(none.r), 0);
  assert.equal(Math.round(full.r), 200);
  assert.equal(Math.round(half.r), 100);
  assert.equal(normalizeColorDynamics({ fgBgJitter: 3 } as never)?.fgBgJitter, 1);
});

test('B2: brush pack import sanitizes dynamics', () => {
  const preset = sanitizeBrushPresetDynamics({ id: 'x', name: 'x', properties: { dynamics: { velocityResponse: { fullSpeed: -4 } }, colorDynamics: { fgBgJitter: 9 } } } as never);
  const props = (preset as { properties: { colorDynamics?: { fgBgJitter?: number }; dynamics?: { velocityResponse?: { fullSpeed?: number } } } }).properties;
  assert.equal(props.colorDynamics?.fgBgJitter, 1);
  assert.ok((props.dynamics?.velocityResponse?.fullSpeed ?? 1) >= 0.3);
});

// ── A1 APNG & sprite sheet ──
function chunks(png: Uint8Array): Array<{ type: string; body: Uint8Array }> {
  const out: Array<{ type: string; body: Uint8Array }> = [];
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let o = 8;
  while (o < png.length) {
    const len = view.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    out.push({ type, body: png.subarray(o + 8, o + 8 + len) });
    o += 12 + len;
  }
  return out;
}

test('A1: encodeApng writes IHDR, acTL, fcTL/IDAT/fdAT with increasing sequence numbers', async () => {
  const w = 3;
  const h = 2;
  const frame = (v: number) => ({ rgba: new Uint8Array(w * h * 4).fill(v), delayMs: 125 });
  const png = await encodeApng([frame(10), frame(20), frame(30)], w, h, { loops: 0, deflate: async (d) => new Uint8Array(deflateSync(d)) });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const list = chunks(png);
  assert.deepEqual(list.map((c) => c.type), ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'IEND']);
  assert.equal(list[0].body[9], 6, 'RGBA colour type');
  assert.equal(new DataView(list[1].body.buffer, list[1].body.byteOffset).getUint32(0), 3);
  const seqs = list.filter((c) => c.type === 'fcTL' || c.type === 'fdAT').map((c) => new DataView(c.body.buffer, c.body.byteOffset).getUint32(0));
  assert.deepEqual(seqs, [0, 1, 2, 3, 4]);
  const raw = inflateSync(list[3].body);
  assert.equal(raw.length, (w * 4 + 1) * h);
  assert.equal(raw[0], 1, 'Sub filter');
});

test('A1: apngDelay and filterRowsSub', () => {
  assert.deepEqual(apngDelay(0), { num: 1, den: 1000 });
  assert.deepEqual(apngDelay(1e9), { num: 65535, den: 1000 });
  const rows = filterRowsSub(Uint8Array.from([5, 6, 7, 8, 7, 8, 9, 10]), 2, 1);
  assert.deepEqual([...rows], [1, 5, 6, 7, 8, 2, 2, 2, 2]);
});

test('A1: sprite sheet plan fits frames in a grid and downsizes past the max side', () => {
  const p = planSpriteSheet(5, 100, 50, { padding: 2 });
  assert.equal(p.columns, 3);
  assert.equal(p.rows, 2);
  assert.equal(p.sheetWidth, 304);
  assert.equal(p.rects[4].x, 102);
  assert.equal(p.rects[4].y, 52);
  const big = planSpriteSheet(16, 4000, 4000, { maxSide: 8192 });
  assert.ok(big.scale < 1 && big.sheetWidth <= 8192 && big.sheetHeight <= 8192);
  const atlas = buildSpriteAtlas(p, [1, 2, 1, 1, 3], 12, 'sheet.png');
  assert.equal(Object.keys(atlas.frames).length, 5);
  assert.equal(atlas.frames[spriteFrameName(1)].duration, Math.round(2 * 1000 / 12));
  assert.equal(atlas.meta.image, 'sheet.png');
  assert.equal(atlas.meta.frameTags[0].to, 4);
});

// ── A2 opacity fade keyframes ──
test('A2: addOpacityFade adds two opacity keyframes and keeps the motion', () => {
  const kfs = [{ frame: 0, x: 10, y: 20, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 0, pivotY: 0, opacity: 1, easing: 'linear' as const }];
  const fadeIn = addOpacityFade(kfs, 4, 6, 'in');
  const a = fadeIn.find((k) => k.frame === 4)!;
  const b = fadeIn.find((k) => k.frame === 10)!;
  assert.equal(a.opacity, 0);
  assert.equal(b.opacity, 1);
  assert.equal(a.x, 10);
  assert.equal(b.y, 20);
  const fadeOut = addOpacityFade(kfs, 0, 3, 'out');
  assert.equal(fadeOut.find((k) => k.frame === 0)!.opacity, 1);
  assert.equal(fadeOut.find((k) => k.frame === 3)!.opacity, 0);
  assert.equal(fadeOut.length, 2);
});

// ── A3 onion skin keys only ──
function folderLayers(marks: Array<'key' | 'inbetween' | undefined>) {
  const layers: Array<Record<string, unknown>> = [{ id: 'f', layerType: 'group', parentId: null, sortOrder: 0, isVisible: true, opacity: 1, meta: { animation: true } }];
  marks.forEach((mark, i) => layers.push({ id: `c${i}`, name: `c${i}`, layerType: 'raster', parentId: 'f', sortOrder: i, isVisible: true, opacity: 1, meta: { cel: { hold: 1, ...(mark ? { mark } : {}) } } }));
  return layers;
}

test('A3: keys-only onion skin skips inbetweens, and shows all when nothing is marked', () => {
  const onion = { enabled: true, prevColor: '#ff0000', nextColor: '#00ff00', opacity: 0.4, prevFramesCount: 1, nextFramesCount: 1, mode: 'tint' as const };
  const view = (keysOnly: boolean) => ({ time: 2, activeFolderId: 'f', onion: { ...onion, keysOnly } });
  const ids = (out: Array<{ id: string; onionTint?: number; visible?: boolean }>) => out.filter((l) => l.onionTint !== undefined).map((l) => l.id).sort();
  const marked = folderLayers(['key', 'inbetween', 'key', 'inbetween', 'key']);
  assert.deepEqual(ids(animationDisplay(marked as never, view(false), 100, 100) as never), ['c1', 'c3']);
  assert.deepEqual(ids(animationDisplay(marked as never, view(true), 100, 100) as never), ['c0', 'c4']);
  const plain = folderLayers([undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(ids(animationDisplay(plain as never, view(true), 100, 100) as never), ['c1', 'c3']);
});

// ── E1 time-lapse finishing ──
test('E1: crop rects, pacing and end hold', () => {
  assert.deepEqual(timeLapseCropRect(1600, 900, '1:1'), { sx: 350, sy: 0, sw: 900, sh: 900 });
  assert.deepEqual(timeLapseCropRect(1000, 1000, '9:16'), { sx: 218, sy: 0, sw: 563, sh: 1000 });
  assert.deepEqual(timeLapseCropRect(800, 600, 'original'), { sx: 0, sy: 0, sw: 800, sh: 600 });
  const r45 = timeLapseCropRect(1000, 2000, '4:5');
  assert.equal(r45.sw / r45.sh, 0.8);
  assert.equal(pacedOpTarget(1000, 0, 15), 1);
  assert.equal(pacedOpTarget(1000, 7500, 15), 500);
  assert.equal(pacedOpTarget(1000, 99999, 15), 1000);
  assert.equal(pacedOpTarget(1000, 10, 0), 1000);
  // A short drawing still fills the chosen length: the last of 4 operations plays at the target, not at 3/4 of it
  assert.equal(pacedOpTarget(4, 0, 15), 1);
  assert.equal(pacedOpTarget(4, 11_000, 15), 3);
  assert.equal(pacedOpTarget(4, 14_900, 15), 3);
  assert.equal(pacedOpTarget(4, 15_000, 15), 4);
  assert.equal(pacedOpTarget(1, 0, 15), 1);
  assert.equal(endHoldMs(0), 200);
  assert.equal(endHoldMs(3), 3000);
});

test('E1: normalizeTimeLapseFinish only accepts the offered values', () => {
  assert.deepEqual(normalizeTimeLapseFinish({ endHoldSec: 7 as never, targetSec: 30, crop: '4:5', watermark: 'x'.repeat(80) }), {
    endHoldSec: 1.5, endEffect: 'none', targetSec: 30, crop: '4:5', watermark: 'x'.repeat(40),
  });
  assert.equal(normalizeTimeLapseFinish({ crop: '2:3' as never }).crop, 'original');
});

// ── P1 rolling autosave ──
test('P1: versioned names round-trip and stay in the same picture', () => {
  const name = versionedAutoSaveName('My art_abc123.autosave.lumina', new Date(2026, 11, 7, 15, 30, 12));
  assert.equal(name, 'My art_abc123.autosave-20261207-153012.lumina');
  assert.equal(autoSaveStem(name!), 'My art_abc123');
  assert.equal(parseAutoSaveName(name!)!.at, new Date(2026, 11, 7, 15, 30, 12).getTime());
  assert.equal(versionedAutoSaveName('My art_abc123.autosave.lumina', new Date(2026, 11, 7, 15, 30, 12), 2), 'My art_abc123.autosave-20261207-153012-2.lumina');
  assert.equal(versionedAutoSaveName('plain.lumina', new Date()), null);
  const at = new Date(2026, 11, 7, 15, 30, 12);
  assert.equal(nextAutoSaveName('a_1.autosave.lumina', at, []), 'a_1.autosave-20261207-153012.lumina');
  // the seq-0 file was pruned but -3 still exists: never reuse a lower name in that second
  assert.equal(nextAutoSaveName('a_1.autosave.lumina', at, ['a_1.autosave-20261207-153012-3.lumina', 'b_2.autosave-20261207-153012-9.lumina']), 'a_1.autosave-20261207-153012-4.lumina');
  assert.equal(nextAutoSaveName('a_1.autosave.lumina', at, ['a_1.autosave-20261207-153012.lumina']), 'a_1.autosave-20261207-153012-1.lumina');
  assert.equal(autoSaveStem('other.lumina'), null);
});

test('P1: prune keeps the newest five of one picture, legacy single file goes first', () => {
  const files = [
    { fileName: 'a_1.autosave.lumina', mtimeMs: Date.now() },
    ...[1, 2, 3, 4, 5, 6].map((m) => ({ fileName: `a_1.autosave-2026120${m}-100000.lumina` })),
    { fileName: 'b_2.autosave-20261201-100000.lumina' },
  ];
  const drop = planAutoSavePrune(files, 'a_1', AUTOSAVE_KEEP);
  assert.deepEqual(drop.sort(), ['a_1.autosave-20261201-100000.lumina', 'a_1.autosave.lumina']);
  assert.equal(AUTOSAVE_KEEP, 5);
});

test('P1: restore list groups by picture, newest first', () => {
  const groups = groupAutoSaveVersions([
    { fileName: 'x', stem: 'Cat_1', at: 10, size: 1, legacy: false },
    { fileName: 'y', stem: 'Dog_2', at: 30, size: 1, legacy: false },
    { fileName: 'z', stem: 'Cat_1', at: 20, size: 1, legacy: false },
  ]);
  assert.deepEqual(groups.map((g) => g.title), ['Dog', 'Cat']);
  assert.deepEqual(groups[1].versions.map((v) => v.fileName), ['z', 'x']);
});

// ── wiring ──
test('batch 4: UI wiring and four-locale strings', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../src/components/AnimationExportModal.tsx'), /anim-export-sprite-options/);
  assert.match(read('../src/components/AnimationTimelineBar.tsx'), /anim-onion-keys-only/);
  assert.match(read('../src/components/AnimationTimelineBar.tsx'), /keyframe-fade-/);
  assert.match(read('../src/components/TimeLapseModal.tsx'), /timelapse-watermark/);
  assert.match(read('../src/components/SettingsModal.tsx'), /autosave-restore-open/);
  assert.match(read('../electron/main.ts'), /atelier:autosave-list/);
  assert.match(read('../electron/preload.ts'), /listVersions/);
  assert.match(read('../src/components/BrushEnginePanel.tsx'), /brush-velocity-section/);
  for (const lang of Object.keys(translations)) {
    const s = (translations as Record<string, { studioPlus: Record<string, string> }>)[lang].studioPlus;
    assert.ok(s.restoreTitle && s.onionKeysOnly && s.tlWatermark && s.fgBgJitter, lang);
  }
});
