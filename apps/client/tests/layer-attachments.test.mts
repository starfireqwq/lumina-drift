import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_ATTACHMENT_BYTES, sha256Hex } from '@atelier/shared';
import { LayerAttachmentStore, layerAttachments, type AttachmentStorage } from '../src/services/layerAttachments';
import { P2PStarSession } from '../src/engine/p2p/P2PStarSession';

function disk(fail = false): AttachmentStorage & { rows: Map<string, Uint8Array> } {
  const rows = new Map<string, Uint8Array>();
  return {
    rows,
    get: async (hash) => rows.get(hash) ?? null,
    put: async ({ hash, bytes }) => {
      if (fail) throw new Error('full');
      rows.set(hash, bytes);
    },
  };
}
const bytes = (seed: number, size = 100) => Uint8Array.from({ length: size }, (_, i) => (i * seed) % 256);

describe('LayerAttachmentStore', () => {
  it('names bytes by content and finds them again from disk', async () => {
    const storage = disk();
    const hash = await new LayerAttachmentStore(storage).put(bytes(3));
    assert.equal(hash, sha256Hex(bytes(3)));
    assert.deepEqual(await new LayerAttachmentStore(storage).get(hash), bytes(3));
  });

  it('refuses bytes that are not what the name says, and oversized ones', async () => {
    const store = new LayerAttachmentStore(disk());
    assert.equal(await store.accept(sha256Hex(bytes(3)), bytes(5)), false);
    assert.equal(await store.accept('nonsense', bytes(5)), false);
    await assert.rejects(store.put(new Uint8Array(MAX_ATTACHMENT_BYTES + 1)));
  });

  it('keeps bytes in memory when the disk refuses them', async () => {
    const store = new LayerAttachmentStore(disk(true));
    const hash = await store.put(bytes(7));
    for (let i = 0; i < 8; i++) await store.put(bytes(11 + i * 2, 5 * 1024 * 1024));
    assert.deepEqual(await store.get(hash), bytes(7));
  });

  it('waits for an arrival, and gives up after the time asked for', async () => {
    const store = new LayerAttachmentStore(disk());
    const hash = sha256Hex(bytes(9));
    const waiting = store.waitFor(hash);
    await store.accept(hash, bytes(9));
    assert.deepEqual(await waiting, bytes(9));
    assert.equal(await store.waitFor(sha256Hex(bytes(13)), 20), null);
  });
});

describe('attachments in a direct room', () => {
  type Packet = { type: string; hash: string; data?: Uint8Array };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  function host(peerIds: string[]) {
    const session = new P2PStarSession() as any;
    const sent: { to: string; packet: Packet }[] = [];
    session.snapshot = { ...session.snapshot, active: true, role: 'host' };
    session.authority = {};
    const links = new Map(peerIds.map((peerId) => [peerId, { peerId, dc: { readyState: 'open' } }]));
    session.peers = links;
    session.sendPacketToLink = async (link: { peerId: string }, packet: Packet) => { sent.push({ to: link.peerId, packet }); };
    return { session, sent, links };
  }

  it('answers from its own copy', async () => {
    const { session, sent, links } = host(['a', 'b']);
    const hash = await layerAttachments.put(bytes(21));
    await session.handleStarPacket(links.get('a'), { type: 'ATTACHMENT_REQ', hash });
    assert.deepEqual(sent, [{ to: 'a', packet: { type: 'ATTACHMENT_DATA', hash, data: bytes(21) } }]);
  });

  it('asks the other members, then passes the answer on only to who asked', async () => {
    const { session, sent, links } = host(['a', 'b', 'c']);
    const hash = sha256Hex(bytes(23));
    await session.handleStarPacket(links.get('a'), { type: 'ATTACHMENT_REQ', hash });
    assert.deepEqual(sent.map(({ to, packet }) => `${to} ${packet.type}`), ['b ATTACHMENT_REQ', 'c ATTACHMENT_REQ']);
    sent.length = 0;
    await session.handleStarPacket(links.get('b'), { type: 'ATTACHMENT_DATA', hash, data: bytes(24) });
    assert.equal(sent.length, 0, 'wrong bytes go nowhere');
    await session.handleStarPacket(links.get('b'), { type: 'ATTACHMENT_DATA', hash, data: bytes(23) });
    assert.deepEqual(sent.map(({ to, packet }) => `${to} ${packet.type}`), ['a ATTACHMENT_DATA']);
    assert.deepEqual(await layerAttachments.get(hash), bytes(23));
  });

  it('ignores data nobody asked for', async () => {
    const { session, links } = host(['a']);
    const hash = sha256Hex(bytes(29));
    await session.handleStarPacket(links.get('a'), { type: 'ATTACHMENT_DATA', hash, data: bytes(29) });
    assert.equal(await layerAttachments.get(hash), null);
  });
});
