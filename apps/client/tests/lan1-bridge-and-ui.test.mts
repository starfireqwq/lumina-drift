import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { LanSignalingService } from '../electron/lanSignaling.ts';
import { P2PStarSession, type P2PCanvasBridge } from '../src/engine/p2p/P2PStarSession.ts';
import { WebSocketSignalingTransport } from '../src/engine/p2p/p2pSignalingClient.ts';
import {
  canHostLanSignaling, discoverLanRooms, getLanSignalingStatus, isLanSignalingUrl,
  startLanSignaling, stopLanSignaling, updateLanSignaling, type LanSignalingRoomMeta,
} from '../src/engine/p2p/lanSignalingBridge.ts';

const meta = { roomCode: 'ABCDEF', title: 'Studio', hostName: 'Host', onlineCount: 1, maxMembers: 6, hasPassword: false };

function install(t: TestContext, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  });
}

test('LAN URL classification checks the host and protocol', () => {
  for (const host of ['192.168.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.254', '127.0.0.1', 'studio.local']) {
    for (const scheme of ['http', 'ws']) assert.ok(isLanSignalingUrl(scheme + '://' + host + ':1234/'));
  }
  for (const url of ['https://signal.example.com', 'https://10.0.0.1', 'http://172.15.1.1', 'ws://172.32.1.1',
    'http://192.168.0.2.example.com', 'http://10.0.0.1@public.example', 'http://8.8.8.8', 'invalid']) {
    assert.equal(isLanSignalingUrl(url), false, url);
  }
});

test('web fallback is safe', async t => {
  install(t, 'window', {});
  assert.equal(canHostLanSignaling(), false);
  assert.deepEqual(await discoverLanRooms(), []);
  assert.equal(await getLanSignalingStatus(), null);
  await stopLanSignaling();
});

for (const name of ['atelierDesktop', 'atelierMobile']) {
  test(name + ' delegates all five operations', async t => {
    const room = { ...meta, signalingUrl: 'http://studio.local:8111', source: 'udp', discoveredAt: 1 };
    const status = { running: true, port: 8111, urls: [room.signalingUrl], primaryUrl: room.signalingUrl, room: meta };
    let stopped = false;
    install(t, 'window', { [name]: { lanSignaling: {
      start: async (input: unknown) => { assert.deepEqual(input, meta); return status; },
      update: async (patch: unknown) => { assert.deepEqual(patch, { onlineCount: 2 }); return status; },
      stop: async () => { stopped = true; },
      getStatus: async () => status,
      discover: async (ms: number) => { assert.equal(ms, 1234); return [room]; },
    } } });
    assert.ok(canHostLanSignaling());
    assert.equal(await startLanSignaling(meta), status);
    assert.equal(await updateLanSignaling({ onlineCount: 2 }), status);
    assert.equal(await getLanSignalingStatus(), status);
    assert.deepEqual(await discoverLanRooms(1234), [room]);
    await stopLanSignaling();
    assert.ok(stopped);
  });
}

test('panel separates local actions from saved signaling and public listings', () => {
  const panel = readFileSync(new URL('../src/components/P2PRoomPanel.tsx', import.meta.url), 'utf8');
  for (const action of ['create', 'scan', 'join']) assert.ok(panel.includes('data-testid="p2p-lan-' + action + '-btn"'));
  assert.match(panel, /publicListing: track === 'lan' \? \{ enabled: false, tags: \[\] \}/);
  assert.equal(panel.match(/setP2PNetworkSettings\(/g)?.length, 1);
  assert.match(panel, /some\(isLanSignalingUrl\)\) \{\s*setP2PNetworkSettings/);
});

test('all four P2P dictionaries match the declared keys', () => {
  function keys(lang: string) {
    const source = readFileSync(new URL('../src/locales/' + lang + '.ts', import.meta.url), 'utf8');
    const section = source.match(/^  p2p: \{\r?\n([\s\S]*?)^  \}/m)?.[1];
    assert.ok(section);
    return [...section.matchAll(/^    (\w+):/gm)].map(match => match[1]).sort();
  }
  const declared = keys('types');
  assert.ok(declared.includes('lanCustomDomainHint'));
  for (const lang of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP']) assert.deepEqual(keys(lang), declared, lang);
});

async function eventually(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.ok(check(), 'timed out waiting for signaling');
}

test('two sessions exchange SDP over real loopback WebSockets and only the host stops LAN', async t => {
  const service = new LanSignalingService({ host: '127.0.0.1', port: 0, enableDiscovery: false });
  const host = new P2PStarSession();
  const guest = new P2PStarSession();
  install(t, 'window', { atelierDesktop: { lanSignaling: {
    start: (room: LanSignalingRoomMeta) => service.start(room),
    update: async (patch: Partial<LanSignalingRoomMeta>) => service.updateRoom(patch),
    stop: () => service.stop(),
  } } });
  // Node has no browser RTC stack. Only SDP creation/application and the data channel are simulated.
  const received: string[] = [];
  install(t, 'RTCSessionDescription', class {
    constructor(init: object) { Object.assign(this, init); }
  });
  install(t, 'RTCPeerConnection', class {
    createDataChannel() { return { readyState: 'connecting', close() {} }; }
    async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' }; }
    async setLocalDescription() {}
    async setRemoteDescription(desc: { sdp: string }) { received.push(desc.sdp); }
    close() {}
  });
  try {
    const { primaryUrl } = await startLanSignaling(meta);
    assert.ok(primaryUrl);
    const bridge = { getCurrentCanvas: () => ({ id: 'c', title: 'Studio', width: 100, height: 100 }),
      getCurrentLayers: () => [] } as unknown as P2PCanvasBridge;
    host.registerBridge(bridge);
    guest.registerBridge(bridge);
    const params = { roomCode: meta.roomCode, signalingUrl: primaryUrl };
    await host.createHostRoom({ ...params, mode: 'signaling', userId: 'h', displayName: 'Host',
      customTransport: new WebSocketSignalingTransport(primaryUrl) });
    assert.equal(await host.setPublicListing(true), false);
    await guest.joinRoomByCode({ ...params, userId: 'g', displayName: 'Guest',
      customTransport: new WebSocketSignalingTransport(primaryUrl) });
    await eventually(() => received.length === 2);
    assert.deepEqual(received, ['offer-sdp', 'answer-sdp']);
    assert.equal(guest.getSnapshot().hostPeerId, host.getSnapshot().localPeerId);

    const peerId = guest.getSnapshot().localPeerId;
    const session = host as unknown as {
      peers: Map<string, unknown>;
      handleStarPacket(link: unknown, packet: unknown): Promise<void>;
      streamInitialCanvasToGuest(): Promise<void>;
    };
    session.streamInitialCanvasToGuest = async () => {};
    await session.handleStarPacket(session.peers.get(peerId), { type: 'HELLO', peerId, userId: 'g', displayName: 'Guest' });
    assert.equal(service.getStatus().room?.onlineCount, 2);
    await guest.leaveRoom();
    await eventually(() => service.getStatus().room?.onlineCount === 1);
    assert.ok(service.getStatus().running);
    await host.leaveRoom();
    assert.equal(service.getStatus().running, false);
  } finally {
    await guest.leaveRoom({ notifyPeers: false });
    await host.leaveRoom({ notifyPeers: false });
    await service.stop();
  }
});
