import test from 'node:test';
import assert from 'node:assert/strict';
import { madeInRoomBy, mayUseP2PFolder } from '../src/engine/p2p/p2pLayerAcl';
import { HostAuthoritySequencer } from '../src/engine/p2p/p2pStarProtocol';

const folder = (over = {}) => ({ id: 'f', layerType: 'group', ownerId: 'host-u', isPublic: true, isLocked: false, ...over }) as any;

test('a folder nobody claimed is open to everyone in a direct room', () => {
  assert.equal(mayUseP2PFolder(folder(), 'host-u'), true);
  assert.equal(mayUseP2PFolder(folder(), 'guest'), true);
  assert.equal(mayUseP2PFolder(folder({ isLocked: true }), 'host-u'), false);
});

test('a claimed folder is only its owner\'s', () => {
  assert.equal(mayUseP2PFolder(folder({ isPublic: false }), 'host-u'), true);
  assert.equal(mayUseP2PFolder(folder({ isPublic: false }), 'guest'), false);
});

test('who made a layer: the host also made what was there before the room', () => {
  assert.equal(madeInRoomBy({ ownerId: 'host-u' }, 'host-u', true), true);
  assert.equal(madeInRoomBy({ ownerId: 'local-artist' }, 'host-u', true), true);
  assert.equal(madeInRoomBy({ ownerId: 'local-artist' }, 'guest', false), false);
  assert.equal(madeInRoomBy({ ownerId: 'guest' }, 'host-u', true), false);
});

test('a new layer order in a direct room: left-out layers keep their neighbour, masks and folders stay together', () => {
  const layer = (id: string, sortOrder: number, over = {}) => ({ id, name: id, layerType: 'raster', sortOrder, parentId: null, isPublic: true, ...over }) as any;
  const host = new HostAuthoritySequencer({ canvas: { id: 'c', width: 256, height: 256 } as any, hostPeerId: 'p', hostUserId: 'u', hostDisplayName: 'H', layers: [
    layer('paint', 0), layer('mask', 1, { layerType: 'mask', parentId: 'paint' }), layer('inside', 2, { parentId: 'folder' }), layer('folder', 3, { layerType: 'group' }), layer('new', 4),
  ] });
  const order = (ids: string[]) => { const sync = host.applyReorderLayers('g', 'G', ids); assert.equal(sync.action, 'reorder'); return sync.layers.sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id); };
  assert.deepEqual(order(['inside', 'folder', 'paint']), ['inside', 'folder', 'new', 'paint', 'mask'], 'the list knew neither the mask nor the new layer');
  assert.deepEqual(order(['folder', 'paint', 'gone', 'paint', 'inside', 'new']), ['inside', 'folder', 'paint', 'mask', 'new']);
});
