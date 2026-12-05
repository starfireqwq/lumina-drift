/**
 * v1.5.7 Phase 2.5 專屬單元測試：
 * 1. 64 KB 分片重組器（大於 240 KB 瓦片封包、LZ4 壓縮、亂序／重複分片、逾時 GC、bufferedAmountLowThreshold 背壓）
 * 2. 離線壓縮 SDP 編解碼器（LD1O / LD1A 往返、精簡化、CRC32 竄改偵測、錯誤碼驗證）
 * 3. 零畫布流量雙軌信令層（6 位防混淆房間碼、分享連結解析、WS URL 轉換、32 KB 流量上限防呆）
 * 4. 房主權威星狀拓撲協調器（2～6 人上限、嚴格遞增 hostSeq、圖層增刪改排權威同步）
 * 5. 多組公共 STUN ＋ 自訂 TURN ＋ 嚴格對稱 NAT 診斷
 * 6. 四語系聯機教學防呆與純手機分流文案驗證
 */

import assert from 'node:assert/strict';
import type { CanvasModel, LayerModel, TileData } from '@atelier/shared';
import {
  encodeAndChunkMessage,
  P2PChunkReassembler,
  P2P_MAX_WIRE_CHUNK_BYTES,
  sendChunkedWithBackpressure,
  type ChunkedSendChannel,
} from '../src/engine/p2p/p2pChunker';
import {
  decodeOfflineSignal,
  encodeOfflineSignal,
  OfflineSdpCodecError,
} from '../src/engine/p2p/offlineSdpCodec';
import {
  buildP2PShareUrl,
  buildSignalingWebSocketUrl,
  generateRoomCode,
  InMemorySignalingHub,
  isValidRoomCode,
  normalizeRoomCode,
  parseP2PShareParams,
} from '../src/engine/p2p/p2pSignalingClient';
import {
  buildRtcConfiguration,
  DEFAULT_PUBLIC_STUN_URLS,
  diagnoseNatFailure,
  extractIceCandidateType,
} from '../src/engine/p2p/p2pSettings';
import {
  HostAuthoritySequencer,
  MAX_P2P_STAR_MEMBERS,
} from '../src/engine/p2p/p2pStarProtocol';
import { translations } from '../src/locales/all';

