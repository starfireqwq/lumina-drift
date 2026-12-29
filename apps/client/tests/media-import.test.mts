import assert from 'node:assert/strict';
import test from 'node:test';
import { MEDIA_IMPORT_ACCEPT, splitMediaFiles } from '../src/utils/imageImport.ts';
import { pickable } from '../src/utils/webApp.ts';
import { normalizeWorkspaceModeState, QUICK_CAPSULE_ACTION_IDS } from '../src/components/workspace/workspaceModeStore.ts';
import { barItems, defaultTouchFloatingBars } from '../src/components/workspace/touchFloatingBars.ts';

test('mixed media keeps selection order in each group, including files without MIME types', () => {
  const files = [
    new File([], 'photo.PNG'),
    new File([], 'movie.mp4', { type: 'video/mp4' }),
    new File([], 'notes.txt', { type: 'text/plain' }),
    new File([], 'photo.jpg', { type: 'image/jpeg' }),
    new File([], 'clip.MOV'),
    new File([], 'photo.webp'),
    new File([], 'archive.zip'),
    new File([], 'art.svg'),
    new File([], 'clip.webm'),
    new File([], 'misnamed.jpg', { type: 'video/mp4' }),
  ];
  const { images, videos, unsupported } = splitMediaFiles(Object.freeze(files));
  assert.deepEqual(images.map(f => f.name), ['photo.PNG', 'photo.jpg', 'photo.webp', 'art.svg']);
  assert.deepEqual(videos.map(f => f.name), ['movie.mp4', 'clip.MOV', 'clip.webm', 'misnamed.jpg']);
  assert.deepEqual(unsupported.map(f => f.name), ['notes.txt', 'archive.zip']);
});

test('media picker accepts images and videos and leaves Apple touch devices unrestricted', () => {
  const accept = pickable(MEDIA_IMPORT_ACCEPT, false)?.split(',');
  assert.ok(accept?.includes('image/*'));
  assert.ok(accept?.includes('video/*'));
  assert.equal(pickable(MEDIA_IMPORT_ACCEPT, true), undefined);
});

test('media import is customizable without changing capsule or floating bar defaults', () => {
  assert.ok(QUICK_CAPSULE_ACTION_IDS.includes('importMedia'));
  assert.ok(barItems.includes('importMedia'));
  const state = normalizeWorkspaceModeState({});
  assert.deepEqual(state.desktopMinimal.capsule.items, ['brush', 'eraser', 'undo', 'redo', 'color', 'layers', 'brushes', 'fitView']);
  assert.deepEqual(state.tabletCapsuleItems, ['brush', 'eraser', 'liquify', 'undo', 'redo', 'color', 'layers', 'brushes']);
  assert.deepEqual(defaultTouchFloatingBars().map(bar => bar.items), [
    ['brush', 'smudge', 'eraser', 'color', 'brushes', 'toolPicker'],
    ['color', 'brush', 'smudge', 'eraser', 'undo', 'redo', 'simpleMode'],
  ]);
});
