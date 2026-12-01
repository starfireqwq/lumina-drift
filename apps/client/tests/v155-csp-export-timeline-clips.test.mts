import test from 'node:test';
import assert from 'node:assert/strict';
import {
  animationDisplay,
  celEntriesOf,
  celInsertAt,
  drawingStops,
  entryIndexAt,
  entryStart,
  planMergeTrackClips,
  planMoveTrackClip,
  planSplitTrackClip,
  trackClipsOf,
  trackLength,
  type CelEntry,
} from '../src/engine/AnimationEngine.ts';
import { encodeBmp24 } from '../src/engine/animationExport.ts';
import { crc32 } from '../src/engine/color/iccEmbed.ts';
import {
  computeExportDimensions,
  convertExportDimensionValue,
  embedDpiInBmp,
  embedDpiInJpeg,
  embedDpiInPng,
  readDpiFromBmp,
  readDpiFromJpeg,
  readDpiFromPng,
} from '../src/engine/imageExportMetadata.ts';
import { resolveInheritedCelColorMeta } from '../src/utils/layerColorDisplay.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

function makeMinimalPng(): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
    return out;
  };
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1);
  ihdrView.setUint32(4, 1);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = makeChunk('IEND', new Uint8Array(0));
  const merged = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    merged.set(part, off);
    off += part.length;
  }
  return merged;
}

test('Export dimension calculations: scale %, explicit dimensions (px/mm), and resolution resample', () => {
  const byScale = computeExportDimensions({
    sourceWidth: 1756,
    sourceHeight: 1240,
    sourceDpi: 300,
    mode: 'scale',
    scalePercent: 50,
    targetWidthValue: 1756,
    targetHeightValue: 1240,
    unit: 'px',
    targetDpi: 150,
  });
  assert.equal(byScale.width, 878);
  assert.equal(byScale.height, 620);
  assert.equal(byScale.dpi, 150);

  const byRes = computeExportDimensions({
    sourceWidth: 1200,
    sourceHeight: 900,
    sourceDpi: 300,
    mode: 'resolution',
    scalePercent: 100,
    targetWidthValue: 1200,
    targetHeightValue: 900,
    unit: 'px',
    targetDpi: 600,
  });
  assert.equal(byRes.width, 2400);
  assert.equal(byRes.height, 1800);
  assert.equal(byRes.dpi, 600);

  const byMm = computeExportDimensions({
    sourceWidth: 1200,
    sourceHeight: 900,
    sourceDpi: 300,
    mode: 'dimensions',
    scalePercent: 100,
    targetWidthValue: 25.4, // 1 inch
    targetHeightValue: 50.8, // 2 inches
    unit: 'mm',
    targetDpi: 300,
  });
  assert.equal(byMm.width, 300);
  assert.equal(byMm.height, 600);
  assert.equal(byMm.dpi, 300);

  const inToPx = convertExportDimensionValue(2, 'in', 'px', 300);
  assert.equal(inToPx, 600);
});

test('Export PPI/DPI metadata embedding round-trips for PNG, JPEG, and BMP', () => {
  const png = makeMinimalPng();
  assert.equal(readDpiFromPng(png), null);
  const png350 = embedDpiInPng(png, 350);
  assert.equal(readDpiFromPng(png350), 350);
  const png72 = embedDpiInPng(png350, 72);
  assert.equal(readDpiFromPng(png72), 72);

  // JPEG without existing JFIF APP0 -> inserted cleanly
  const bareJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
  assert.equal(readDpiFromJpeg(bareJpeg), null);
  const jpeg300 = embedDpiInJpeg(bareJpeg, 300);
  assert.equal(readDpiFromJpeg(jpeg300), 300);
  // Updating existing JFIF APP0 in place
  const jpeg600 = embedDpiInJpeg(jpeg300, 600);
  assert.equal(readDpiFromJpeg(jpeg600), 600);

  // BMP 24-bit header PPI round-trip
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const bmp = encodeBmp24(rgba, 2, 2);
  const bmp300 = embedDpiInBmp(bmp, 300);
  assert.equal(readDpiFromBmp(bmp300), 300);
});

