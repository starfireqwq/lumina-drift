import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CHAT_ATTACHMENT_MAX_SIDE,
  LASER_FADE_MS,
  dataUrlByteLength,
  laserTrailAlpha,
  mergeLaserPacket,
  normalizeChatAttachment,
  normalizeLaserPointerPacket,
  pruneLaserTrails,
  type LaserTrail,
  type LayerModel,
} from '@atelier/shared';
import { canP2PDeleteLayer, canP2PPaintLayer, canP2PUpdateLayer, resolveP2PLayerAcl } from '../src/engine/p2p/p2pLayerAcl.ts';
import { alphaBounds, chatCaptureItems, fitWithin, subtreeIds } from '../src/utils/layerChatCapture.ts';
import { endedP2PCanvas, isAutoSavedCanvas } from '../src/utils/p2pAutoSave.ts';
import { keepsakeDate, keepsakeLayout, keepsakePainterLine } from '../src/utils/roundKeepsake.ts';
import { translations } from '../src/locales/all.ts';

const layer = (id: string, extra: Partial<LayerModel> = {}): LayerModel => ({
  id, canvasId: 'c1', name: id, layerType: 'raster', sortOrder: 0, isVisible: true, isLocked: false, isPublic: true,
  ownerId: null, parentId: null, opacity: 1, blendMode: 'normal', ...extra,
} as unknown as LayerModel);
const PNG = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(64, 'A')}=`;

test('chat attachment: valid pictures pass, names trimmed, anything else rejected', () => {
  const ok = normalizeChatAttachment({ kind: 'layer_image', layerName: `  線稿\u0007${'長'.repeat(80)}`, layerId: 'L1', layerType: 'raster', width: 640, height: 480, imageDataUrl: PNG });
  assert.ok(ok);
  assert.equal(Array.from(ok.layerName).length, 60);
  assert.ok(!ok.layerName.includes('\u0007'));
  assert.equal(ok.layerType, 'raster');
  const bad = [
    { kind: 'layer_image', layerName: 'a', width: 10, height: 10, imageDataUrl: 'data:image/gif;base64,R0lGOD' },
    { kind: 'layer_image', layerName: 'a', width: 10, height: 10, imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { kind: 'layer_image', layerName: 'a', width: CHAT_ATTACHMENT_MAX_SIDE + 1, height: 10, imageDataUrl: PNG },
    { kind: 'layer_image', layerName: 'a', width: 10.5, height: 10, imageDataUrl: PNG },
    { kind: 'file', layerName: 'a', width: 10, height: 10, imageDataUrl: PNG },
    null, 'x', [],
  ];
  for (const raw of bad) assert.equal(normalizeChatAttachment(raw), null);
  assert.equal(normalizeChatAttachment({ kind: 'layer_image', layerName: 'a', width: 10, height: 10, imageDataUrl: PNG }, 20), null, 'over the byte budget');
  assert.equal(dataUrlByteLength('data:image/png;base64,AAAA'), 3);
  assert.equal(dataUrlByteLength('data:image/png;base64,AAA='), 2);
});

test('laser packets: normalized, capped, and trails fade out within 2.5 s', () => {
  assert.equal(normalizeLaserPointerPacket({ canvasId: 'c', strokeId: 's', points: [], color: '#fff' }), null, 'no points and not done');
  assert.equal(normalizeLaserPointerPacket({ canvasId: 'c', strokeId: 's', points: Array.from({ length: 49 }, () => ({ x: 1, y: 1 })), color: '#ff0000' }), null);
  assert.equal(normalizeLaserPointerPacket({ canvasId: 'c', strokeId: 's', points: [{ x: Number.NaN, y: 1 }] }), null);
  const p = normalizeLaserPointerPacket({ canvasId: 'c', strokeId: 's', points: [{ x: 1.234, y: 5.678 }], color: 'red', done: true })!;
  assert.deepEqual(p.points, [{ x: 1.2, y: 5.7 }]);
  assert.equal(p.color, '#ff2d55');
  assert.equal(p.done, true);
  assert.equal(laserTrailAlpha(0), 1);
  assert.equal(laserTrailAlpha(LASER_FADE_MS * 0.1), 1);
  assert.ok(laserTrailAlpha(LASER_FADE_MS * 0.6) < 1 && laserTrailAlpha(LASER_FADE_MS * 0.6) > 0);
  assert.equal(laserTrailAlpha(LASER_FADE_MS), 0);
  const trails = new Map<string, LaserTrail>();
  mergeLaserPacket(trails, { canvasId: 'c', strokeId: 's1', points: [{ x: 0, y: 0 }], color: '#00ff00', userId: 'u1' }, 0);
  mergeLaserPacket(trails, { canvasId: 'c', strokeId: 's1', points: [{ x: 5, y: 5 }], color: '#00ff00', userId: 'u1', done: true }, 1000);
  mergeLaserPacket(trails, { canvasId: 'c', strokeId: 's1', points: [{ x: 9, y: 9 }], color: '#0000ff', userId: 'u2' }, 1000);
  assert.equal(trails.size, 2, 'trails are keyed by user and stroke');
  assert.equal(trails.get('u1:s1')!.points.length, 2);
  assert.equal(trails.get('u1:s1')!.done, true);
  pruneLaserTrails(trails, 2600);
  assert.equal(trails.get('u1:s1')!.points.length, 1, 'the first point faded');
  pruneLaserTrails(trails, 3600);
  assert.equal(trails.size, 0, 'everything is gone after the fade');
});

test('P2P layer ACL: locks, claims and masks follow the server-room rules', () => {
  const layers = [
    layer('pub'),
    layer('mine', { isPublic: false, ownerId: 'me' }),
    layer('theirs', { isPublic: false, ownerId: 'other' }),
    layer('locked', { isLocked: true }),
    layer('theirMask', { layerType: 'mask', parentId: 'theirs' } as Partial<LayerModel>),
    layer('folder', { layerType: 'group' }),
    layer('inFolder', { parentId: 'folder', isPublic: false, ownerId: 'other' }),
  ];
  assert.deepEqual(canP2PPaintLayer(layers, 'pub', 'me'), { ok: true });
  assert.deepEqual(canP2PPaintLayer(layers, 'mine', 'me'), { ok: true });
  assert.deepEqual(canP2PPaintLayer(layers, 'theirs', 'me'), { ok: false, reason: 'owned' });
  assert.deepEqual(canP2PPaintLayer(layers, 'theirMask', 'me'), { ok: false, reason: 'owned' }, 'a mask uses its layer\'s owner');
  assert.deepEqual(canP2PPaintLayer(layers, 'locked', 'me'), { ok: false, reason: 'locked' });
  assert.deepEqual(canP2PPaintLayer(layers, 'gone', 'me'), { ok: false, reason: 'missing' });

  assert.equal(canP2PUpdateLayer(layers, { layerId: 'locked', patch: { isVisible: false } } as never, 'me', false).ok, true, 'visibility still toggles on a locked layer');
  assert.deepEqual(canP2PUpdateLayer(layers, { layerId: 'locked', patch: { opacity: 0.5 } } as never, 'me', false), { ok: false, reason: 'locked' });
  assert.deepEqual(canP2PUpdateLayer(layers, { layerId: 'theirs', patch: { name: 'x' } } as never, 'me', false), { ok: false, reason: 'owned' });
  assert.equal(canP2PUpdateLayer(layers, { layerId: 'theirs', patch: { name: 'x' } } as never, 'host', true).ok, true);

  assert.deepEqual(canP2PDeleteLayer(layers, 'folder', 'me', false), { ok: false, reason: 'owned' }, 'a folder holding someone else\'s layer');
  assert.equal(canP2PDeleteLayer(layers, 'folder', 'host', true).ok, true);

  const theirs = layers[2];
  assert.deepEqual(resolveP2PLayerAcl(theirs, 'claim', { userId: 'me', isHost: false }), { ok: false, reason: 'owned' });
  assert.deepEqual(resolveP2PLayerAcl(theirs, 'claim', { userId: 'host', isHost: true }), { ok: true, patch: { ownerId: 'host', isPublic: false } }, 'the host may force a takeover');
  assert.deepEqual(resolveP2PLayerAcl(layers[0], 'claim', { userId: 'me', isHost: false }), { ok: true, patch: { ownerId: 'me', isPublic: false } });
  assert.deepEqual(resolveP2PLayerAcl(layers[1], 'release', { userId: 'me', isHost: false }), { ok: true, patch: { ownerId: null, isPublic: true } });
  assert.deepEqual(resolveP2PLayerAcl(theirs, 'release', { userId: 'me', isHost: false }), { ok: false, reason: 'not_allowed' });
  assert.deepEqual(resolveP2PLayerAcl(layers[1], 'transfer', { userId: 'me', isHost: false }, { targetUserId: 'other', memberUserIds: ['me', 'other'] }), { ok: true, patch: { ownerId: 'other', isPublic: false } });
  assert.deepEqual(resolveP2PLayerAcl(layers[1], 'transfer', { userId: 'me', isHost: false }, { targetUserId: 'stranger', memberUserIds: ['me', 'other'] }), { ok: false, reason: 'bad_target' });
  assert.deepEqual(resolveP2PLayerAcl(theirs, 'lock', { userId: 'host', isHost: true }), { ok: true, patch: { isLocked: true } });
  assert.deepEqual(resolveP2PLayerAcl(undefined, 'lock', { userId: 'host', isHost: true }), { ok: false, reason: 'missing' });
});

test('layer capture helpers: subtree, painted bounds, fit and forced visibility', () => {
  const layers = [layer('g', { layerType: 'group', isVisible: false }), layer('a', { parentId: 'g' }), layer('b', { parentId: 'g', isVisible: false }), layer('adj', { layerType: 'adjustment', parentId: 'g' }), layer('other')];
  assert.deepEqual([...subtreeIds(layers, ['g'])].sort(), ['a', 'adj', 'b', 'g']);
  const items = layers.map((l) => ({ layer: l, canvas: null as never }));
  const picked = chatCaptureItems(items, layers, ['a']);
  assert.deepEqual(picked.map((i) => i.layer.id).sort(), ['a', 'g'], 'the chosen layer plus its folder, never others or adjustments');
  assert.equal(picked.find((i) => i.layer.id === 'g')!.layer.isVisible, true, 'a hidden folder is shown for the capture');
  assert.equal(layers[0].isVisible, false, 'without touching the real layer');
  const folder = chatCaptureItems(items, layers, ['g']);
  assert.deepEqual(folder.map((i) => i.layer.id).sort(), ['a', 'b', 'g']);
  assert.equal(folder.find((i) => i.layer.id === 'b')!.layer.isVisible, false, 'hidden layers inside a folder stay hidden');

  const px = new Uint8ClampedArray(10 * 8 * 4);
  assert.equal(alphaBounds(px, 10, 8), null, 'an empty layer has nothing to send');
  px[(3 * 10 + 2) * 4 + 3] = 255;
  px[(6 * 10 + 7) * 4 + 3] = 1;
  assert.deepEqual(alphaBounds(px, 10, 8), { x: 2, y: 3, w: 6, h: 4 });
  assert.deepEqual(fitWithin(4000, 3000), { width: 1280, height: 960 });
  assert.deepEqual(fitWithin(300, 200), { width: 300, height: 200 }, 'never upscaled');
  assert.deepEqual(fitWithin(5000, 2), { width: 1280, height: 1 });
});

test('P2P rooms save on their own; server rooms too; solo offline canvases do not', () => {
  const offline = new Set(['solo', 'p2p']);
  const env = (p2pCanvasId: string | null, offlineMode = false) => ({ offlineMode, isOfflineCanvas: (id: string) => offline.has(id), p2pCanvasId });
  assert.equal(isAutoSavedCanvas('server', env(null)), true);
  assert.equal(isAutoSavedCanvas('solo', env(null)), false, 'solo offline still asks to save');
  assert.equal(isAutoSavedCanvas('p2p', env(null)), false, 'after the room ends it is a solo canvas again');
  assert.equal(isAutoSavedCanvas('p2p', env('p2p')), true, 'the live room canvas auto-saves like multiplayer');
  assert.equal(isAutoSavedCanvas('solo', env('p2p')), false);
  assert.equal(isAutoSavedCanvas('server', env(null, true)), false, 'whole-app offline mode');
  assert.equal(isAutoSavedCanvas(null, env('p2p')), false);
  assert.equal(endedP2PCanvas('p2p', null), 'p2p');
  assert.equal(endedP2PCanvas('p2p', 'p2p'), null);
  assert.equal(endedP2PCanvas(null, 'p2p'), null);
});

test('keepsake: painter line, date and band layout', () => {
  assert.equal(keepsakePainterLine([' 小明 ', '小華', '小明', '', 'A', 'B'], 3), '小明、小華、A +1');
  assert.equal(keepsakeDate(new Date(2026, 0, 5, 9, 7)), '2026-01-05 09:07');
  const big = keepsakeLayout(4000, 3000);
  assert.equal(big.artW, 2048);
  assert.equal(big.artH, 1536);
  assert.ok(big.band >= 96);
  assert.deepEqual(keepsakeLayout(200, 100), { artW: 200, artH: 100, band: 96 });
});

test('the send-to-chat item only renders in multiplayer or a live P2P room', () => {
  const src = readFileSync(new URL('../src/components/LayerPanel.tsx', import.meta.url), 'utf8');
  assert.match(src, /const isMultiplayerOrP2P = !isOfflineCanvas \|\| isP2PRoomActive;/);
  assert.match(src, /\{isMultiplayerOrP2P && onSendLayersToChat && [^\n]*\n[^\n]*testId="layer-menu-send-to-chat"/);
  const ws = readFileSync(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(ws, /isP2PRoomActive=\{isP2PRoomActive\}/);
  assert.match(ws, /p2pStarSession\.canPaintLayer\(raw\.id\)\.ok/, 'strokes are prechecked against the P2P host rules');
});

test('roomPlus strings exist in all four languages', () => {
  const keys = Object.keys(translations['zh-TW'].roomPlus);
  assert.ok(keys.length >= 30);
  for (const lang of ['zh-CN', 'en-US', 'ja-JP'] as const) {
    assert.deepEqual(Object.keys(translations[lang].roomPlus).sort(), [...keys].sort(), lang);
    for (const key of keys) assert.ok((translations[lang].roomPlus as Record<string, string>)[key].trim(), `${lang}.${key}`);
  }
});

test('offline painters get distinct room ids, signed-in ids are kept', async () => {
  const { p2pRoomUserId } = await import('../src/engine/p2p/P2PStarSession.ts');
  assert.equal(p2pRoomUserId('user-42', 'peer_abc_123'), 'user-42');
  assert.equal(p2pRoomUserId('local-artist', 'peer_abc_123'), 'local-artist:abc_123');
  assert.notEqual(p2pRoomUserId('local-artist', 'peer_a_1'), p2pRoomUserId('local-artist', 'peer_b_2'));
  assert.equal(p2pRoomUserId('', 'peer_x'), 'local-artist:x');
});
