import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasModel, LayerModel } from '@atelier/shared';
import { HostAuthoritySequencer } from '../src/engine/p2p/p2pStarProtocol.ts';

test('a painter who joins after the host resized the canvas gets the new size and who holds which layer', () => {
  const canvas = { id: 'host', title: 'A', width: 100, height: 100 } as CanvasModel;
  const layer = { id: 'l1', canvasId: 'host', ownerId: 'bob', name: 'x' } as LayerModel;
  const room = new HostAuthoritySequencer({ canvas, layers: [layer], hostPeerId: 'p', hostUserId: 'u', hostDisplayName: 'H', initialSeq: 7 });
  room.setCanvas({ ...canvas, id: 'another', width: 300, height: 50 });
  assert.deepEqual([room.getCanvas().id, room.getCanvas().width, room.getCanvas().height], ['host', 300, 50]);
  const list = room.layersSnapshotPacket();
  assert.deepEqual([list.action, list.seq, list.layers[0].ownerId], ['snapshot', 7, 'bob']);
  assert.equal(room.getSeq(), 7, 'telling one painter takes no number');
});