test('Animation folder clip shifting: moves whole folder on timeline and hides frames inside leading gap', () => {
  const layers = [
    { id: 'folder', parentId: null, layerType: 'group', sortOrder: 10, isVisible: true, opacity: 1, name: 'Cut A', meta: { animation: { fps: 12 }, paletteColor: '#C084FC' } },
    { id: 'c1', parentId: 'folder', layerType: 'raster', sortOrder: 10, isVisible: true, opacity: 1, name: '1', meta: { cel: { hold: 3 } } },
    { id: 'c2', parentId: 'folder', layerType: 'raster', sortOrder: 20, isVisible: true, opacity: 1, name: '2', meta: { cel: { hold: 4 } } },
  ];
  const entries = celEntriesOf(layers, 'folder');
  assert.equal(trackClipsOf(entries).length, 1);
  assert.equal(trackLength(entries), 7);

  // Drag the whole animation folder right by +5 frames
  const moveRight = planMoveTrackClip(entries, 0, 5);
  assert.ok(moveRight);
  assert.equal(moveRight.clampedDelta, 5);
  assert.deepEqual(moveRight.updates, [{ entryId: 'c1', gapBefore: 5 }]);

  // Apply update and verify timing, display, and drawingStops
  layers[1].meta = { cel: { hold: 3, gapBefore: 5 } };
  const shifted = celEntriesOf(layers, 'folder');
  assert.equal(entryStart(shifted, 0), 5);
  assert.equal(entryStart(shifted, 1), 8);
  assert.equal(trackLength(shifted), 12);
  assert.equal(entryIndexAt(shifted, 0), -1);
  assert.equal(entryIndexAt(shifted, 4), -1);
  assert.equal(entryIndexAt(shifted, 5), 0);
  assert.equal(entryIndexAt(shifted, 8), 1);

  const atGap = animationDisplay(layers, { time: 2, activeFolderId: 'folder' });
  assert.equal(atGap.find((l) => l.id === 'c1')?.isVisible, false);
  assert.equal(atGap.find((l) => l.id === 'c2')?.isVisible, false);

  const atFirst = animationDisplay(layers, { time: 5, activeFolderId: 'folder' });
  assert.equal(atFirst.find((l) => l.id === 'c1')?.isVisible, true);
  assert.equal(atFirst.find((l) => l.id === 'c2')?.isVisible, false);

  const stops = drawingStops(shifted, 5);
  assert.deepEqual(stops.frames, [5, 8]);
  assert.equal(stops.origin, 0);

  // Dragging left beyond frame 0 clamps at -5 (gapBefore = 0)
  const moveLeft = planMoveTrackClip(shifted, 0, -20);
  assert.ok(moveLeft);
  assert.equal(moveLeft.clampedDelta, -5);
  assert.deepEqual(moveLeft.updates, [{ entryId: 'c1', gapBefore: 0 }]);
});

test('CSP Split Clip, independent clip dragging, and Merge Clips', () => {
  const entries: CelEntry[] = [
    { id: 'c1', label: '1', hold: 6, ownerId: 'u1', isGroup: false },
    { id: 'c2', label: '2', hold: 4, ownerId: 'u1', isGroup: false },
  ];

  // Splitting inside cel c1 at frame 2 produces a split_entry plan
  const splitMid = planSplitTrackClip(entries, 2);
  assert.deepEqual(splitMid, {
    kind: 'split_entry',
    entryId: 'c1',
    keepHold: 2,
    rightHold: 4,
    refTargetId: 'c1',
    refName: '↻ 1',
    blank: false,
    insertAfterId: 'c1',
  });

  // Splitting on boundary between c1 and c2 (frame 6) produces mark_break
  const splitBoundary = planSplitTrackClip(entries, 6);
  assert.deepEqual(splitBoundary, { kind: 'mark_break', entryId: 'c2' });

  // Splitting at frame 0 (already clip start) returns null
  assert.equal(planSplitTrackClip(entries, 0), null);

  // Simulate post-split entries (split inside c1 at frame 2)
  const splitEntries: CelEntry[] = [
    { id: 'c1', label: '1', hold: 2, ownerId: 'u1', isGroup: false },
    { id: 'c1_r', label: '↻ 1', hold: 4, ref: 'c1', clipBreak: true, ownerId: 'u1', isGroup: true },
    { id: 'c2', label: '2', hold: 4, ownerId: 'u1', isGroup: false },
  ];
  const clips = trackClipsOf(splitEntries);
  assert.equal(clips.length, 2);
  assert.deepEqual(
    clips.map((c) => [c.startFrame, c.endFrame]),
    [[0, 2], [2, 10]],
  );

  // Move right clip (+4 frames): left clip stays at [0, 2), right clip moves to [6, 14)
  const moveRightClip = planMoveTrackClip(splitEntries, 1, 4);
  assert.ok(moveRightClip);
  assert.deepEqual(moveRightClip.updates, [{ entryId: 'c1_r', gapBefore: 4 }]);

  // Move left clip right (+2 frames) when right clip has gapBefore = 4: consumes gap without moving right clip
  const withGap: CelEntry[] = [
    { id: 'c1', label: '1', hold: 2, ownerId: 'u1', isGroup: false },
    { id: 'c1_r', label: '↻ 1', hold: 4, ref: 'c1', gapBefore: 4, clipBreak: true, ownerId: 'u1', isGroup: true },
    { id: 'c2', label: '2', hold: 4, ownerId: 'u1', isGroup: false },
  ];
  assert.equal(celInsertAt(withGap, 3), null, 'celInsertAt returns null inside clip gap');
  const moveLeftIntoGap = planMoveTrackClip(withGap, 0, 2);
  assert.ok(moveLeftIntoGap);
  assert.deepEqual(moveLeftIntoGap.updates, [
    { entryId: 'c1', gapBefore: 2 },
    { entryId: 'c1_r', gapBefore: 2, ensureClipBreak: true },
  ]);

  // Merging adjacent split clips restores original single cel hold cleanly
  const mergeAdjacent = planMergeTrackClips(splitEntries, 1);
  assert.deepEqual(mergeAdjacent, {
    rightFirstEntryId: 'c1_r',
    absorbIntoPrevEntryId: 'c1',
    newPrevHold: 6,
    removeRightEntryId: 'c1_r',
  });

  // Merging across a gap absorbs gap into leftLast hold so right cels keep timing
  const mergeWithGap = planMergeTrackClips(withGap, 1);
  assert.deepEqual(mergeWithGap, {
    rightFirstEntryId: 'c1_r',
    absorbIntoPrevEntryId: 'c1',
    newPrevHold: 6,
  });
});

