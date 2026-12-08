import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCameraMotionPresetKeyframes,
  computeRecommendedWaveformBuckets,
  flipCubicBezier,
  formatAudioCueBadge,
  normalizeAudioCueMarkers,
  normalizeAudioTrackMeta,
  removeAudioCueMarker,
  sampleEasingCurveAndSpeed,
  upsertAudioCueMarker,
} from '@atelier/shared';
import {
  inferImageMimeType,
  isLikelyImageFile,
} from '../src/utils/collabLocalStore.ts';
import { MipmapView } from '../src/engine/MipmapView.ts';
import { ATLAS_MIP_LEVELS, PITCH } from '../src/engine/TileAtlas.ts';

test('Phase 2.1: flipCubicBezier and sampleEasingCurveAndSpeed produce valid symmetric curves and derivatives', () => {
  const flipped = flipCubicBezier([0.2, 0.0, 0.8, 1.0]);
  assert.deepEqual(flipped, [0.2, 0.0, 0.8, 1.0]);

  const asym = flipCubicBezier([0.42, 0.0, 1.0, 1.0]);
  assert.equal(asym[0], 0);
  assert.equal(asym[1], 0);
  assert.ok(Math.abs(asym[2] - 0.58) < 1e-6);
  assert.equal(asym[3], 1);

  const sampled = sampleEasingCurveAndSpeed('bezier', [0.25, 0.1, 0.25, 1.0], 24);
  assert.equal(sampled.points.length, 25);
  assert.equal(sampled.points[0].t, 0);
  assert.equal(sampled.points[sampled.points.length - 1].t, 1);
  assert.ok(sampled.maxSpeed > 0);
  assert.ok(sampled.points.every((pt) => Number.isFinite(pt.value) && Number.isFinite(pt.speed)));
});

test('Phase 2.1: buildCameraMotionPresetKeyframes generates zoomIn, zoomOut, pan, and shake presets', () => {
  const baseOpts = {
    meta: { width: 1280, height: 720, showSafeArea: true },
    existingKeyframes: [],
    canvasWidth: 1920,
    canvasHeight: 1080,
  };
  const zoomIn = buildCameraMotionPresetKeyframes({ ...baseOpts, preset: 'zoomIn', startFrame: 10, durationFrames: 12 });
  assert.equal(zoomIn.length, 2);
  assert.equal(zoomIn[0].frame, 10);
  assert.equal(zoomIn[1].frame, 22);
  assert.ok((zoomIn[1].scaleX ?? 1) < (zoomIn[0].scaleX ?? 1) || (zoomIn[1].scaleX ?? 1) > (zoomIn[0].scaleX ?? 1));

  const zoomOut = buildCameraMotionPresetKeyframes({ ...baseOpts, preset: 'zoomOut', startFrame: 5, durationFrames: 10 });
  assert.equal(zoomOut.length, 2);
  assert.notEqual(zoomOut[1].scaleX, zoomOut[0].scaleX);
  assert.notEqual(Math.sign((zoomIn[1].scaleX ?? 1) - (zoomIn[0].scaleX ?? 1)), Math.sign((zoomOut[1].scaleX ?? 1) - (zoomOut[0].scaleX ?? 1)));

  const pan = buildCameraMotionPresetKeyframes({ ...baseOpts, preset: 'pan', startFrame: 0, durationFrames: 16 });
  assert.equal(pan.length, 2);
  assert.notEqual(pan[0].x, pan[1].x);

  const shake = buildCameraMotionPresetKeyframes({ ...baseOpts, preset: 'shake', startFrame: 4, durationFrames: 8, shakeAmplitude: 24 });
  assert.ok(shake.length >= 4);
  assert.equal(shake[0].frame, 4);
  assert.equal(shake[shake.length - 1].x, shake[0].x);
  assert.equal(shake[shake.length - 1].y, shake[0].y);
});

test('Phase 2.2: audio cue markers normalize, upsert, remove, format, and dynamic waveform buckets scale up to 4096', () => {
  assert.equal(computeRecommendedWaveformBuckets(1), 160);
  assert.equal(computeRecommendedWaveformBuckets(10), 500);
  assert.equal(computeRecommendedWaveformBuckets(200), 4096);

  const normalized = normalizeAudioCueMarkers([
    { id: 'c2', frame: 24, label: '  World  ', mouthShape: 'O' },
    { id: 'c1', frame: 6, label: '', mouthShape: 'A' },
    { id: 'bad', frame: -5, label: '', mouthShape: 'invalid' as any },
    { id: 'c3', frame: 12, label: 'Mmm', mouthShape: 'closed' },
  ]);
  assert.equal(normalized.length, 3);
  assert.deepEqual(normalized.map((m) => m.frame), [6, 12, 24]);
  assert.equal(formatAudioCueBadge(normalized[0]), '[A]');
  assert.equal(formatAudioCueBadge(normalized[1]), '[閉] Mmm');
  assert.equal(formatAudioCueBadge(normalized[2]), '[O] World');

  const upserted = upsertAudioCueMarker(normalized, { frame: 6, label: 'Ah!', mouthShape: 'A' });
  assert.equal(upserted.length, 3);
  assert.equal(upserted[0].label, 'Ah!');

  const added = upsertAudioCueMarker(upserted, { frame: 30, label: 'End', mouthShape: 'note' });
  assert.equal(added.length, 4);
  assert.equal(formatAudioCueBadge(added[3]), 'End');

  const removed = removeAudioCueMarker(added, added[0].id);
  assert.equal(removed.length, 3);

  const meta = normalizeAudioTrackMeta({
    localAssetId: 'aud_1',
    fileName: 'voice.wav',
    durationSec: 12.5,
    startFrame: 0,
    volume: 0.85,
    muted: false,
    cueMarkers: added,
  });
  assert.equal(meta.cueMarkers?.length, 4);
});