async function run() {
  console.log('--- Running v1.5.7 Phase 2.5 P2P Star & Chunking Checks ---');

  // ==================== 1. 64 KB 分片重組 + LZ4 + 亂序 + 背壓 ====================
  // 1a. 先驗證可壓縮畫布資料會自動啟用 LZ4 大幅縮減傳輸量
  const compressibleBuf = new Uint8Array(256 * 1024);
  for (let j = 0; j < compressibleBuf.length; j += 4) {
    compressibleBuf[j] = (j >> 8) & 0xff;
    compressibleBuf[j + 1] = 120;
    compressibleBuf[j + 2] = 200;
    compressibleBuf[j + 3] = 255;
  }
  const lz4Check = encodeAndChunkMessage(100, {
    type: 'SYNC_LAYER_TILES',
    layerId: 'layer_flat',
    tiles: [{ col: 0, row: 0, compression: 'raw', data: compressibleBuf, byteLength: compressibleBuf.byteLength }],
  });
  assert.equal(lz4Check.usedLz4, true, 'Structured canvas tiles should engage LZ4 compression');
  assert.ok(
    lz4Check.compressedBytes < lz4Check.rawBytes * 0.25,
    `Expected strong LZ4 compression ratio, raw=${lz4Check.rawBytes}, compressed=${lz4Check.compressedBytes}`
  );

  // 1b. 製造高熵（水彩/噪點/匯入圖片）超過 420 KB 的多張瓦片封包（壓縮後仍遠超 240 KB 單包上限，強制切出 >= 6 個 <= 64 KB 分片）
  const tiles: TileData[] = [];
  let rng = 0x12345678;
  for (let i = 0; i < 6; i++) {
    const buf = new Uint8Array(72 * 1024); // 每張 72 KB，6 張共 432 KB 高熵像素
    for (let j = 0; j < buf.length; j++) {
      rng ^= rng << 13;
      rng ^= rng >>> 17;
      rng ^= rng << 5;
      buf[j] = rng & 0xff;
    }
    tiles.push({
      col: i,
      row: i % 3,
      compression: 'raw',
      data: buf,
      byteLength: buf.byteLength,
    });
  }

  const bigPacket = {
    type: 'SYNC_LAYER_TILES',
    layerId: 'layer_main',
    tiles,
    sentTilesSoFar: tiles.length,
    totalTileCount: tiles.length,
  };

  const chunked = encodeAndChunkMessage(101, bigPacket);
  assert.ok(chunked.rawBytes > 400 * 1024, `Expected raw packet > 400 KB, got ${chunked.rawBytes}`);
  assert.ok(chunked.chunks.length >= 6, `Expected multi-chunk split (>= 6), got ${chunked.chunks.length} chunks`);
  for (const frame of chunked.chunks) {
    assert.ok(
      frame.byteLength <= P2P_MAX_WIRE_CHUNK_BYTES,
      `Wire chunk ${frame.byteLength} exceeded 64 KB limit (${P2P_MAX_WIRE_CHUNK_BYTES})`
    );
  }

  // 亂序 + 插入重複分片重組測試
  const reassembler = new P2PChunkReassembler();
  const order = chunked.chunks.map((_, i) => i).reverse();
  // 在中間插入重複的第 0 片與最後一片
  order.splice(1, 0, 0);
  order.splice(Math.min(3, order.length - 1), 0, chunked.chunks.length - 1);

  let progressCalls = 0;
  let result: ReturnType<P2PChunkReassembler['pushChunk']> = null;
  for (const idx of order) {
    const out = reassembler.pushChunk<typeof bigPacket>(chunked.chunks[idx], () => {
      progressCalls++;
    });
    if (out) {
      assert.equal(result, null, 'Reassembler should emit completed payload exactly once');
      result = out;
    }
  }
  assert.ok(result, 'Reassembler must complete after all shuffled chunks arrive');
  assert.equal(reassembler.pendingCount, 0, 'Pending assemblies must be cleared after completion');
  assert.ok(progressCalls >= chunked.chunks.length, 'Progress callback should be invoked');
  const restored = result!.payload as typeof bigPacket;
  assert.equal(restored.tiles.length, tiles.length);
  for (let i = 0; i < tiles.length; i++) {
    const orig = tiles[i].data as Uint8Array;
    const got = new Uint8Array(restored.tiles[i].data as Uint8Array);
    assert.equal(got.byteLength, orig.byteLength, `Tile ${i} byte length mismatch`);
    assert.equal(Buffer.compare(orig, got), 0, `Tile ${i} pixel bytes mismatch after chunk reassembly`);
  }

  // 殘缺封包逾時 GC
  const partialChunked = encodeAndChunkMessage(202, bigPacket);
  reassembler.pushChunk(partialChunked.chunks[0], undefined, 1000);
  assert.equal(reassembler.pendingCount, 1);
  const pruned = reassembler.pruneStale(1000 + 35_000);
  assert.equal(pruned, 1);
  assert.equal(reassembler.pendingCount, 0);

  // bufferedAmountLowThreshold 背壓流控測試
  let mockBuffered = 0;
  const mockListeners = new Map<string, Set<(...args: any[]) => void>>();
  const sentFrames: Uint8Array[] = [];
  const mockChannel: ChunkedSendChannel = {
    readyState: 'open',
    get bufferedAmount() {
      return mockBuffered;
    },
    bufferedAmountLowThreshold: 0,
    send(data: Uint8Array) {
      sentFrames.push(data);
      mockBuffered += data.byteLength;
      // 模擬網路以 15ms 排空緩衝區並觸發 bufferedamountlow
      if (mockBuffered > 128 * 1024) {
        setTimeout(() => {
          mockBuffered = 0;
          mockListeners.get('bufferedamountlow')?.forEach((fn) => fn());
        }, 12);
      }
    },
    addEventListener(type, listener) {
      if (!mockListeners.has(type)) mockListeners.set(type, new Set());
      mockListeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      mockListeners.get(type)?.delete(listener);
    },
  };

  const sendStats = await sendChunkedWithBackpressure(mockChannel, 303, bigPacket, {
    lowThresholdBytes: 32 * 1024,
    highWaterBytes: 128 * 1024,
  });
  assert.equal(mockChannel.bufferedAmountLowThreshold, 32 * 1024);
  assert.ok(sendStats.backpressureWaits >= 1, `Expected backpressure waits >= 1, got ${sendStats.backpressureWaits}`);
  assert.equal(sentFrames.length, sendStats.chunksSent);

  // 驗證背壓送出的所有分片可完整重組
  const bpReassembler = new P2PChunkReassembler();
  let bpDone: any = null;
  for (const frame of sentFrames) {
    const out = bpReassembler.pushChunk(frame);
    if (out) bpDone = out;
  }
  assert.ok(bpDone, 'Backpressure-streamed chunks must reassemble completely');
  console.log(
    `✓ 64 KB chunker + LZ4 + out-of-order + backpressure verified (${chunked.rawBytes}B raw -> ${chunked.compressedBytes}B wire, ${chunked.chunks.length} chunks, ${sendStats.backpressureWaits} backpressure waits)`
  );

  // ==================== 2. 離線壓縮 SDP 編解碼器 ====================
  const sampleSdp = [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=extmap-allow-mixed',
    'a=msid-semantic: WMS',
    'm=application 54321 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 192.168.1.10',
    'a=ice-ufrag:testUfrag123',
    'a=ice-pwd:testPasswordAbcdef1234567890',
    'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    'a=setup:actpass',
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    'a=candidate:1 1 UDP 2122260223 192.168.1.10 54321 typ host',
    'a=candidate:2 1 UDP 1686052607 203.0.113.5 54321 typ srflx raddr 192.168.1.10 rport 54321',
  ].join('\r\n');

  const offerCode = encodeOfflineSignal({
    kind: 'offer',
    roomCode: 'K7M9P2',
    peerId: 'host_peer_1',
    displayName: '雪狐房主',
    sdp: sampleSdp,
    candidates: [
      { candidate: 'candidate:2 1 UDP 1686052607 203.0.113.5 54321 typ srflx', sdpMid: '0', sdpMLineIndex: 0 },
    ],
    createdAt: 1733000000000,
  });
  assert.ok(offerCode.startsWith('LD1O:'), 'Offer code must start with LD1O:');
  const decodedOffer = decodeOfflineSignal(offerCode, 'offer');
  assert.equal(decodedOffer.kind, 'offer');
  assert.equal(decodedOffer.roomCode, 'K7M9P2');
  assert.equal(decodedOffer.peerId, 'host_peer_1');
  assert.equal(decodedOffer.displayName, '雪狐房主');
  assert.ok(decodedOffer.sdp.includes('a=ice-ufrag:testUfrag123'));
  assert.ok(!decodedOffer.sdp.includes('a=extmap-allow-mixed'), 'Minified SDP should drop redundant media lines');
  assert.equal(decodedOffer.candidates?.length, 1);

  const answerCode = encodeOfflineSignal({
    kind: 'answer',
    roomCode: 'K7M9P2',
    peerId: 'guest_peer_2',
    displayName: '好友畫師',
    sdp: sampleSdp.replace('actpass', 'active'),
  });
  assert.ok(answerCode.startsWith('LD1A:'), 'Answer code must start with LD1A:');
  const decodedAnswer = decodeOfflineSignal(answerCode, 'answer');
  assert.equal(decodedAnswer.peerId, 'guest_peer_2');

  // 驗證錯誤碼（型別不符、CRC32 竄改）
  assert.throws(
    () => decodeOfflineSignal(answerCode, 'offer'),
    (err: unknown) => err instanceof OfflineSdpCodecError && err.code === 'INVALID_FORMAT'
  );
  const tampered = offerCode.slice(0, -2) + (offerCode.endsWith('A') ? 'B' : 'A') + offerCode.slice(-1);
  assert.throws(
    () => decodeOfflineSignal(tampered, 'offer'),
    (err: unknown) => err instanceof OfflineSdpCodecError && (err.code === 'CHECKSUM_MISMATCH' || err.code === 'CORRUPT_PAYLOAD')
  );
  console.log(`✓ Offline SDP codec verified (offer=${offerCode.length} chars, answer=${answerCode.length} chars, CRC32 tamper guard active)`);

  // ==================== 3. 零畫布流量雙軌信令層 ====================
  for (let i = 0; i < 40; i++) {
    const code = generateRoomCode();
    assert.equal(code.length, 6);
    assert.ok(isValidRoomCode(code));
    assert.ok(!/[0O1I]/.test(code), `Room code ${code} must avoid ambiguous chars 0/O/1/I`);
  }
  assert.equal(normalizeRoomCode(' k7-m9 p2 '), 'K7M9P2');

  const shareUrl = buildP2PShareUrl('K7M9P2', 'https://signal.example.workers.dev', 'https://app.example.com');
  const parsedShare = parseP2PShareParams(new URL(shareUrl).search);
  assert.deepEqual(parsedShare, {
    roomCode: 'K7M9P2',
    signalingUrl: 'https://signal.example.workers.dev',
  });

  const wsUrl = buildSignalingWebSocketUrl('https://signal.example.workers.dev/', 'K7M9P2', 'p1', 'host', 'Host');
  assert.ok(wsUrl.startsWith('wss://signal.example.workers.dev/room/K7M9P2?'));

  // 零畫布流量限制：信令層拒絕 > 32 KB 的載荷
  const hub = new InMemorySignalingHub();
  const hostSig = hub.createTransport(6);
  await hostSig.connect({ roomCode: 'K7M9P2', peerId: 'h1', role: 'host', displayName: 'Host' });
  assert.throws(() => {
    hostSig.send({
      type: 'signal',
      roomCode: 'K7M9P2',
      fromPeerId: 'h1',
      toPeerId: 'g1',
      sdp: { type: 'offer', sdp: 'x'.repeat(40 * 1024) },
    });
  }, /exceeded/);
  hostSig.close();
  console.log('✓ Dual-track signaling helpers & 32 KB zero-canvas-traffic guard verified');

  // ==================== 4. 房主權威星狀拓撲協調器 ====================
  const mockCanvas: CanvasModel = {
    id: 'local_p2p_host_1',
    ownerId: 'host_u1',
    title: '手機繪茶房間',
    width: 1024,
    height: 1024,
    dpi: 300,
    unit: 'px',
    bgColor: '#FFFFFF',
    accessMode: 'invite',
    inviteCode: null,
    roomPassHash: null,
    latestSeq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  const initialLayer: LayerModel = {
    id: 'layer_base',
    canvasId: mockCanvas.id,
    parentId: null,
    ownerId: 'host_u1',
    name: '底稿',
    layerType: 'raster',
    blendMode: 'normal',
    opacity: 1,
    isVisible: true,
    isLocked: false,
    alphaLocked: false,
    clipToBelow: false,
    sortOrder: 0,
    aclMode: 'shared_all',
    isPublic: true,
    createdAt: 1,
    updatedAt: 1,
  };

  const auth = new HostAuthoritySequencer({
    canvas: mockCanvas,
    layers: [initialLayer],
    hostPeerId: 'peer_host',
    hostUserId: 'host_u1',
    hostDisplayName: '房主',
    maxMembers: MAX_P2P_STAR_MEMBERS,
  });

  // 驗證 6 人上限（含房主共 6 人，第 6 位成員即總數 7 應被拒）
  for (let i = 1; i <= 5; i++) {
    const res = auth.addMember({
      peerId: `peer_g${i}`,
      userId: `u_g${i}`,
      displayName: `成員${i}`,
      role: 'guest',
      connected: true,
    });
    assert.equal(res.ok, true);
  }
  const seventh = auth.addMember({
    peerId: 'peer_g6',
    userId: 'u_g6',
    displayName: '超額成員',
    role: 'guest',
    connected: true,
  });
  assert.equal(seventh.ok, false);
  assert.equal(seventh.reason, 'ROOM_FULL');

  // 驗證嚴格遞增權威序號
  const op1 = auth.assignTilePatchSeq({
    type: 'OP_TILE_PATCH',
    canvasId: mockCanvas.id,
    layerId: initialLayer.id,
    tiles: [],
    senderPeerId: 'peer_host',
    senderUserId: 'host_u1',
    senderName: '房主',
    timestamp: 100,
  });
  const op2 = auth.assignTilePatchSeq({
    type: 'OP_TILE_PATCH',
    canvasId: mockCanvas.id,
    layerId: initialLayer.id,
    tiles: [],
    senderPeerId: 'peer_g1',
    senderUserId: 'u_g1',
    senderName: '成員1',
    timestamp: 101,
  });
  assert.equal(op1.seq, 1);
  assert.equal(op2.seq, 2);

  // 驗證房主權威圖層新增、更新、排序與刪除（及最後一層保護）
  const added = auth.applyCreateLayer('u_g1', '成員1', {
    requestId: 'req_1',
    name: '線稿層',
    blendMode: 'multiply',
    layerType: 'raster',
    aboveLayerId: initialLayer.id,
  });
  assert.equal(added.syncPacket.seq, 3);
  assert.equal(added.syncPacket.layers.length, 2);
  assert.equal(added.created.sortOrder, 1);

  const updated = auth.applyUpdateLayer('u_g2', '成員2', {
    layerId: added.created.id,
    patch: { opacity: 0.75, name: '線稿層（已改）' },
  });
  assert.ok(updated);
  assert.equal(updated!.seq, 4);
  assert.equal(updated!.layers.find((l) => l.id === added.created.id)?.opacity, 0.75);

  const deleted = auth.applyDeleteLayer('host_u1', '房主', added.created.id);
  assert.ok(deleted);
  assert.equal(deleted!.syncPacket.seq, 5);
  assert.equal(deleted!.syncPacket.layers.length, 1);

  // 嘗試刪除最後一層應被房主安全拒絕
  const deleteLast = auth.applyDeleteLayer('host_u1', '房主', initialLayer.id);
  assert.equal(deleteLast, null, 'Host authority must protect the last drawable layer');
  console.log('✓ HostAuthoritySequencer (6-peer star cap, strict seq, layer CRUD) verified');

  // ==================== 5. STUN / TURN 與對稱 NAT 診斷 ====================
  assert.ok(DEFAULT_PUBLIC_STUN_URLS.length >= 5, 'Should bundle multiple public STUN servers');
  const rtcCfg = buildRtcConfiguration({
    turnServers: [{ urls: 'turn:relay.example.com:80, turns:relay.example.com:443', username: 'u', credential: 'p' }],
  });
  assert.equal(rtcCfg.iceServers?.length, DEFAULT_PUBLIC_STUN_URLS.length + 1);
  assert.deepEqual(buildRtcConfiguration({ stunUrls: ['stun:local.example:3478'], turnServers: [] }).iceServers, [
    { urls: 'stun:local.example:3478' },
  ]);
  assert.deepEqual(buildRtcConfiguration({ stunUrls: [], turnServers: [] }).iceServers, []);
  assert.equal(extractIceCandidateType('candidate:1 1 UDP 123 1.2.3.4 555 typ srflx'), 'srflx');
  assert.equal(extractIceCandidateType('candidate:2 1 UDP 123 1.2.3.4 555 typ relay'), 'relay');

  const symDiag = diagnoseNatFailure({
    iceConnectionState: 'failed',
    localCandidateTypes: ['host', 'srflx'],
    remoteCandidateTypes: ['host', 'srflx'],
    hasTurnConfigured: false,
  });
  assert.equal(symDiag.code, 'symmetric_nat_no_turn');

  const turnFailDiag = diagnoseNatFailure({
    iceConnectionState: 'failed',
    localCandidateTypes: ['host', 'srflx'],
    remoteCandidateTypes: ['host'],
    hasTurnConfigured: true,
  });
  assert.equal(turnFailDiag.code, 'turn_auth_or_unreachable');

  const sigFailDiag = diagnoseNatFailure({
    iceConnectionState: 'failed',
    localCandidateTypes: [],
    remoteCandidateTypes: [],
    hasTurnConfigured: false,
    signalingFailed: true,
  });
  assert.equal(sigFailDiag.code, 'signaling_unreachable');
  console.log('✓ Public STUN + custom TURN config & Symmetric NAT diagnosis verified');

  // ==================== 6. 四語系聯機教學防呆與手機分流檢查 ====================
  for (const lang of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    const dict = translations[lang];
    assert.ok(dict.connectGuide.tabs.p2p.length > 0, `[${lang}] connectGuide.tabs.p2p required`);
    assert.ok(dict.connectGuide.desktopHostWarning.includes('3000'), `[${lang}] desktopHostWarning should mention Port 3000`);
    assert.ok(dict.server.mobileNoLocalHostTitle.includes('3000'), `[${lang}] mobileNoLocalHostTitle should mention Port 3000`);
    assert.ok(dict.p2p.hostLeftSaveBtn.includes('.lumina'), `[${lang}] hostLeftSaveBtn should mention .lumina`);
  }
  console.log('✓ Four-locale connection guide anti-confusion & mobile split copy verified');

  console.log('--- ALL v1.5.7 PHASE 2.5 UNIT CHECKS PASSED! ---');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
