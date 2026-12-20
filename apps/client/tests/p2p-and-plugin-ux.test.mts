import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasModel, LayerModel } from '@atelier/shared';
import {
  DEFAULT_PUBLIC_STUN_URLS,
  OFFICIAL_SIGNALING_URL,
  getEffectiveSignalingUrl,
  hasBuiltInSignalingUrl,
} from '../src/engine/p2p/p2pSettings';
import { P2PStarSession } from '../src/engine/p2p/P2PStarSession';
import { getPluginLabels } from '../src/plugins/pluginLabels';
import type { Language } from '../src/locales';

function makeCanvas(id: string, title: string): CanvasModel {
  return {
    id,
    title,
    width: 1024,
    height: 1024,
    ownerId: 'local-artist',
    backgroundColor: '#ffffff',
    latestSeq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeLayer(id: string, canvasId: string, name: string): LayerModel {
  return {
    id,
    canvasId,
    name,
    orderIndex: 0,
    opacity: 1,
    visible: true,
    isLocked: false,
    blendMode: 'normal',
    layerType: 'raster',
    ownerId: 'local-artist',
    isPublic: true,
    aclMode: 'shared_all',
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('P2P built-in signaling & host canvas binding', () => {
  it('falls back to OFFICIAL_SIGNALING_URL when custom signaling URL is blank', () => {
    assert.equal(hasBuiltInSignalingUrl(), true);
    assert.equal(getEffectiveSignalingUrl(''), OFFICIAL_SIGNALING_URL);
    assert.equal(getEffectiveSignalingUrl('   '), OFFICIAL_SIGNALING_URL);
    assert.equal(
      getEffectiveSignalingUrl('https://custom.example.workers.dev'),
      'https://custom.example.workers.dev'
    );
  });

  it('prioritizes globally and mainland-reachable STUN before Google STUN', () => {
    assert.ok(DEFAULT_PUBLIC_STUN_URLS.length <= 5);
    assert.equal(DEFAULT_PUBLIC_STUN_URLS[0], 'stun:stun.cloudflare.com:3478');
  });

  it('binds createHostRoom to initialCanvas/initialLayers even if bridge still points at an older canvas', async () => {
    const oldCanvas = makeCanvas('local_old', 'Old');
    const oldLayer = makeLayer('layer_old', 'local_old', 'Old Layer');
    const newCanvas = makeCanvas('local_new', 'New P2P');
    const newLayer = makeLayer('layer_new', 'local_new', 'New Layer');

    const session = new P2PStarSession();
    session.registerBridge({
      getCurrentCanvas: () => oldCanvas,
      getCurrentLayers: () => [oldLayer],
      exportLayerTiles: async () => [],
      prepareGuestCanvas: async () => 'unused',
      applyRemoteLayersSync: () => {},
      applyRemoteTilePatch: () => {},
      applyInitialSyncTiles: () => {},
      flushLocalBackup: async () => {},
    });

    await session.createHostRoom({
      userId: 'host-user',
      displayName: 'Host',
      mode: 'offline',
      initialCanvas: newCanvas,
      initialLayers: [newLayer],
    });

    const snap = session.getSnapshot();
    assert.equal(snap.active, true);
    assert.equal(snap.role, 'host');
    assert.equal(snap.canvasId, 'local_new');
    assert.equal(session.canPaintLayer('layer_new').ok, true);
    assert.equal(session.canPaintLayer('layer_old').ok, false);

    await session.leaveRoom({ notifyPeers: false, preserveBanner: false });
  });
});

describe('PluginManager localized invalid-file hints', () => {
  const languages: Language[] = ['en-US', 'zh-TW', 'zh-CN', 'ja-JP'];
  const forbiddenNames = /\b(csp|clip studio|krita|procreate|photoshop|tvpaint|after effects)\b/i;

  it('provides non-empty ZIP and JSON hints in all 4 locales without competitor names', () => {
    for (const lang of languages) {
      const l = getPluginLabels(lang);
      assert.ok(l.invalidArchiveHint.length > 10, `${lang} invalidArchiveHint missing`);
      assert.ok(l.invalidJsonHint.length > 10, `${lang} invalidJsonHint missing`);
      assert.ok(!forbiddenNames.test(l.invalidArchiveHint), `${lang} invalidArchiveHint mentions competitor`);
      assert.ok(!forbiddenNames.test(l.invalidJsonHint), `${lang} invalidJsonHint mentions competitor`);
    }
  });
});
