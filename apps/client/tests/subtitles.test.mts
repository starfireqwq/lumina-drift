import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SUBTITLE_STYLE,
  applySubtitlesToStoryboard,
  buildSubtitlesFromStoryboard,
  createEmptyStoryboard,
  formatSrt,
  formatVtt,
  parseSubtitleContent,
  shiftSubtitleCues,
} from '@atelier/shared';
import { getSubtitleSafeBox, layoutSubtitleBlock } from '../src/engine/subtitleRenderer';

test('SRT and VTT round-trip within <= 1 frame at 24 fps', () => {
  const fps = 24;
  const orig = [
    { id: 'c1', startFrame: 0, endFrame: 35, text: '你好世界！\n第二行對白', speaker: '小光' },
    { id: 'c2', startFrame: 48, endFrame: 95, text: 'Hello everyone, welcome to Lumina!' },
  ];

  const srt = formatSrt(orig, fps);
  const parsedSrt = parseSubtitleContent('\uFEFF' + srt, fps, 'test.srt');
  assert.equal(parsedSrt.length, 2);
  for (let i = 0; i < orig.length; i++) {
    assert.ok(Math.abs(parsedSrt[i].startFrame - orig[i].startFrame) <= 1);
    assert.ok(Math.abs(parsedSrt[i].endFrame - orig[i].endFrame) <= 1);
    assert.equal(parsedSrt[i].text, orig[i].text);
  }
  assert.equal(parsedSrt[0].speaker, '小光');

  const vtt = formatVtt(orig, fps);
  assert.ok(vtt.startsWith('WEBVTT'));
  const parsedVtt = parseSubtitleContent(vtt, fps, 'test.vtt');
  assert.equal(parsedVtt.length, 2);
  for (let i = 0; i < orig.length; i++) {
    assert.ok(Math.abs(parsedVtt[i].startFrame - orig[i].startFrame) <= 1);
    assert.ok(Math.abs(parsedVtt[i].endFrame - orig[i].endFrame) <= 1);
    assert.equal(parsedVtt[i].text, orig[i].text);
  }
});

test('storyboard bidirectional dialogue sync maps timings accurately', () => {
  const base = createEmptyStoryboard(24);
  base.cuts = [
    {
      id: 'cut_a',
      cutNumber: 'C001',
      sceneNumber: 'S01',
      title: 'Intro',
      durationFrames: 24,
      actionNotes: '',
      dialogue: '主角: 出發吧！',
      sfxNotes: '',
      cameraHint: 'FIX',
      updatedAt: 0,
    },
    {
      id: 'cut_b',
      cutNumber: 'C002',
      sceneNumber: 'S01',
      title: 'Second',
      durationFrames: 48,
      actionNotes: '',
      dialogue: '',
      sfxNotes: '',
      cameraHint: 'PAN',
      updatedAt: 0,
    },
  ];

  const cues = buildSubtitlesFromStoryboard(base);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startFrame, 0);
  assert.equal(cues[0].endFrame, 23);
  assert.equal(cues[0].speaker, '主角');
  assert.equal(cues[0].text, '出發吧！');

  const shifted = shiftSubtitleCues(cues, 30);
  assert.equal(shifted[0].startFrame, 30);
  assert.equal(shifted[0].endFrame, 53);

  const synced = applySubtitlesToStoryboard(base, [
    ...cues,
    { id: 'c_new', startFrame: 30, endFrame: 60, text: '我們到了。' },
  ]);
  assert.equal(synced.cuts[1].dialogue, '我們到了。');
});

test('layoutSubtitleBlock stays strictly inside safe box for all four languages and huge fonts', () => {
  const samples = [
    '這是一段非常非常長的繁體中文對白測試，確認換行與自動縮字永遠不會超出安全框邊界！',
    '这是一段非常非常长的简体中文对白测试，确认换行与自动缩字永远不会超出安全框边界！',
    'This is an extraordinarily long English subtitle line designed to verify wrapping and automatic downscaling inside the safe box!',
    'これは非常に長い日本語のセリフテストです。自動改行とフォントサイズ縮小によりセーフエリアからはみ出さないことを確認します！',
  ];

  for (const [w, h] of [[1280, 720], [390, 844], [1920, 1080]]) {
    const safeBox = getSubtitleSafeBox(w, h, 0.1);
    for (const text of samples) {
      const layout = layoutSubtitleBlock({
        text,
        style: { ...DEFAULT_SUBTITLE_STYLE, fontSize: 120, outlineWidth: 8 },
        width: w,
        height: h,
        measureWidth: (s, sz) => s.length * sz * 0.9,
      });
      assert.ok(layout.x >= safeBox.x - 0.01, `x overflow: ${layout.x} < ${safeBox.x}`);
      assert.ok(layout.y >= safeBox.y - 0.01, `y overflow: ${layout.y} < ${safeBox.y}`);
      assert.ok(layout.x + layout.width <= safeBox.x + safeBox.width + 0.01, `right overflow on ${w}x${h}`);
      assert.ok(layout.y + layout.height <= safeBox.y + safeBox.height + 0.01, `bottom overflow on ${w}x${h}`);
    }
  }
});