test('Mobile reference import: accepts Android WebView empty/octet-stream image files and infers MIME', () => {
  assert.equal(isLikelyImageFile({ type: 'image/png', name: 'ref.png' }), true);
  assert.equal(isLikelyImageFile({ type: '', name: 'IMG_20261202.jpg' }), true);
  assert.equal(isLikelyImageFile({ type: 'application/octet-stream', name: 'content_1234' }), true);
  assert.equal(isLikelyImageFile({ type: '', name: '1000048291' }), true);
  assert.equal(isLikelyImageFile({ type: 'application/pdf', name: 'doc.pdf' }), false);

  assert.equal(inferImageMimeType({ type: '', name: 'photo.JPG' }), 'image/jpeg');
  assert.equal(inferImageMimeType({ type: '', name: 'ref.webp' }), 'image/webp');
  assert.equal(inferImageMimeType({ type: 'application/octet-stream', name: '12345' }), 'image/png');
});

test('Tile flash hotfix: MipmapView unbinds active FBO before gl.generateMipmap and falls back cleanly on GL error', () => {
  const activeFbo = { id: 'atlas_page_fbo' };
  let currentFbo: unknown = activeFbo;
  let fboDuringGenMip: unknown = 'UNSET';
  let resetCalls = 0;
  let forceGenMipError = false;
  const maxLevels = new Map<string, number>();

  const mockGl = {
    NO_ERROR: 0,
    INVALID_OPERATION: 0x0502,
    TEXTURE_2D: 0x0de1,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE0: 0x84c0,
    TEXTURE_BASE_LEVEL: 0x813c,
    TEXTURE_MAX_LEVEL: 0x813d,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    FRAMEBUFFER_BINDING: 0x8ca6,
    READ_FRAMEBUFFER_BINDING: 0x8caa,
    _lastError: 0,
    getError() {
      const e = this._lastError;
      this._lastError = 0;
      return e;
    },
    isContextLost: () => false,
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: (_t: number, pname: number, param: number) => {
      if (pname === 0x813d) maxLevels.set('page0', param);
    },
    getParameter: (pname: number) => {
      if (pname === 0x8ca6 || pname === 0x8caa) return currentFbo;
      return null;
    },
    bindFramebuffer: (_target: number, fbo: unknown) => {
      currentFbo = fbo;
    },
    generateMipmap: () => {
      fboDuringGenMip = currentFbo;
      if (forceGenMipError) mockGl._lastError = mockGl.INVALID_OPERATION;
    },
  };

  const renderer = {
    gl: mockGl,
    context: { webGLVersion: 2 },
    renderTarget: { bind: () => {} },
    render: () => {},
    resetState: () => { resetCalls++; },
    texture: {
      bindSource: () => {},
      getGlSource: () => ({
        target: mockGl.TEXTURE_2D,
        internalFormat: mockGl.RGBA8,
        format: mockGl.RGBA,
        type: mockGl.UNSIGNED_BYTE,
        texture: { id: 'tex0' },
      }),
    },
  };

  const mips = new MipmapView(renderer as any);
  const src = {
    destroyed: false,
    pixelWidth: PITCH * 4,
    pixelHeight: PITCH * 4,
    mipLevelCount: 1,
    style: { update: () => {} },
    once: () => {},
    off: () => {},
  };

  // Fast-mode ensure during drawing must unbind active atlas FBO before generateMipmap and restore it after.
  mips.ensure(src as any, ATLAS_MIP_LEVELS, PITCH, true, Infinity);
  assert.equal(fboDuringGenMip, null);
  assert.equal(currentFbo, activeFbo);
  assert.equal(resetCalls, 1);
  assert.equal(maxLevels.get('page0'), ATLAS_MIP_LEVELS - 1);
  assert.equal(mips.hasReadyMips(src as any, PITCH), true);

  // If a buggy driver returns a GL error on generateMipmap, clamp to level 0 instead of sampling blank mips.
  // The check runs on the first build per texture format of a context, so use a fresh view (new context lifetime).
  const freshMips = new MipmapView(renderer as any);
  forceGenMipError = true;
  freshMips.ensure(src as any, ATLAS_MIP_LEVELS, PITCH, true, Infinity);
  assert.equal(maxLevels.get('page0'), 0);
  assert.equal(freshMips.hasReadyMips(src as any, PITCH), false);
});
