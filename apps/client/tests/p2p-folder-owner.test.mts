import test from 'node:test';
import assert from 'node:assert/strict';
import { madeInRoomBy, mayUseP2PFolder } from '../src/engine/p2p/p2pLayerAcl';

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