test('New animation cel inherits folder / source cel palette color tag and active layerColor', () => {
  const parentGroup = {
    id: 'parent',
    parentId: null,
    ownerId: 'u1',
    meta: { paletteColor: '#38BDF8' },
  };
  const animFolder = {
    id: 'anim',
    parentId: 'parent',
    ownerId: 'u1',
    meta: { paletteColor: '#C084FC', layerColor: { enabled: true, mainColor: '#4A8DFF', subColor: '#FFFFFF' } },
  };
  const animFolderInheriting = {
    id: 'anim2',
    parentId: 'parent',
    ownerId: 'u1',
    meta: {},
  };
  const customCel = {
    id: 'cel1',
    parentId: 'anim',
    ownerId: 'u1',
    meta: { paletteColor: '#F472B6' },
  };
  const byId = new Map([
    [parentGroup.id, parentGroup],
    [animFolder.id, animFolder],
    [animFolderInheriting.id, animFolderInheriting],
    [customCel.id, customCel],
  ]);

  // Inherits folder's purple paletteColor + active layerColor when source cel has no explicit override
  const fromFolder = resolveInheritedCelColorMeta(animFolder, null, byId);
  assert.equal(fromFolder.paletteColor, '#C084FC');
  assert.deepEqual(fromFolder.layerColor, { enabled: true, mainColor: '#4A8DFF', subColor: '#FFFFFF' });

  // Prefers explicit source cel paletteColor when present
  const fromCel = resolveInheritedCelColorMeta(animFolder, customCel, byId);
  assert.equal(fromCel.paletteColor, '#F472B6');

  // Walks up to ancestor folder's paletteColor if animation folder itself has none
  const fromAncestor = resolveInheritedCelColorMeta(animFolderInheriting, null, byId);
  assert.equal(fromAncestor.paletteColor, '#38BDF8');
});

test('All 4 locales include new CSP export and timeline clip keys', () => {
  const animKeys = ['splitClip', 'splitClipTooltip', 'mergeClips', 'mergeClipsTooltip', 'dragClipHint'] as const;
  const exportKeys = [
    'bmp', 'bmpDesc', 'tga', 'tgaDesc', 'imageSettingsTitle', 'saveLocation',
    'saveLocationPromptHint', 'chooseSaveLocation', 'savedToPath', 'outputSizeTitle',
    'resizeByScale', 'resizeByDimensions', 'resizeByResolution', 'sourceResolutionLabel',
    'outputWidth', 'outputHeight', 'lockAspectRatio', 'outputResolutionPpi',
    'resampleMethod', 'resampleSmooth', 'resamplePixelated', 'compressionQuality',
    'exportTransparency', 'previewRenderResult',
  ] as const;

  for (const [name, locale] of [['zh-TW', zhTW], ['zh-CN', zhCN], ['en-US', enUS], ['ja-JP', jaJP]] as const) {
    for (const k of animKeys) {
      assert.ok(typeof locale.animation[k] === 'string' && locale.animation[k].trim().length > 0, `${name}.animation.${k}`);
    }
    for (const k of exportKeys) {
      assert.ok(typeof locale.export[k] === 'string' && locale.export[k].trim().length > 0, `${name}.export.${k}`);
    }
  }
});
