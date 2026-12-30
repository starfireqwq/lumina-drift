/**
 * 純前端無伺服器 WebRTC P2P 星狀房間引擎（v1.5.7 Phase 2.5.2 ～ 2.5.4）
 *
 * 完整涵蓋：
 * 1. 雙軌信令：免費輕量 WebSocket 信令（6 位房間碼／分享連結／QR）＋ 零伺服器離線壓縮 SDP（Offer / Answer）
 * 2. 星狀拓撲（Host-Authoritative Star，建議 2～6 人）：房主統一序列化 hostSeq 與圖層增刪，每位成員僅連房主
 * 3. 64 KB 分片重組 ＋ LZ4 壓縮 ＋ bufferedAmountLowThreshold 背壓流控，完整同步新成員初始畫布與圖層瓦片
 * 4. 嚴格與 Phase 0 CanvasBusyLock 銜接（客端同步初始畫布全程鎖定防誤觸，完成立即解鎖）
 * 5. 多組公共 STUN ＋ Trickle ICE ＋ 自填 TURN ＋ 嚴格對稱 NAT 診斷
 * 6. 房主切背景 15 秒 ICE Restart 自動重連，與房主徹底離線時成員端保留本機畫布＋一鍵另存 .lumina 防白畫保檔
 */

import { layerAttachments } from '../../services/layerAttachments';
import {
  isAttachmentHash,
  applyRoomPollVote,
  applyRoomTimerAction,
  closeRoomPoll,
  createRoomPoll,
  normalizeRoomPollState,
  normalizeRoomTimerState,
  resolveRoomPollState,
  resolveRoomTimerState,
  normalizeChatAttachment,
  normalizeGridConfig,
  normalizeLaserPointerPacket,
  normalizeReferenceBoard,
  normalizeRoomSwatches,
  CHAT_TEXT_MAX,
  type CanvasGridConfig,
  type CanvasModel,
  type ChatMessage,
  type LaserPointerPacket,
  type LayerModel,
  type RoomReferenceBoardState,
  type RoomSwatch,
  type RoomPollState,
  type RoomTimerAction,
  type RoomTimerState,
  type TileData,
  type VectorStroke,
  ConcurrentTileMerger,
  tileToRgba,
  unpackTileBase,
  normalizeRoom3DMessage,
  type Room3DAnswer,
  type Room3DMessage,
} from '@atelier/shared';
import { canvasBusyLock, type CanvasBusyHandle } from '../../services/canvasBusyLock';
import {
  buildRtcConfiguration,
  diagnoseNatFailure,
  extractIceCandidateType,
  getEffectiveSignalingUrl,
  getP2PNetworkSettings,
  setPrefersInviteCode,
  type NatDiagnosisResult,
} from './p2pSettings';
import { packTileBases } from '../commitWorkers';
import { isLanSignalingUrl, stopLanSignaling, updateLanSignaling } from './lanSignalingBridge';
import { decodeOfflineSignal, encodeOfflineSignal } from './offlineSdpCodec';
import { SHARED_SCENE3D_MAX_CHARS } from '../reference3d/scene3d';
import {
  announceP2PPublicRoom,
  withdrawP2PPublicRoom,
  generateRoomCode,
  isRoomMissing,
  normalizeRoomCode,
  WebSocketSignalingTransport,
  type P2PSignalingTransport,
  type SignalingMessage,
} from './p2pSignalingClient';
import {
  P2PChunkReassembler,
  sendChunkedWithBackpressure,
  isChunkedP2PFrame,
} from './p2pChunker';
import {
  HostAuthoritySequencer,
  vectorPatch,
  MAX_P2P_STAR_MEMBERS,
  P2P_STAR_PROTOCOL_VERSION,
  type P2PCreateLayerRequest,
  type P2PMemberInfo,
  type P2PStarPacket,
  type P2PUpdateLayerRequest,
  type P2PVoicePacket,
  type P2PVoicePresence,
} from './p2pStarProtocol';
import {
  canP2PDeleteLayer,
  canP2PPaintLayer,
  canP2PUpdateLayer,
  resolveP2PLayerAcl,
  type P2PLayerAclAction,
  type P2PLayerCheck,
  type P2PLayerDenyReason,
} from './p2pLayerAcl';

export type P2PRejectedPacket = Extract<P2PStarPacket, { type: 'OP_REJECTED' }>;
export type P2PSharedRoomState =
  | { kind: 'swatches'; swatches: RoomSwatch[] }
  | { kind: 'grid'; grid: CanvasGridConfig }
  | { kind: 'board'; board: RoomReferenceBoardState }
  | { kind: 'scene3d'; scene: unknown };
/** Layer pictures a member may share per minute (the server rooms use the same budget) */
const P2P_CHAT_ATTACHMENTS_PER_MINUTE = 6;

/** A shared 3D scene as it may travel through the room: a plain object of bounded size */
function acceptSharedScene3D(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  try {
    return JSON.stringify(raw).length <= SHARED_SCENE3D_MAX_CHARS ? raw : undefined;
  } catch {
    return undefined;
  }
}

export type P2PRoomRole = 'idle' | 'host' | 'guest';
export type P2PRoomMode = 'signaling' | 'offline';
export type P2PConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'syncing'
  | 'connected'
  | 'reconnecting'
  | 'host_left'
  | 'failed';

export interface P2PRoomSnapshot {
  active: boolean;
  role: P2PRoomRole;
  mode: P2PRoomMode;
  status: P2PConnectionStatus;
  roomCode: string;
  signalingUrl: string;
  localPeerId: string;
  hostPeerId: string | null;
  canvasId: string | null;
  hostSeq: number;
  publicListed: boolean;
  roomTitle: string;
  hasPassword: boolean;
  defaultGuestRole: 'editor' | 'viewer';
  myPermission: 'editor' | 'viewer';
  bannedMembers: Array<{ userId: string; peerId: string; displayName: string; bannedAt: number }>;
  kickedReason: { reason: 'kicked' | 'banned' | 'password_invalid'; message: string; at: number } | null;
  publicTitle: string;
  publicTags: string[];
  members: P2PMemberInfo[];
  maxMembers: number;
  syncProgress: { received: number; total: number } | null;
  reconnectSecondsLeft: number | null;
  natDiagnosis: NatDiagnosisResult | null;
  errorMessage: string | null;
  /** 房主徹底離線後為 true，提示成員端畫布已保留於本機並可一鍵另存 .lumina */
  hostLeftPreservedBanner: boolean;
  bytesSent: number;
  bytesReceived: number;
}

export interface StoredP2PCanvas {
  canvas: CanvasModel;
  layers: LayerModel[];
  tilesByLayer: Map<string, TileData[]>;
  vectorsByLayer?: Map<string, VectorStroke[]>;
}

export type P2PTilePatch = Extract<P2PStarPacket, { type: 'OP_TILE_PATCH' }>;

/** An edit of this painter, ready to store and send */
export interface OwnTilePatch {
  packet: P2PTilePatch;
  /** Host: another painter's edit was merged in, so `packet.tiles` are not the tiles that were passed */
  merged: boolean;
  before?: TileData[];
}

export interface P2PCanvasBridge {
  /** 讀取目前畫布與圖層（房主開房或新成員加入時調用） */
  getCurrentCanvas: () => CanvasModel | null;
  getCurrentLayers: () => LayerModel[];
  /** 匯出指定圖層所有非空瓦片（房主初始同步用） */
  exportLayerVectors?: (layerId: string, canvasId?: string) => Promise<VectorStroke[]>;
  exportLayerTiles: (layerId: string, canvasId?: string) => Promise<TileData[]>;
  /** 成員端收到 WELCOME_MANIFEST 時建立／切換到對應的本機 P2P 畫布並回傳本地 canvasId */
  prepareGuestCanvas: (canvas: CanvasModel, layers: LayerModel[], replacesCanvasId?: string) => Promise<string>;
  /** The whole stored canvas, right after its size changed (the engine may still hold the old one) */
  exportStoredCanvas: (canvasId: string) => Promise<StoredP2PCanvas | null>;
  /** 同步完整圖層清單到 App state + OfflineSessionStore */
  applyRemoteLayersSync: (
    canvasId: string,
    layers: LayerModel[],
    meta: { action: string; affectedLayerId?: string; deletedIds?: string[]; liftedIds?: string[] }
  ) => Promise<void> | void;
  /** 套用遠端瓦片修補（含寫入 OfflineSessionStore 與推進渲染管線） */
  applyRemoteTilePatch: (packet: Extract<P2PStarPacket, { type: 'OP_TILE_PATCH' }>, localCanvasId: string) => void;
  /** 套用初始同步瓦片（寫入 OfflineSessionStore 與推進渲染管線） */
  applyInitialSyncTiles: (localCanvasId: string, layerId: string, tiles: TileData[], vectors?: VectorStroke[]) => void;
  /** One of our own edits got its place in the room's order (or was refused): `tiles` replace what we have */
  confirmTilePatch: (localCanvasId: string, layerId: string, clientOpId: string, seq: number, tiles?: TileData[]) => void;
  /** 收到遠端游標 */
  onRemoteCursor?: (packet: Extract<P2PStarPacket, { type: 'CURSOR' }>) => void;
  /** The host gave the paper another colour */
  onPaperColor?: (localCanvasId: string, color: string) => void;
  /** 收到遠端即時預覽筆畫 */
  onRemotePreviewDab?: (packet: Extract<P2PStarPacket, { type: 'PREVIEW_DAB' }>) => void;
  /** 房主離線時強制將本地畫布落盤，確保防白畫保檔 */
  flushLocalBackup: () => Promise<void>;
}

interface PeerLink {
  admission: 'pending' | 'accepted' | 'rejected';
  peerId: string;
  userId: string;
  displayName: string;
  role: 'host' | 'guest';
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  reassembler: P2PChunkReassembler;
  localCandidateTypes: string[];
  remoteCandidateTypes: string[];
  pendingRemoteIce: RTCIceCandidateInit[];
  remoteDescriptionSet: boolean;
  syncing: boolean;
  queuedDuringSync: P2PStarPacket[];
  /** The canvas changed size while this painter was still receiving it: send it once more */
  sendAgain?: boolean;
  reconnectTimer: ReturnType<typeof setInterval> | null;
  reconnectDeadline: number | null;
  inboundQueue: Promise<void>;
  outboundQueue: Promise<void>;
  signalQueue: Promise<void>;
}

export const P2P_RECONNECT_GRACE_MS = 15_000;
const INITIAL_SYNC_BATCH_TILES = 8;

const EMPTY_SNAPSHOT: P2PRoomSnapshot = {
  active: false,
  role: 'idle',
  mode: 'signaling',
  status: 'idle',
  roomCode: '',
  signalingUrl: '',
  localPeerId: '',
  hostPeerId: null,
  canvasId: null,
  hostSeq: 0,
  publicListed: false,
  roomTitle: '',
  hasPassword: false,
  defaultGuestRole: 'editor',
  myPermission: 'editor',
  bannedMembers: [],
  kickedReason: null,
  publicTitle: '',
  publicTags: [],
  members: [],
  maxMembers: MAX_P2P_STAR_MEMBERS,
  syncProgress: null,
  reconnectSecondsLeft: null,
  natDiagnosis: null,
  errorMessage: null,
  hostLeftPreservedBanner: false,
  bytesSent: 0,
  bytesReceived: 0,
};

function makePeerId(): string {
  return `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Who this device is inside the room. Offline painters all share the id "local-artist", which would make
 * every member look like the same layer owner, so each device gets its own id from its peer id.
 */
export function p2pRoomUserId(userId: string | null | undefined, peerId: string): string {
  if (userId && userId !== 'local-artist') return userId;
  return `local-artist:${peerId.replace(/^peer_/, '')}`;
}

/**
 * 等待 ICE Gathering 完成或達到短上限（供離線壓縮 SDP 模式收集候選位址）
 */
function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2200): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export class P2PStarSession {
  private hostRoomPassword = '';
  private guestRoomPassword?: string;
  private publicLobbyTimer?: ReturnType<typeof setInterval>;
  private listingRevision = 0;
  private listingRequest: Promise<boolean> | null = null;
  private snapshot: P2PRoomSnapshot = { ...EMPTY_SNAPSHOT };
  private listeners = new Set<(snap: P2PRoomSnapshot) => void>();
  private bridge: P2PCanvasBridge | null = null;

  private transport: P2PSignalingTransport | null = null;
  private unsubTransportMsg: (() => void) | null = null;
  private unsubTransportClose: (() => void) | null = null;
  /** Opens the host's signalling socket again; set while a room with a code is open */
  private reopenSignaling: (() => Promise<void>) | null = null;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private reopening = false;
  private reopenTries = 0;

  private authority: HostAuthoritySequencer | null = null;
  /** Goes up when the host changes the canvas size, so strokes drawn on the old size are recognised */
  private canvasEpoch = 0;
  private peers = new Map<string, PeerLink>();
  private nextMessageId = 1;
  private voicePeers = new Map<string, P2PVoicePresence>();
  private voicePacketListeners = new Set<(packet: P2PVoicePacket) => void>();
  private roomTimer: RoomTimerState | null = null;
  private roomPoll: RoomPollState | null = null;
  private roomTimerListeners = new Set<(timer: RoomTimerState | null) => void>();
  private roomPollListeners = new Set<(poll: RoomPollState | null) => void>();
  // v1.6.0 batch 3: chat, shared room state, laser pointer and layer ACL refusals
  private chatListeners = new Set<(message: ChatMessage) => void>();
  private laserListeners = new Set<(packet: LaserPointerPacket) => void>();
  private rejectListeners = new Set<(packet: P2PRejectedPacket) => void>();
  /** Attachments asked for here, and (host) which members wait for one nobody has sent yet */
  private wantedAttachments = new Set<string>();
  private attachmentWaiters = new Map<string, Set<string>>();
  private roomStateListeners = new Set<(state: P2PSharedRoomState) => void>();
  private roomShared: { swatches?: RoomSwatch[]; grid?: CanvasGridConfig; board?: RoomReferenceBoardState; scene3d?: unknown } = {};
  private chatAttachmentLog = new Map<string, number[]>();

  // 客端狀態
  private localCanvasId: string | null = null;
  private hostCanvasId: string | null = null;
  private localUserId = 'local-artist';
  private localDisplayName = 'Painter';
  private syncBusyHandle: CanvasBusyHandle | null = null;
  private guestPendingOutbound: P2PStarPacket[] = [];
  /** Host: merges edits of the same tile by painters who had not seen each other's */
  private readonly tileMerger = new ConcurrentTileMerger();
  /** Host: edits already in the order, by painter and edit id. A painter sends unconfirmed ones again after a reconnect */
  private orderedEdits = new Map<string, number>();
  /** Guest: the host's order at the first sync; null when the host only passes tiles on */
  private guestTileSeq: number | null = null;
  /** Guest: sent, not confirmed yet */
  private unconfirmedPatches = new Map<string, OwnTilePatch>();
  private guestSyncReceivedTiles = 0;
  private guestSyncTotalTiles = 0;
  private pendingOfflineHostPeerId: string | null = null;
  private visibilityListenerBound = false;
  private readonly reconnectGraceMs: number;

  // 客端等待房主回應圖層新增的 Promise Map
  private pendingCreateLayerResolvers = new Map<
    string,
    { resolve: (layer: LayerModel | null) => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(opts?: { reconnectGraceMs?: number }) {
    this.reconnectGraceMs = opts?.reconnectGraceMs ?? P2P_RECONNECT_GRACE_MS;
  }

  public registerBridge(bridge: P2PCanvasBridge | null): void {
    this.bridge = bridge;
  }

  public getSnapshot(): P2PRoomSnapshot {
    return this.snapshot;
  }

  public isActive(): boolean {
    return this.snapshot.active;
  }

  public subscribe(cb: (snap: P2PRoomSnapshot) => void): () => void {
    this.listeners.add(cb);
    cb(this.snapshot);
    return () => this.listeners.delete(cb);
  }

  private emitSnapshot(patch: Partial<P2PRoomSnapshot>): void {
    const previousMembers = this.snapshot.members;
    this.snapshot = {
      ...this.snapshot,
      ...patch,
    };
    if (this.snapshot.role === 'host' && this.snapshot.mode === 'signaling' && isLanSignalingUrl(this.snapshot.signalingUrl)) {
      const onlineCount = this.onlineCount(this.snapshot.members);
      if (patch.roomTitle !== undefined || patch.hasPassword !== undefined) {
        void updateLanSignaling({ onlineCount, title: this.snapshot.roomTitle, hasPassword: this.snapshot.hasPassword });
      } else if (patch.members && onlineCount !== this.onlineCount(previousMembers)) {
        void updateLanSignaling({ onlineCount });
      }
    }
    if (patch.members && this.snapshot.publicListed &&
        (patch.members.length !== previousMembers.length ||
         this.onlineCount(previousMembers) !== this.onlineCount(patch.members))) {
      void this.renewListing();
    }
    for (const cb of this.listeners) {
      cb(this.snapshot);
    }
  }

  private ensureVisibilityHook(): void {
    if (this.visibilityListenerBound || typeof document === 'undefined') return;
    this.visibilityListenerBound = true;
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private removeVisibilityHook(): void {
    if (!this.visibilityListenerBound || typeof document === 'undefined') return;
    this.visibilityListenerBound = false;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private handleVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (!this.snapshot.active) return;
    this.scheduleSignalingReopen(true);
    // 手機切回前景時，立即對中斷的 Peer 發起 ICE Restart（Phase 2.5.4）
    for (const link of this.peers.values()) {
      const iceState = link.pc.iceConnectionState;
      const connState = link.pc.connectionState;
      if (iceState === 'disconnected' || iceState === 'failed' || connState === 'disconnected' || connState === 'failed') {
        if (this.snapshot.role === 'host') {
          void this.triggerHostIceRestart(link);
        }
      }
    }
  };

  /**
   * 房主建立 P2P 房間（支援 Track A 輕量信令 6 位房間碼，或 Track B 零伺服器離線保底模式）
   */
  private onlineCount(members: P2PMemberInfo[]): number {
    return members.filter(member => member.connected).length;
  }

  private stopPublicLobbyTimer(): void {
    ++this.listingRevision;
    clearInterval(this.publicLobbyTimer);
    this.publicLobbyTimer = undefined;
  }

  // Serialize changes so an older count cannot overwrite a newer one.
  private async queueListingRequest(send: () => Promise<boolean>): Promise<boolean> {
    const request = (this.listingRequest ? this.listingRequest.then(send) : send()).catch(() => false);
    this.listingRequest = request;
    try { return await request; }
    finally { if (this.listingRequest === request) this.listingRequest = null; }
  }

  private renewListing(): Promise<boolean> {
    const revision = this.listingRevision;
    return this.queueListingRequest(async () => {
      if (revision !== this.listingRevision || !this.authority) return false;
      const { signalingUrl, roomCode, localPeerId, roomTitle, publicTags, members, maxMembers } = this.snapshot;
      const { width, height, title } = this.authority.getCanvas();
      const ok = await announceP2PPublicRoom(signalingUrl, {
        roomCode, hostPeerId: localPeerId, hostName: this.localDisplayName,
        title: roomTitle || title, tags: publicTags, onlineCount: this.onlineCount(members),
        maxMembers, width, height, defaultGuestRole: this.snapshot.defaultGuestRole, hasPassword: Boolean(this.hostRoomPassword), requireApproval: false,
      });
      return ok && revision === this.listingRevision;
    });
  }

  public async setPublicListing(enabled: boolean, meta?: { title?: string; tags?: string[] }): Promise<boolean> {
    const { active, role, mode, roomCode, localPeerId, signalingUrl, publicListed } = this.snapshot;
    if (!active || role !== 'host' || mode !== 'signaling' || !roomCode || !localPeerId || !signalingUrl || isLanSignalingUrl(signalingUrl)) return false;

    this.stopPublicLobbyTimer();
    if (!enabled) {
      this.emitSnapshot({ publicListed: false });
      await this.queueListingRequest(() => withdrawP2PPublicRoom(signalingUrl, roomCode, localPeerId));
      return true;
    }

    const publicTitle = meta?.title?.trim() || this.snapshot.roomTitle || this.authority?.getCanvas().title || roomCode;
    const publicTags = (meta?.tags ?? this.snapshot.publicTags).slice(0, 5);
    this.emitSnapshot({ publicListed: false, publicTitle, roomTitle: publicTitle, publicTags });
    const revision = this.listingRevision;
    const count = this.onlineCount(this.snapshot.members);
    const ok = await this.renewListing();
    if (revision !== this.listingRevision) return false;
    if (!ok) {
      if (publicListed) void this.queueListingRequest(() => withdrawP2PPublicRoom(signalingUrl, roomCode, localPeerId));
      return false;
    }
    this.publicLobbyTimer = setInterval(() => void this.renewListing(), 45_000);
    this.emitSnapshot({ publicListed: true });
    if (count !== this.onlineCount(this.snapshot.members)) void this.renewListing();
    return true;
  }

  public async updateHostRoomSettings(patch: {
    roomTitle?: string;
    roomPassword?: string | null;
    defaultGuestRole?: 'editor' | 'viewer';
    publicTags?: string[];
  }): Promise<void> {
    if (this.snapshot.role !== 'host' || !this.authority) return;
    if (patch.roomPassword !== undefined) this.hostRoomPassword = patch.roomPassword ?? '';
    const roomTitle = patch.roomTitle === undefined ? this.snapshot.roomTitle
      : patch.roomTitle.trim() || this.authority.getCanvas().title;
    this.emitSnapshot({
      roomTitle, publicTitle: roomTitle, hasPassword: Boolean(this.hostRoomPassword),
      defaultGuestRole: patch.defaultGuestRole ?? this.snapshot.defaultGuestRole,
      publicTags: patch.publicTags?.slice(0, 5) ?? this.snapshot.publicTags,
    });
    if (this.snapshot.publicListed) await this.renewListing();
  }

  public setMemberPermission(peerId: string, permission: 'editor' | 'viewer'): void {
    if (this.snapshot.role !== 'host' || !this.authority?.setMemberPermission(peerId, permission)) return;
    const members = this.authority.getMembers();
    const member = members.find(m => m.peerId === peerId)!;
    this.emitSnapshot({ members });
    this.broadcastFromHost({ type: 'MEMBER_PERMISSION_UPDATE', peerId, userId: member.userId, permission, members });
  }

  private async dismissGuest(link: PeerLink, reason: NonNullable<P2PRoomSnapshot['kickedReason']>['reason']): Promise<void> {
    link.admission = 'rejected';
    const message = reason === 'banned' ? '你已被房主封鎖' : reason === 'kicked' ? '你已被房主移出房間' : '房間密碼錯誤';
    const sent = this.sendPacketToLink(link, { type: 'HOST_KICKED', reason, message }).catch(() => {});
    // Bound the wait even if an earlier canvas transfer is stalled.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([sent, new Promise(resolve => { timeout = setTimeout(resolve, 500); })]);
    clearTimeout(timeout);
    await new Promise(resolve => setTimeout(resolve, 100));
    if (this.peers.get(link.peerId) === link) this.removeGuestFromHost(link.peerId);
  }

  public async kickMember(peerId: string, ban = false): Promise<void> {
    if (this.snapshot.role !== 'host' || !this.authority) return;
    const member = this.authority.getMembers().find(m => m.peerId === peerId && m.role === 'guest');
    if (!member) return;
    const link = this.peers.get(peerId);
    if (ban) {
      const { userId, displayName } = member;
      this.emitSnapshot({ bannedMembers: [...this.snapshot.bannedMembers, { userId, peerId, displayName, bannedAt: Date.now() }] });
    }
    if (link) await this.dismissGuest(link, ban ? 'banned' : 'kicked');
    else this.removeGuestFromHost(peerId);
  }

  public unbanMember(userId: string): void {
    if (this.snapshot.role === 'host') {
      this.emitSnapshot({ bannedMembers: this.snapshot.bannedMembers.filter(m => m.userId !== userId) });
    }
  }

  public clearKickedReason(): void {
    this.emitSnapshot({ kickedReason: null });
  }

  private ownPermission(members: P2PMemberInfo[]): 'editor' | 'viewer' {
    const me = members.find(m => m.peerId === this.snapshot.localPeerId)
      ?? members.find(m => m.role === 'guest' && m.userId === this.localUserId);
    return me?.permission ?? 'editor';
  }

  public async createHostRoom(params: {
    roomTitle?: string;
    roomPassword?: string;
    defaultGuestRole?: 'editor' | 'viewer';
    publicListing?: { enabled: boolean; title?: string; tags?: string[] };
    userId: string;
    displayName: string;
    mode: P2PRoomMode;
    signalingUrl?: string;
    customTransport?: P2PSignalingTransport;
    roomCode?: string;
    initialCanvas?: CanvasModel;
    initialLayers?: LayerModel[];
  }): Promise<{ roomCode: string }> {
    const bridge = this.bridge;
    const canvas = params.initialCanvas ?? bridge?.getCurrentCanvas() ?? null;
    const layers = params.initialLayers ?? bridge?.getCurrentLayers() ?? [];
    if (!bridge || !canvas) {
      throw new Error('請先開啟一張畫布再建立 P2P 房間');
    }

    await this.leaveRoom({ notifyPeers: false, preserveBanner: false });

    const roomCode = params.roomCode ? normalizeRoomCode(params.roomCode) : generateRoomCode();
    const localPeerId = makePeerId();
    const sigUrl = getEffectiveSignalingUrl(params.signalingUrl);

    this.localUserId = p2pRoomUserId(params.userId, localPeerId);
    this.localDisplayName = params.displayName || 'Host';
    this.localCanvasId = canvas.id;
    this.hostRoomPassword = params.roomPassword ?? '';
    this.hostCanvasId = canvas.id;
    this.tileMerger.clear();
    this.orderedEdits.clear();

    this.authority = new HostAuthoritySequencer({
      canvas,
      layers,
      hostPeerId: localPeerId,
      hostUserId: this.localUserId,
      hostDisplayName: this.localDisplayName,
      maxMembers: MAX_P2P_STAR_MEMBERS,
    });

    this.emitSnapshot({
      active: true,
      role: 'host',
      mode: params.mode,
      status: 'connected',
      roomCode,
      signalingUrl: sigUrl,
      localPeerId,
      hostPeerId: localPeerId,
      roomTitle: params.roomTitle?.trim() || params.publicListing?.title?.trim() || canvas.title,
      hasPassword: Boolean(this.hostRoomPassword),
      defaultGuestRole: params.defaultGuestRole ?? 'editor',
      publicTags: (params.publicListing?.tags ?? []).slice(0, 5),
      canvasId: canvas.id,
      hostSeq: 0,
      members: this.authority.getMembers(),
      syncProgress: null,
      reconnectSecondsLeft: null,
      natDiagnosis: null,
      errorMessage: null,
      hostLeftPreservedBanner: false,
      bytesSent: 0,
      bytesReceived: 0,
    });

    this.ensureVisibilityHook();

    if (params.mode === 'signaling') {
      const transport = params.customTransport ?? new WebSocketSignalingTransport(sigUrl);
      this.bindSignalingTransport(transport);
      const open = () => transport.connect({
        roomCode,
        peerId: localPeerId,
        role: 'host',
        displayName: this.localDisplayName,
      });
      try {
        await open();
        if (!isLanSignalingUrl(sigUrl)) setPrefersInviteCode(false);
        if (this.transport === transport) {
          this.reopenSignaling = open;
          if (params.publicListing?.enabled) {
            void this.setPublicListing(true, {
              title: this.snapshot.roomTitle, tags: params.publicListing.tags ?? [],
            });
          }
        }
      } catch (err) {
        await this.reportSignalingFailure(transport, sigUrl, 'host', err);
        throw err;
      }
    }

    return { roomCode };
  }

  /**
   * 房主於零伺服器離線保底模式：為下一位朋友產生壓縮 SDP 邀請碼（LD1O:...）
   */
  public async createOfflineOfferForGuest(guestLabel = 'Friend'): Promise<{
    offerCode: string;
    guestPeerId: string;
  }> {
    if (!this.snapshot.active || this.snapshot.role !== 'host' || !this.authority) {
      throw new Error('請先以房主身分建立 P2P 房間');
    }
    if (this.authority.getMembers().length >= this.snapshot.maxMembers) {
      throw new Error('房間人數已達上限（最多 6 人）');
    }

    const guestPeerId = makePeerId();
    const link = this.createPeerLink(guestPeerId, guestPeerId, guestLabel, 'guest', true);
    this.pendingOfflineHostPeerId = guestPeerId;

    const offer = await link.pc.createOffer();
    await link.pc.setLocalDescription(offer);
    await waitForIceGathering(link.pc, 2200);

    const sdp = link.pc.localDescription?.sdp || offer.sdp || '';
    const offerCode = encodeOfflineSignal({
      kind: 'offer',
      roomCode: this.snapshot.roomCode,
      peerId: this.snapshot.localPeerId,
      displayName: this.localDisplayName,
      sdp,
      createdAt: Date.now(),
    });

    return { offerCode, guestPeerId };
  }

  /**
   * 房主貼上成員回傳的離線應答碼（LD1A:...）完成直連
   */
  public async acceptOfflineAnswer(answerCode: string, targetGuestPeerId?: string): Promise<void> {
    if (!this.snapshot.active || this.snapshot.role !== 'host') {
      throw new Error('目前非房主模式');
    }
    const decoded = decodeOfflineSignal(answerCode, 'answer');
    const peerId = targetGuestPeerId || this.pendingOfflineHostPeerId;
    if (!peerId) {
      throw new Error('尚未產生對應的離線邀請碼');
    }
    const link = this.peers.get(peerId);
    if (!link) {
      throw new Error('找不到待配對的邀請連線');
    }

    link.displayName = decoded.displayName || link.displayName;
    await link.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: decoded.sdp }));
    link.remoteDescriptionSet = true;
    if (decoded.candidates) {
      for (const c of decoded.candidates) {
        const typ = extractIceCandidateType(c.candidate);
        if (typ) link.remoteCandidateTypes.push(typ);
        await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
      }
    }
    this.pendingOfflineHostPeerId = null;
  }

  /**
   * 成員透過 6 位房間碼（Track A 輕量信令）加入 P2P 房間
   */
  public async joinRoomByCode(params: {
    roomPassword?: string;
    roomCode: string;
    userId: string;
    displayName: string;
    signalingUrl?: string;
    customTransport?: P2PSignalingTransport;
  }): Promise<void> {
    if (!this.bridge) {
      throw new Error('畫布橋接尚未就緒');
    }
    const roomCode = normalizeRoomCode(params.roomCode);
    if (roomCode.length !== 6) {
      throw new Error('請輸入 6 位房間碼');
    }

    await this.leaveRoom({ notifyPeers: false, preserveBanner: false });

    const localPeerId = makePeerId();
    const sigUrl = getEffectiveSignalingUrl(params.signalingUrl);

    this.localUserId = p2pRoomUserId(params.userId, localPeerId);
    this.guestRoomPassword = params.roomPassword;
    this.localDisplayName = params.displayName || 'Guest';

    this.emitSnapshot({
      active: true,
      role: 'guest',
      mode: 'signaling',
      status: 'connecting',
      roomCode,
      signalingUrl: sigUrl,
      localPeerId,
      hostPeerId: null,
      canvasId: null,
      hostSeq: 0,
      members: [],
      syncProgress: null,
      reconnectSecondsLeft: null,
      natDiagnosis: null,
      errorMessage: null,
      hostLeftPreservedBanner: false,
      bytesSent: 0,
      bytesReceived: 0,
    });

    this.ensureVisibilityHook();

    const transport = params.customTransport ?? new WebSocketSignalingTransport(sigUrl);
    this.bindSignalingTransport(transport);

    try {
      await transport.connect({
        roomCode,
        peerId: localPeerId,
        role: 'guest',
        displayName: this.localDisplayName,
      });
      if (!isLanSignalingUrl(sigUrl)) setPrefersInviteCode(false);
    } catch (err) {
      await this.reportSignalingFailure(transport, sigUrl, 'guest', err);
      throw err;
    }
  }

  /**
   * 成員透過離線邀請碼（LD1O:...）加入房主房間，並產生回傳給房主的應答碼（LD1A:...）
   */
  public async joinOfflineByOffer(params: {
    roomPassword?: string;
    offerCode: string;
    userId: string;
    displayName: string;
  }): Promise<{ answerCode: string; roomCode: string }> {
    if (!this.bridge) {
      throw new Error('畫布橋接尚未就緒');
    }
    const decoded = decodeOfflineSignal(params.offerCode, 'offer');

    await this.leaveRoom({ notifyPeers: false, preserveBanner: false });

    const localPeerId = makePeerId();
    this.localUserId = p2pRoomUserId(params.userId, localPeerId);
    this.guestRoomPassword = params.roomPassword;
    this.localDisplayName = params.displayName || 'Guest';

    this.emitSnapshot({
      active: true,
      role: 'guest',
      mode: 'offline',
      status: 'connecting',
      roomCode: decoded.roomCode,
      signalingUrl: '',
      localPeerId,
      hostPeerId: decoded.peerId,
      canvasId: null,
      hostSeq: 0,
      members: [],
      syncProgress: null,
      reconnectSecondsLeft: null,
      natDiagnosis: null,
      errorMessage: null,
      hostLeftPreservedBanner: false,
      bytesSent: 0,
      bytesReceived: 0,
    });

    this.ensureVisibilityHook();

    const link = this.createPeerLink(
      decoded.peerId,
      decoded.peerId,
      decoded.displayName || 'Host',
      'host',
      false
    );

    await link.pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: decoded.sdp }));
    link.remoteDescriptionSet = true;
    if (decoded.candidates) {
      for (const c of decoded.candidates) {
        const typ = extractIceCandidateType(c.candidate);
        if (typ) link.remoteCandidateTypes.push(typ);
        await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
      }
    }

    const answer = await link.pc.createAnswer();
    await link.pc.setLocalDescription(answer);
    await waitForIceGathering(link.pc, 2200);

    const answerSdp = link.pc.localDescription?.sdp || answer.sdp || '';
    const answerCode = encodeOfflineSignal({
      kind: 'answer',
      roomCode: decoded.roomCode,
      peerId: localPeerId,
      displayName: this.localDisplayName,
      sdp: answerSdp,
      createdAt: Date.now(),
    });

    return { answerCode, roomCode: decoded.roomCode };
  }

  /**
   * 關閉防白畫保檔提示條
   */
  public dismissHostLeftBanner(): void {
    this.emitSnapshot({ hostLeftPreservedBanner: false });
  }

  /**
   * 離開或結束目前 P2P 房間
   */
  public async leaveRoom(opts?: { notifyPeers?: boolean; preserveBanner?: boolean }): Promise<void> {
    this.stopPublicLobbyTimer();
    const { role, publicListed, roomCode, localPeerId, signalingUrl } = this.snapshot;
    if (role === 'host' && (publicListed || this.listingRequest) && roomCode && localPeerId && signalingUrl) {
      this.emitSnapshot({ publicListed: false });
      const withdraw = () => withdrawP2PPublicRoom(signalingUrl, roomCode, localPeerId);
      // A pending announcement must not republish a closed room.
      if (this.listingRequest) void this.listingRequest.then(withdraw);
      else void withdraw();
      this.listingRequest = null;
    }
    const notifyPeers = opts?.notifyPeers !== false;

    if (notifyPeers && this.snapshot.active && this.snapshot.role === 'host') {
      const leavingPacket: P2PStarPacket = {
        type: 'HOST_LEAVING',
        reason: 'closed',
        hostSeq: this.authority?.getSeq() ?? this.snapshot.hostSeq,
      };
      await Promise.all(
        Array.from(this.peers.values()).map((link) => this.sendPacketToLink(link, leavingPacket).catch(() => {}))
      );
    }

    this.releaseSyncBusyLock();
    this.removeVisibilityHook();

    for (const entry of this.pendingCreateLayerResolvers.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pendingCreateLayerResolvers.clear();

    for (const link of this.peers.values()) {
      this.cleanupPeerLink(link);
    }
    this.peers.clear();
    this.wantedAttachments.clear();
    this.attachmentWaiters.clear();

    this.unsubTransportMsg?.();
    this.unsubTransportMsg = null;
    this.unsubTransportClose?.();
    this.unsubTransportClose = null;
    this.reopenSignaling = null;
    this.reopenTries = 0;
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
    this.transport?.close();
    this.transport = null;
    if (role === 'host' && this.snapshot.mode === 'signaling' && isLanSignalingUrl(signalingUrl)) {
      await stopLanSignaling();
    }

    this.hostRoomPassword = '';
    this.guestRoomPassword = undefined;
    this.authority = null;
    this.voicePeers.clear();
    this.roomTimer = null;
    this.roomShared = {};
    this.chatAttachmentLog.clear();
    this.roomPoll = null;
    this.dispatchRoomTimerState(null);
    this.dispatchRoomPollState(null);
    this.localCanvasId = null;
    this.hostCanvasId = null;
    this.guestPendingOutbound = [];
    this.tileMerger.clear();
    this.orderedEdits.clear();
    this.guestTileSeq = null;
    this.unconfirmedPatches.clear();
    this.pendingOfflineHostPeerId = null;

    const keepBanner = Boolean(opts?.preserveBanner);
    this.emitSnapshot({
      ...EMPTY_SNAPSHOT,
      status: keepBanner ? 'host_left' : 'idle',
      hostLeftPreservedBanner: keepBanner,
    });
  }

  // ==================== 繪圖與圖層同步 API ====================

  /**
   * Edits of the same tile are merged and confirmed in this room. `room` changes with every room, `baseSeq` is the
   * place in the order that the canvas had when we got it. Null outside a room, or when the host's version only
   * passes tiles on.
   */
  public getTileOrder(): { room: string; baseSeq: number } | null {
    if (!this.snapshot.active) return null;
    const baseSeq = this.snapshot.role === 'host' ? 0 : this.guestTileSeq;
    return baseSeq === null ? null : { room: this.snapshot.localPeerId, baseSeq };
  }

  /**
   * 發送本地筆畫／橡皮擦／局部修改瓦片。先取得順序（房主會在此合併他人剛畫的內容），存檔後再以 sendTilePatch 送出
   */
  public orderTilePatch(params: {
    canvasId: string;
    layerId: string;
    tiles: TileData[];
    vectorAdded?: VectorStroke[];
    vectorRemovedIds?: string[];
    /** The same tiles before the edit */
    before?: TileData[];
    isUndo?: boolean;
    actionDesc?: string;
    clientOpId?: string;
    baseSeq?: number;
    layerType?: LayerModel['layerType'];
    samplePoints?: Array<{ x: number; y: number; pressure?: number }>;
    size?: number;
  }): OwnTilePatch | null {
    if (!this.snapshot.active || this.snapshot.myPermission === 'viewer' ||
        (!params.tiles.length && !params.vectorAdded?.length && !params.vectorRemovedIds?.length)) return null;
    const { before, ...edit } = params;
    const packet: P2PTilePatch = {
      ...edit,
      type: 'OP_TILE_PATCH',
      seq: 0,
      canvasId: this.hostCanvasId ?? params.canvasId,
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
      senderName: this.localDisplayName,
      timestamp: Date.now(),
    };

    if (this.snapshot.role === 'host' && this.authority) {
      const sequenced = this.authority.assignTilePatchSeq(packet);
      const old = new Map(before?.map((tile) => [`${tile.col}_${tile.row}`, tile]));
      const { tiles, merged } = this.tileMerger.order({
        layerId: params.layerId,
        sender: this.snapshot.localPeerId,
        baseSeq: params.baseSeq ?? 0,
        seq: sequenced.seq,
        tiles: params.tiles,
        baseOf: (tile) => {
          const own = old.get(`${tile.col}_${tile.row}`);
          return own ? tileToRgba(own) : null;
        },
        isUndo: params.isUndo,
      });
      return { packet: { ...sequenced, tiles }, merged };
    }

    if (this.snapshot.role === 'guest') {
      // Finished on a copy that a resized canvas has replaced
      if (this.localCanvasId && params.canvasId !== this.localCanvasId) return null;
      return {
        packet: { ...packet, epoch: this.canvasEpoch, ...(this.guestTileSeq !== null ? { ordered: true } : null) },
        merged: false,
        before,
      };
    }
    return null;
  }

  public sendTilePatch(patch: OwnTilePatch): void {
    if (this.snapshot.myPermission === 'viewer') return;
    const { packet } = patch;
    if (this.snapshot.role === 'host') {
      this.emitSnapshot({ hostSeq: packet.seq });
      this.broadcastFromHost(packet);
    } else if (packet.ordered && packet.clientOpId) {
      this.unconfirmedPatches.set(packet.clientOpId, patch);
      this.sendUnconfirmedPatch(patch);
    } else {
      this.sendFromGuestToHost(packet);
    }
  }

  private sendUnconfirmedPatch(patch: OwnTilePatch): void {
    const link = this.hostLink();
    // Still in unconfirmedPatches when the connection comes back
    if (link?.dc?.readyState === 'open') void this.sendPacketToLink(link, () => this.withTileBases(patch)).catch(() => {});
  }

  private async withTileBases(patch: OwnTilePatch): Promise<P2PTilePatch> {
    if (!patch.before) return patch.packet;
    patch.packet.bases = await packTileBases(patch.before, patch.packet.tiles);
    patch.before = undefined;
    return patch.packet;
  }

  /**
   * 房主或成員建立圖層（皆經房主權威定序並廣播）
   */
  public async requestCreateLayer(req: Omit<P2PCreateLayerRequest, 'requestId'>): Promise<LayerModel | null> {
    if (!this.snapshot.active) return null;
    if (this.snapshot.myPermission === 'viewer') return null;
    const requestId = `lreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const fullReq: P2PCreateLayerRequest = { ...req, requestId };

    if (this.snapshot.role === 'host' && this.authority) {
      const { created, syncPacket } = this.authority.applyCreateLayer(
        this.localUserId,
        this.localDisplayName,
        fullReq
      );
      this.emitSnapshot({ hostSeq: syncPacket.seq });
      if (this.localCanvasId && this.bridge) {
        await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, {
          action: 'add',
          affectedLayerId: created.id,
        });
      }
      this.broadcastFromHost(syncPacket);
      return created;
    }

    if (this.snapshot.role === 'guest') {
      return new Promise<LayerModel | null>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingCreateLayerResolvers.delete(requestId);
          resolve(null);
        }, 10_000);
        this.pendingCreateLayerResolvers.set(requestId, { resolve, timer });
        this.sendFromGuestToHost({
          type: 'OP_LAYER_ADD_REQ',
          senderPeerId: this.snapshot.localPeerId,
          senderUserId: this.localUserId,
          request: fullReq,
        });
      });
    }

    return null;
  }

  /**
   * 房主或成員刪除圖層（經房主權威驗證並廣播）
   */
  public async requestDeleteLayer(
    layerId: string,
    opts?: { keepContents?: boolean }
  ): Promise<{ deleted: string[]; lifted: string[] } | false> {
    if (!this.snapshot.active || this.snapshot.myPermission === 'viewer') return false;

    if (this.snapshot.role === 'host' && this.authority) {
      const res = this.authority.applyDeleteLayer(
        this.localUserId,
        this.localDisplayName,
        layerId,
        opts?.keepContents
      );
      if (!res) return false;
      this.emitSnapshot({ hostSeq: res.syncPacket.seq });
      if (this.localCanvasId && this.bridge) {
        await this.bridge.applyRemoteLayersSync(this.localCanvasId, res.syncPacket.layers, {
          action: 'delete',
          affectedLayerId: layerId,
          deletedIds: res.deletedIds,
          liftedIds: res.liftedIds,
        });
      }
      this.broadcastFromHost(res.syncPacket);
      return { deleted: res.deletedIds, lifted: res.liftedIds };
    }

    if (this.snapshot.role === 'guest') {
      this.sendFromGuestToHost({
        type: 'OP_LAYER_DELETE_REQ',
        senderPeerId: this.snapshot.localPeerId,
        senderUserId: this.localUserId,
        layerId,
        keepContents: opts?.keepContents,
      });
      return { deleted: [layerId], lifted: [] };
    }

    return false;
  }

  /**
   * 同步圖層屬性更新（可見度、不透明度、名稱、混合模式等）
   */
  public async requestUpdateLayer(req: P2PUpdateLayerRequest): Promise<void> {
    if (this.snapshot.myPermission === 'viewer') return;
    if (!this.snapshot.active) return;

    if (this.snapshot.role === 'host' && this.authority) {
      const syncPacket = this.authority.applyUpdateLayer(this.localUserId, this.localDisplayName, req);
      if (!syncPacket) return;
      this.emitSnapshot({ hostSeq: syncPacket.seq });
      if (this.localCanvasId && this.bridge) {
        await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, {
          action: 'update',
          affectedLayerId: req.layerId,
        });
      }
      this.broadcastFromHost(syncPacket);
      return;
    }

    if (this.snapshot.role === 'guest') {
      this.sendFromGuestToHost({
        type: 'OP_LAYER_UPDATE_REQ',
        senderPeerId: this.snapshot.localPeerId,
        senderUserId: this.localUserId,
        request: req,
      });
    }
  }

  /** Host: the paper of canvas `canvasId` has another colour. As in a server room, only the host decides it. */
  public setPaperColor(canvasId: string, color: string): void {
    if (!this.snapshot.active || this.snapshot.role !== 'host' || !this.authority || canvasId !== this.localCanvasId) return;
    this.authority.setCanvas({ ...this.authority.getCanvas(), bgColor: color });
    this.broadcastFromHost({ type: 'PAPER_COLOR', color });
  }

  /** The new order of the layers, bottom to top */
  public async requestReorderLayers(layerIds: string[]): Promise<void> {
    if (this.snapshot.myPermission === 'viewer') return;
    if (!this.snapshot.active) return;
    if (this.snapshot.role === 'host' && this.authority) {
      const syncPacket = this.authority.applyReorderLayers(this.localUserId, this.localDisplayName, layerIds);
      this.emitSnapshot({ hostSeq: syncPacket.seq });
      if (this.localCanvasId && this.bridge) await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, { action: 'reorder' });
      this.broadcastFromHost(syncPacket);
      return;
    }
    if (this.snapshot.role === 'guest') {
      this.sendFromGuestToHost({ type: 'OP_LAYER_REORDER_REQ', senderPeerId: this.snapshot.localPeerId, senderUserId: this.localUserId, layerIds });
    }
  }

  public sendCursor(x: number, y: number, isDrawing: boolean, brushSize: number, shotId?: string | null): void {
    if (!this.snapshot.active || this.snapshot.status !== 'connected') return;
    const packet: Extract<P2PStarPacket, { type: 'CURSOR' }> = {
      type: 'CURSOR',
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
      displayName: this.localDisplayName,
      x,
      y,
      isDrawing,
      brushSize,
      ...(shotId ? { shotId } : {}),
    };
    if (this.snapshot.role === 'host') {
      this.broadcastFromHost(packet);
    } else if (this.snapshot.role === 'guest') {
      this.sendFromGuestToHost(packet, false);
    }
  }

  public sendPreviewDab(params: {
    layerId: string;
    dabs: Array<{ x: number; y: number; pressure: number }>;
    color: string;
    brushSize: number;
    opacity?: number;
    isEraser?: boolean;
    quickShapePreviewId?: number;
  }): void {
    if (!this.snapshot.active || this.snapshot.status !== 'connected') return;
    const packet: Extract<P2PStarPacket, { type: 'PREVIEW_DAB' }> = {
      type: 'PREVIEW_DAB',
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
      displayName: this.localDisplayName,
      ...params,
    };
    if (this.snapshot.role === 'host') {
      this.broadcastFromHost(packet);
    } else if (this.snapshot.role === 'guest') {
      this.sendFromGuestToHost(packet, false);
    }
  }

  // ==================== 信令與 WebRTC Peer 管理 ====================

  private bindSignalingTransport(transport: P2PSignalingTransport): void {
    this.transport = transport;
    this.unsubTransportMsg = transport.onMessage((msg) => {
      void this.handleSignalingMessage(msg);
    });
    this.unsubTransportClose = transport.onClose(() => {
      // DataChannel 已建立後，信令關閉不會中斷繪圖；僅於尚未連線時標記錯誤
      if (this.snapshot.active && this.snapshot.status === 'connecting') {
        this.emitSnapshot({
          status: 'failed',
          errorMessage: '信令連線中斷，無法完成房間握手',
        });
      }
      this.scheduleSignalingReopen();
    });
  }

  /**
   * The room code only works while the host's socket is open, and phones drop it as soon as the host switches to a
   * chat app to send the code. Painters already in the room are not affected; this keeps the door open for new ones.
   */
  private scheduleSignalingReopen(now = false): void {
    const open = this.reopenSignaling;
    const transport = this.transport;
    if (!open || !transport || transport.isConnected() || this.reopening) return;
    if (this.reopenTimer) {
      if (!now) return;
      clearTimeout(this.reopenTimer);
    }
    const wait = now ? 0 : [1_000, 3_000, 10_000, 30_000][Math.min(this.reopenTries, 3)];
    this.reopenTimer = setTimeout(async () => {
      this.reopenTimer = null;
      if (this.transport !== transport || transport.isConnected()) return;
      this.reopening = true;
      this.reopenTries += 1;
      let ok = false;
      try {
        await open();
        ok = true;
      } catch {
        // tried again below
      } finally {
        this.reopening = false;
      }
      if (this.transport !== transport) {
        // The room was closed meanwhile. Its transport must not keep the code alive
        transport.close();
      } else if (ok) this.reopenTries = 0;
      if (this.transport === transport && !transport.isConnected()) this.scheduleSignalingReopen();
    }, wait);
  }

  private async reportSignalingFailure(
    transport: P2PSignalingTransport,
    signalingUrl: string,
    role: 'host' | 'guest',
    error: unknown
  ): Promise<void> {
    const roomMissing = await isRoomMissing(signalingUrl, role, error);
    if (this.transport !== transport) return; // left, or another room, while asking
    if (!isLanSignalingUrl(signalingUrl)) setPrefersInviteCode(!roomMissing);
    this.emitSnapshot({
      status: 'failed',
      errorMessage: (error as Error)?.message || 'Failed to connect signaling server',
      natDiagnosis: diagnoseNatFailure({
        iceConnectionState: 'failed',
        localCandidateTypes: [],
        remoteCandidateTypes: [],
        hasTurnConfigured: getP2PNetworkSettings().turnServers.length > 0,
        signalingFailed: true,
        roomMissing,
      }),
    });
  }

  private async handleSignalingMessage(msg: SignalingMessage): Promise<void> {
    if (!this.snapshot.active) return;

    if (msg.type === 'room_error') {
      this.emitSnapshot({
        status: 'failed',
        errorMessage: msg.message,
      });
      return;
    }

    if (msg.type === 'peer_joined') {
      if (msg.peerId === this.snapshot.localPeerId) return;

      // 星狀拓撲：僅由房主與每位客端建立單條連線
      if (this.snapshot.role === 'host' && msg.role === 'guest' && this.authority) {
        if (this.peers.has(msg.peerId)) return;
        if (this.authority.getMembers().length >= this.snapshot.maxMembers) return;

        const link = this.createPeerLink(msg.peerId, msg.peerId, msg.displayName, 'guest', true);
        const offer = await link.pc.createOffer();
        await link.pc.setLocalDescription(offer);
        this.transport?.send({
          type: 'signal',
          roomCode: this.snapshot.roomCode,
          fromPeerId: this.snapshot.localPeerId,
          toPeerId: msg.peerId,
          sdp: link.pc.localDescription?.toJSON?.() ?? offer,
        });
      } else if (this.snapshot.role === 'guest' && msg.role === 'host') {
        this.emitSnapshot({ hostPeerId: msg.peerId });
      }
      return;
    }

    if (msg.type === 'peer_left') {
      if (this.snapshot.role === 'host') {
        const link = this.peers.get(msg.peerId);
        if (link && link.dc?.readyState !== 'open') {
          this.removeGuestFromHost(msg.peerId);
        }
      }
      return;
    }

    if (msg.type === 'signal') {
      if (msg.toPeerId !== this.snapshot.localPeerId) return;
      await this.handleIncomingWebRtcSignal(msg.fromPeerId, msg);
    }
  }

  private createPeerLink(
    peerId: string,
    userId: string,
    displayName: string,
    role: 'host' | 'guest',
    shouldCreateDataChannel: boolean
  ): PeerLink {
    const settings = getP2PNetworkSettings();
    const pc = new RTCPeerConnection(buildRtcConfiguration(settings));
    const link: PeerLink = {
      admission: role === 'host' ? 'accepted' : 'pending',
      peerId,
      userId,
      displayName,
      role,
      pc,
      dc: null,
      reassembler: new P2PChunkReassembler(),
      localCandidateTypes: [],
      remoteCandidateTypes: [],
      pendingRemoteIce: [],
      remoteDescriptionSet: false,
      syncing: false,
      queuedDuringSync: [],
      reconnectTimer: null,
      reconnectDeadline: null,
      inboundQueue: Promise.resolve(),
      outboundQueue: Promise.resolve(),
      signalQueue: Promise.resolve(),
    };

    this.peers.set(peerId, link);

    // Trickle ICE（Phase 2.5.4）：每收集一個候選位址立即透過輕量信令送出
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const typ = extractIceCandidateType(event.candidate.candidate);
      if (typ) link.localCandidateTypes.push(typ);

      if (this.snapshot.mode === 'signaling' && settings.trickleIce && this.transport?.isConnected()) {
        this.transport.send({
          type: 'signal',
          roomCode: this.snapshot.roomCode,
          fromPeerId: this.snapshot.localPeerId,
          toPeerId: peerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.handleIceStateChange(link);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.handleIceStateChange(link);
      }
    };

    if (shouldCreateDataChannel) {
      const dc = pc.createDataChannel('lumina-p2p-star', { ordered: true });
      this.bindDataChannel(link, dc);
    } else {
      pc.ondatachannel = (event) => {
        this.bindDataChannel(link, event.channel);
      };
    }

    return link;
  }

  private bindDataChannel(link: PeerLink, dc: RTCDataChannel): void {
    // A replacement guest channel must complete HELLO before receiving canvas data.
    if (link.role === 'guest' && link.admission === 'accepted') link.admission = 'pending';
    dc.binaryType = 'arraybuffer';
    link.dc = dc;

    let openHandled = false;
    const handleOpen = () => {
      if (openHandled) return;
      openHandled = true;
      this.clearReconnectCountdown(link);

      if (this.snapshot.role === 'guest') {
        // 連上房主後送出 HELLO 並準備接收初始同步
        this.emitSnapshot({
          status: this.localCanvasId ? 'connected' : 'syncing',
          natDiagnosis: null,
          errorMessage: null,
          reconnectSecondsLeft: null,
        });
        void this.sendPacketToLink(link, {
          type: 'HELLO',
          ...(this.guestRoomPassword ? { roomPassword: this.guestRoomPassword } : {}),
          protocolVersion: P2P_STAR_PROTOCOL_VERSION,
          peerId: this.snapshot.localPeerId,
          userId: this.localUserId,
          displayName: this.localDisplayName,
        });
        // 若是 15 秒內重連恢復，立即續傳暫存的未送出操作
        if (this.localCanvasId && this.guestPendingOutbound.length > 0) {
          const queued = this.guestPendingOutbound.splice(0);
          for (const pkt of queued) {
            void this.sendPacketToLink(link, pkt).catch(() => {});
          }
        }
        for (const patch of this.unconfirmedPatches.values()) {
          patch.packet.resent = true;
          this.sendUnconfirmedPatch(patch);
        }
      } else if (this.snapshot.role === 'host') {
        this.authority?.markMemberConnected(link.peerId, true);
        if (this.authority) {
          this.emitSnapshot({ members: this.authority.getMembers() });
        }
      }
    };

    dc.onopen = handleOpen;

    dc.onclose = () => {
      if (!this.snapshot.active) return;
      if (this.snapshot.role === 'guest') {
        this.startGuestReconnectGrace(link);
      } else if (this.snapshot.role === 'host') {
        this.authority?.markMemberConnected(link.peerId, false);
        if (this.authority) {
          this.emitSnapshot({ members: this.authority.getMembers() });
        }
        this.startHostReconnectGrace(link);
      }
    };

    dc.onerror = () => {
      // 由 iceconnectionstatechange / onclose 統一處理診斷與重連
    };

    dc.onmessage = (event) => {
      const bytes =
        event.data instanceof ArrayBuffer
          ? new Uint8Array(event.data)
          : ArrayBuffer.isView(event.data)
            ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
            : null;
      if (!bytes || !isChunkedP2PFrame(bytes)) return;

      this.emitSnapshot({ bytesReceived: this.snapshot.bytesReceived + bytes.byteLength });

      try {
        const assembled = link.reassembler.pushChunk<P2PStarPacket>(bytes);
        if (assembled) {
          // 嚴格 FIFO 序列化處理，防止 WELCOME_MANIFEST 非同步建畫布被 SYNC_LAYER_TILES / SYNC_COMPLETE 搶跑
          link.inboundQueue = link.inboundQueue
            .then(() => this.handleStarPacket(link, assembled.payload))
            .catch((err) => console.warn('[P2PStar] Failed to handle packet:', err));
        }
      } catch (err) {
        console.warn('[P2PStar] Failed to reassemble incoming chunk:', err);
      }
    };

    // 若 ondatachannel 觸發時通道已經處於 open 狀態，立即執行握手
    if (dc.readyState === 'open') {
      handleOpen();
    }
  }

  private async handleIncomingWebRtcSignal(
    fromPeerId: string,
    msg: Extract<SignalingMessage, { type: 'signal' }>
  ): Promise<void> {
    if (this.snapshot.role === 'guest' && fromPeerId !== this.snapshot.hostPeerId) return;
    let link = this.peers.get(fromPeerId);
    if (!link) {
      const remoteRole: 'host' | 'guest' = this.snapshot.role === 'host' ? 'guest' : 'host';
      link = this.createPeerLink(fromPeerId, fromPeerId, remoteRole === 'host' ? 'Host' : 'Guest', remoteRole, false);
    }
    const targetLink = link;

    targetLink.signalQueue = targetLink.signalQueue
      .then(async () => {
        if (msg.sdp) {
          await targetLink.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          targetLink.remoteDescriptionSet = true;
          if (targetLink.pendingRemoteIce.length > 0) {
            const queued = targetLink.pendingRemoteIce.splice(0);
            for (const cand of queued) {
              await targetLink.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
          }
          if (msg.sdp.type === 'offer') {
            const answer = await targetLink.pc.createAnswer();
            await targetLink.pc.setLocalDescription(answer);
            this.transport?.send({
              type: 'signal',
              roomCode: this.snapshot.roomCode,
              fromPeerId: this.snapshot.localPeerId,
              toPeerId: fromPeerId,
              sdp: targetLink.pc.localDescription?.toJSON?.() ?? answer,
            });
          }
        } else if (msg.candidate) {
          const typ = extractIceCandidateType(msg.candidate.candidate);
          if (typ) targetLink.remoteCandidateTypes.push(typ);
          if (targetLink.remoteDescriptionSet) {
            await targetLink.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } else {
            targetLink.pendingRemoteIce.push(msg.candidate);
          }
        }
      })
      .catch((err) => {
        console.warn('[P2PStar] Signal handling error:', err);
      });
    await targetLink.signalQueue;
  }

  // ==================== 星狀拓撲封包分派 ====================

  private async handleStarPacket(link: PeerLink, packet: P2PStarPacket): Promise<void> {
    if (!this.snapshot.active) return;

    if (packet.type === 'PING') {
      void this.sendPacketToLink(link, { type: 'PONG', ts: packet.ts }).catch(() => {});
      return;
    }
    if (packet.type === 'PONG') return;
    if (link.admission === 'rejected' || typeof packet.type !== 'string') return;
    if (this.snapshot.role === 'host' && this.authority) {
      if (link.admission === 'pending' && packet.type !== 'HELLO') return;
      if ((packet.type.startsWith('OP_') || packet.type === 'PREVIEW_DAB' || packet.type === 'ROOM_3D_ASK'
        || packet.type === 'ROOM_SWATCHES_STATE' || packet.type === 'ROOM_GRID_STATE'
        || packet.type === 'ROOM_REF_BOARD_STATE' || packet.type === 'ROOM_SCENE3D_STATE')
        && this.authority.getMemberPermission(link.peerId) === 'viewer') {
        if (packet.type === 'OP_TILE_PATCH' && packet.clientOpId) {
          await this.rejectTilePatch(link, packet, 'not_allowed');
        } else if (packet.type === 'OP_LAYER_UPDATE_REQ') {
          this.rejectRequest(link, packet.type, packet.request.layerId, 'not_allowed');
        } else if (packet.type === 'OP_LAYER_DELETE_REQ' || packet.type === 'OP_LAYER_ACL_REQ') {
          this.rejectRequest(link, packet.type, packet.layerId, 'not_allowed');
        } else if (packet.type === 'ROOM_3D_ASK') {
          await this.sendPacketToLink(link, { type: 'ROOM_3D_ANSWER', id: packet.id, answer: { ok: false, why: 'denied' } });
        }
        return;
      }
    }
    if (packet.type === 'ROOM_3D_ASK') {
      // Not awaited: it may wait for the host's own stroke to end
      void this.answer3D(link, packet.id, packet.msg);
      return;
    }
    if (packet.type === 'ROOM_3D_ANSWER') {
      this.asked3D.get(packet.id)?.(packet.answer);
      return;
    }
    if (packet.type === 'ROOM_3D') {
      const msg = this.snapshot.role === 'guest' ? normalizeRoom3DMessage(packet.msg) : null;
      if (msg) for (const cb of this.room3DListeners) cb(msg);
      return;
    }
    if (packet.type === 'ATTACHMENT_REQ') return this.answerAttachmentRequest(link, packet.hash);
    if (packet.type === 'ATTACHMENT_DATA') return this.receiveAttachment(packet.hash, packet.data);

    // ---- 房主側處理 ----
    if (this.snapshot.role === 'host' && this.authority) {
      switch (packet.type) {
        case 'HELLO': {
          if (link.admission === 'accepted') return;
          if (typeof packet.userId !== 'string' || !packet.userId.trim() || link.peerId === this.snapshot.localPeerId) {
            this.removeGuestFromHost(link.peerId);
            return;
          }
          if (this.snapshot.bannedMembers.some(m => m.userId === packet.userId || m.peerId === link.peerId || m.peerId === packet.peerId)) {
            return this.dismissGuest(link, 'banned');
          }
          if (this.hostRoomPassword && packet.roomPassword !== this.hostRoomPassword) {
            return this.dismissGuest(link, 'password_invalid');
          }
          link.userId = packet.userId;
          link.displayName = packet.displayName || 'Painter';
          const existing = this.authority.getMembers().find(m => m.peerId === link.peerId);
          const added = this.authority.addMember({
            peerId: link.peerId,
            userId: link.userId,
            displayName: link.displayName,
            role: 'guest',
            permission: existing?.permission ?? this.snapshot.defaultGuestRole,
            connected: true,
          });
          if (!added.ok) {
            link.admission = 'rejected';
            this.cleanupPeerLink(link);
            this.peers.delete(link.peerId);
            return;
          }
          link.admission = 'accepted';
          const members = this.authority.getMembers();
          this.emitSnapshot({ members });
          this.broadcastFromHost({ type: 'MEMBERS_UPDATE', members });
          await this.streamInitialCanvasToGuest(link);
          return;
        }
        case 'OP_TILE_PATCH': {
          // Drawn before the canvas changed size: it belongs elsewhere now, and this painter is getting the canvas again
          if (packet.epoch !== undefined && packet.epoch !== this.canvasEpoch) return;
          // M0: a locked layer, or one another member claimed, takes no strokes from this member
          const senderId = link.userId || packet.senderUserId;
          const paint = canP2PPaintLayer(this.authority.getLayers(), packet.layerId, senderId);
          if (!paint.ok && paint.reason !== 'missing') {
            await this.rejectTilePatch(link, packet, paint.reason);
            return;
          }
          const editKey = packet.ordered && packet.clientOpId ? `${senderId}\0${packet.clientOpId}` : null;
          const already = editKey ? this.orderedEdits.get(editKey) : undefined;
          if (already !== undefined) {
            this.ackTilePatch(link, packet, already);
            return;
          }
          const sequenced = this.authority.assignTilePatchSeq({
            type: 'OP_TILE_PATCH',
            canvasId: this.hostCanvasId ?? packet.canvasId,
            layerId: packet.layerId,
            tiles: packet.tiles,
            ...vectorPatch(packet.layerId, packet),
            senderPeerId: link.peerId,
            senderUserId: senderId,
            senderName: packet.senderName || link.displayName,
            timestamp: packet.timestamp || Date.now(),
            isUndo: packet.isUndo,
            actionDesc: packet.actionDesc,
            clientOpId: packet.clientOpId,
            baseSeq: packet.baseSeq,
            layerType: packet.layerType,
            samplePoints: packet.samplePoints,
            size: packet.size,
          });
          const bases = new Map(packet.bases?.map((base) => [`${base.col}_${base.row}`, base]));
          const { tiles, merged } = this.tileMerger.order({
            layerId: packet.layerId,
            sender: link.peerId,
            // Older versions do not count in our order and cannot be merged
            baseSeq: packet.ordered ? packet.baseSeq ?? 0 : Infinity,
            seq: sequenced.seq,
            tiles: packet.tiles,
            baseOf: (tile, after) => unpackTileBase(bases.get(`${tile.col}_${tile.row}`), after),
            isUndo: packet.isUndo,
          });
          sequenced.tiles = tiles;
          if (editKey) {
            this.orderedEdits.set(editKey, sequenced.seq);
            if (this.orderedEdits.size > 1000) this.orderedEdits.delete(this.orderedEdits.keys().next().value!);
            this.ackTilePatch(link, packet, sequenced.seq, merged || packet.resent ? tiles : undefined);
          }
          this.emitSnapshot({ hostSeq: sequenced.seq });
          // 套用到房主自己本地畫布
          if (this.localCanvasId && this.bridge) {
            this.bridge.applyRemoteTilePatch(sequenced, this.localCanvasId);
          }
          // 轉發給其他所有已連線成員（排除原發送者避免重複套用）
          this.broadcastFromHost(sequenced, link.peerId);
          return;
        }
        case 'OP_LAYER_ADD_REQ': {
          const { created, syncPacket } = this.authority.applyCreateLayer(
            link.userId,
            link.displayName,
            packet.request
          );
          this.emitSnapshot({ hostSeq: syncPacket.seq });
          if (this.localCanvasId && this.bridge) {
            await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, {
              action: 'add',
              affectedLayerId: created.id,
            });
          }
          this.broadcastFromHost(syncPacket);
          return;
        }
        case 'OP_LAYER_DELETE_REQ': {
          const deletable = canP2PDeleteLayer(this.authority.getLayers(), packet.layerId, link.userId || packet.senderUserId, false);
          if (!deletable.ok) {
            this.rejectRequest(link, 'OP_LAYER_DELETE_REQ', packet.layerId, deletable.reason);
            return;
          }
          const res = this.authority.applyDeleteLayer(
            link.userId || packet.senderUserId,
            link.displayName,
            packet.layerId,
            packet.keepContents
          );
          if (!res) return;
          this.emitSnapshot({ hostSeq: res.syncPacket.seq });
          if (this.localCanvasId && this.bridge) {
            await this.bridge.applyRemoteLayersSync(this.localCanvasId, res.syncPacket.layers, {
              action: 'delete',
              affectedLayerId: packet.layerId,
              deletedIds: res.deletedIds,
              liftedIds: res.liftedIds,
            });
          }
          this.broadcastFromHost(res.syncPacket);
          return;
        }
        case 'OP_LAYER_UPDATE_REQ': {
          const updatable = canP2PUpdateLayer(this.authority.getLayers(), packet.request, link.userId || packet.senderUserId, false);
          if (!updatable.ok) {
            this.rejectRequest(link, 'OP_LAYER_UPDATE_REQ', packet.request.layerId, updatable.reason);
            return;
          }
          const syncPacket = this.authority.applyUpdateLayer(
            link.userId || packet.senderUserId,
            link.displayName,
            packet.request
          );
          if (!syncPacket) return;
          this.emitSnapshot({ hostSeq: syncPacket.seq });
          if (this.localCanvasId && this.bridge) {
            await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, {
              action: 'update',
              affectedLayerId: packet.request.layerId,
            });
          }
          this.broadcastFromHost(syncPacket);
          return;
        }
        case 'OP_LAYER_REORDER_REQ': {
          if (!Array.isArray(packet.layerIds)) return;
          const syncPacket = this.authority.applyReorderLayers(
            link.userId || packet.senderUserId,
            link.displayName,
            packet.layerIds
          );
          this.emitSnapshot({ hostSeq: syncPacket.seq });
          if (this.localCanvasId && this.bridge) {
            await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, {
              action: 'reorder',
            });
          }
          this.broadcastFromHost(syncPacket);
          return;
        }
        case 'OP_LAYER_ACL_REQ': {
          const res = await this.applyAclAsHost(packet.layerId, packet.action, link.userId || packet.senderUserId, link.displayName, false, packet.targetUserId);
          if (!res.ok) this.rejectRequest(link, 'OP_LAYER_ACL_REQ', packet.layerId, res.reason);
          return;
        }
        case 'CHAT_MESSAGE': {
          const message = this.acceptChatFromPeer(packet.message, link);
          if (!message) return;
          this.dispatchChat(message);
          this.broadcastFromHost({ type: 'CHAT_MESSAGE', message }, link.peerId);
          return;
        }
        case 'ROOM_SWATCHES_STATE':
        case 'ROOM_GRID_STATE':
        case 'ROOM_REF_BOARD_STATE':
        case 'ROOM_SCENE3D_STATE': {
          const state = this.acceptRoomState(packet);
          this.dispatchRoomState(state);
          this.broadcastFromHost(this.roomStatePacket(state), link.peerId);
          return;
        }
        case 'LASER_POINTER': {
          const laser = normalizeLaserPointerPacket(packet.packet);
          if (!laser) return;
          const stamped = { ...laser, userId: link.userId, displayName: link.displayName };
          this.dispatchLaser(stamped);
          this.broadcastFromHost({ type: 'LASER_POINTER', packet: stamped }, link.peerId);
          return;
        }
        case 'CURSOR': {
          this.bridge?.onRemoteCursor?.(packet);
          this.broadcastFromHost(packet, link.peerId);
          return;
        }
        case 'PREVIEW_DAB': {
          this.bridge?.onRemotePreviewDab?.(packet);
          this.broadcastFromHost(packet, link.peerId);
          return;
        }
        case 'VOICE_JOIN': {
          const existing = Array.from(this.voicePeers.values()).filter((u) => u.peerId !== link.peerId);
          this.voicePeers.set(link.peerId, {
            peerId: link.peerId,
            userId: packet.userId,
            displayName: packet.displayName,
            isMuted: false,
            isSpeaking: false,
          });
          void this.sendPacketToLink(link, { type: 'VOICE_ROOM_USERS', users: existing }).catch(() => {});
          const joinedPkt: P2PVoicePacket = {
            type: 'VOICE_JOIN',
            peerId: link.peerId,
            userId: packet.userId,
            displayName: packet.displayName,
          };
          this.dispatchVoicePacket(joinedPkt);
          this.broadcastFromHost(joinedPkt, link.peerId);
          return;
        }
        case 'VOICE_LEAVE': {
          this.voicePeers.delete(link.peerId);
          const leftPkt: P2PVoicePacket = {
            type: 'VOICE_LEAVE',
            peerId: link.peerId,
            userId: packet.userId,
          };
          this.dispatchVoicePacket(leftPkt);
          this.broadcastFromHost(leftPkt, link.peerId);
          return;
        }
        case 'VOICE_SIGNAL': {
          const routed: P2PVoicePacket = {
            ...packet,
            fromPeerId: link.peerId,
          };
          if (routed.targetPeerId === this.snapshot.localPeerId) {
            this.dispatchVoicePacket(routed);
          } else {
            const targetLink = this.peers.get(routed.targetPeerId);
            if (targetLink?.dc?.readyState === 'open') {
              void this.sendPacketToLink(targetLink, routed).catch(() => {});
            }
          }
          return;
        }
        case 'VOICE_STATE': {
          const entry = this.voicePeers.get(link.peerId);
          if (entry) {
            entry.isMuted = packet.isMuted;
            entry.isSpeaking = !packet.isMuted && packet.isSpeaking;
          }
          const statePkt: P2PVoicePacket = {
            ...packet,
            peerId: link.peerId,
          };
          this.dispatchVoicePacket(statePkt);
          this.broadcastFromHost(statePkt, link.peerId);
          return;
        }
        case 'ROOM_TIMER_ACTION': {
          const res = applyRoomTimerAction({
            current: this.roomTimer,
            action: packet.action,
            actor: { userId: packet.senderUserId, displayName: packet.senderName || link.displayName },
            canEdit: true,
            canManage: false,
            title: packet.title,
            durationSec: packet.durationSec,
            soundEnabled: packet.soundEnabled,
          });
          if (res.ok) {
            this.roomTimer = res.state;
            this.dispatchRoomTimerState(this.roomTimer);
            this.broadcastFromHost({ type: 'ROOM_TIMER_STATE', timer: this.roomTimer });
          }
          return;
        }
        case 'ROOM_TIMER_STATE': {
          const normalized = packet.timer === null ? null : normalizeRoomTimerState(packet.timer);
          this.roomTimer = normalized;
          this.dispatchRoomTimerState(this.roomTimer);
          this.broadcastFromHost({ type: 'ROOM_TIMER_STATE', timer: this.roomTimer }, link.peerId);
          return;
        }
        case 'ROOM_POLL_CREATE': {
          const res = createRoomPoll({
            current: this.roomPoll,
            question: packet.question,
            options: packet.options,
            multiSelect: packet.multiSelect,
            anonymous: packet.anonymous,
            durationSec: packet.durationSec,
            actor: { userId: packet.senderUserId, displayName: packet.senderName || link.displayName },
            canEdit: true,
            canManage: false,
          });
          if (res.ok && res.state) {
            this.roomPoll = res.state;
            this.dispatchRoomPollState(this.roomPoll);
            this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
          }
          return;
        }
        case 'ROOM_POLL_VOTE': {
          const res = applyRoomPollVote({
            current: this.roomPoll,
            pollId: packet.pollId,
            voterId: packet.senderUserId,
            optionIds: packet.optionIds,
            canVote: true,
          });
          if (res.ok && res.state) {
            this.roomPoll = res.state;
            this.dispatchRoomPollState(this.roomPoll);
            this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
          } else if (res.state && this.roomPoll && res.state.status === 'closed' && this.roomPoll.status === 'open') {
            this.roomPoll = res.state;
            this.dispatchRoomPollState(this.roomPoll);
            this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
          }
          return;
        }
        case 'ROOM_POLL_CLOSE': {
          const res = closeRoomPoll({
            current: this.roomPoll,
            pollId: packet.pollId,
            actorUserId: packet.senderUserId,
            canManage: false,
          });
          if (res.ok && res.state) {
            this.roomPoll = res.state;
            this.dispatchRoomPollState(this.roomPoll);
            this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
          }
          return;
        }
        case 'ROOM_POLL_STATE': {
          const normalized = packet.poll === null ? null : normalizeRoomPollState(packet.poll);
          this.roomPoll = normalized;
          this.dispatchRoomPollState(this.roomPoll);
          this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll }, link.peerId);
          return;
        }
        default:
          return;
      }
    }

    // ---- 成員側處理 ----
    if (this.snapshot.role === 'guest') {
      switch (packet.type) {
        case 'HOST_KICKED': {
          const kickedReason = { reason: packet.reason, message: packet.message, at: Date.now() };
          await this.leaveRoom({ notifyPeers: false, preserveBanner: false });
          this.emitSnapshot({ kickedReason });
          return;
        }
        case 'WELCOME_MANIFEST': {
          // 嚴格銜接 Phase 0 CanvasBusyLock：新成員初始畫布同步期間全程防誤觸
          this.acquireSyncBusyLock(packet.canvas.title, packet.totalTileCount);
          this.hostCanvasId = packet.canvas.id;
          this.guestSyncReceivedTiles = 0;
          this.guestSyncTotalTiles = packet.totalTileCount;

          if (this.bridge) {
            this.localCanvasId = await this.bridge.prepareGuestCanvas(packet.canvas, packet.layers, packet.resized ? this.localCanvasId ?? undefined : undefined);
          }
          this.guestTileSeq = packet.tileSeq ?? null;
          // What was drawn on the canvas at its old size is not taken by the host any more
          if ((packet.epoch ?? 0) !== this.canvasEpoch) this.unconfirmedPatches.clear();
          this.canvasEpoch = packet.epoch ?? 0;
          this.emitSnapshot({
            status: 'syncing',
            hostPeerId: packet.hostPeerId,
            roomTitle: packet.roomTitle ?? packet.canvas.title,
            hasPassword: packet.hasPassword ?? false,
            defaultGuestRole: packet.defaultGuestRole ?? 'editor',
            canvasId: this.localCanvasId,
            hostSeq: packet.hostSeq,
            members: packet.members,
            myPermission: this.ownPermission(packet.members),
            syncProgress: { received: 0, total: packet.totalTileCount },
          });
          return;
        }
        case 'SYNC_LAYER_TILES': {
          const vectors = vectorPatch(packet.layerId, packet).vectorAdded;
          if (this.localCanvasId && this.bridge && (packet.tiles.length || vectors?.length)) {
            this.bridge.applyInitialSyncTiles(this.localCanvasId, packet.layerId, packet.tiles, vectors);
          }
          this.guestSyncReceivedTiles = Math.max(this.guestSyncReceivedTiles + packet.tiles.length, packet.sentTilesSoFar);
          const total = Math.max(1, packet.totalTileCount || this.guestSyncTotalTiles);
          const pct = Math.min(99, Math.round((this.guestSyncReceivedTiles / total) * 100));
          this.syncBusyHandle?.update({
            progress: pct,
            detail: `P2P ${this.guestSyncReceivedTiles}/${total}`,
          });
          this.emitSnapshot({
            syncProgress: { received: this.guestSyncReceivedTiles, total },
          });
          return;
        }
        case 'SYNC_COMPLETE': {
          this.emitSnapshot({
            status: 'connected',
            hostSeq: packet.hostSeq,
            syncProgress: null,
          });
          this.releaseSyncBusyLock();
          return;
        }
        case 'OP_TILE_PATCH': {
          if (packet.seq > this.snapshot.hostSeq) {
            this.emitSnapshot({ hostSeq: packet.seq });
          }
          if (this.localCanvasId && this.bridge && packet.senderPeerId !== this.snapshot.localPeerId) {
            this.bridge.applyRemoteTilePatch(packet, this.localCanvasId);
          }
          return;
        }
        case 'TILE_ACK': {
          this.unconfirmedPatches.delete(packet.clientOpId);
          if (this.localCanvasId && this.bridge) {
            this.bridge.confirmTilePatch(this.localCanvasId, packet.layerId, packet.clientOpId, packet.seq, packet.tiles);
          }
          return;
        }
        case 'LAYERS_SYNC': {
          if (packet.seq > this.snapshot.hostSeq) {
            this.emitSnapshot({ hostSeq: packet.seq });
          }
          if (this.localCanvasId && this.bridge) {
            await this.bridge.applyRemoteLayersSync(this.localCanvasId, packet.layers, {
              action: packet.action,
              affectedLayerId: packet.affectedLayerId,
              deletedIds: packet.deletedIds,
              liftedIds: packet.liftedIds,
            });
          }
          if (packet.requestId && this.pendingCreateLayerResolvers.has(packet.requestId)) {
            const pending = this.pendingCreateLayerResolvers.get(packet.requestId)!;
            clearTimeout(pending.timer);
            this.pendingCreateLayerResolvers.delete(packet.requestId);
            const created = packet.layers.find((l) => l.id === packet.affectedLayerId) ?? null;
            pending.resolve(created);
          }
          return;
        }
        case 'MEMBER_PERMISSION_UPDATE':
        case 'MEMBERS_UPDATE': {
          this.emitSnapshot({ members: packet.members, myPermission: this.ownPermission(packet.members) });
          return;
        }
        case 'PAPER_COLOR': {
          if (this.localCanvasId && /^#[0-9a-f]{6}$/i.test(String(packet.color))) this.bridge?.onPaperColor?.(this.localCanvasId, packet.color);
          return;
        }
        case 'CURSOR': {
          if (packet.senderPeerId !== this.snapshot.localPeerId) {
            this.bridge?.onRemoteCursor?.(packet);
          }
          return;
        }
        case 'PREVIEW_DAB': {
          if (packet.senderPeerId !== this.snapshot.localPeerId) {
            this.bridge?.onRemotePreviewDab?.(packet);
          }
          return;
        }
        case 'HOST_LEAVING': {
          await this.handleHostPermanentlyLeft();
          return;
        }
        case 'VOICE_JOIN':
        case 'VOICE_LEAVE':
        case 'VOICE_ROOM_USERS':
        case 'VOICE_SIGNAL':
        case 'VOICE_STATE': {
          this.dispatchVoicePacket(packet);
          return;
        }
        case 'ROOM_TIMER_STATE': {
          this.roomTimer = packet.timer === null ? null : normalizeRoomTimerState(packet.timer);
          this.dispatchRoomTimerState(this.roomTimer);
          return;
        }
        case 'CHAT_MESSAGE': {
          const message = this.normalizeChat(packet.message);
          if (message) this.dispatchChat(message);
          return;
        }
        case 'ROOM_SWATCHES_STATE':
        case 'ROOM_GRID_STATE':
        case 'ROOM_REF_BOARD_STATE':
        case 'ROOM_SCENE3D_STATE': {
          this.dispatchRoomState(this.acceptRoomState(packet));
          return;
        }
        case 'LASER_POINTER': {
          const laser = normalizeLaserPointerPacket(packet.packet);
          if (laser) this.dispatchLaser(laser);
          return;
        }
        case 'OP_REJECTED': {
          if (packet.clientOpId && this.unconfirmedPatches.delete(packet.clientOpId) && this.localCanvasId && this.bridge) {
            this.bridge.confirmTilePatch(this.localCanvasId, packet.layerId, packet.clientOpId, 0, packet.revertTiles);
          } else if (packet.revertTiles?.length && this.localCanvasId && this.bridge) {
            this.bridge.applyInitialSyncTiles(this.localCanvasId, packet.layerId, packet.revertTiles);
          }
          for (const cb of this.rejectListeners) {
            try { cb(packet); } catch (err) { console.warn('[P2PStarSession] reject listener error:', err); }
          }
          return;
        }
        case 'ROOM_POLL_STATE': {
          this.roomPoll = packet.poll === null ? null : normalizeRoomPollState(packet.poll);
          this.dispatchRoomPollState(this.roomPoll);
          return;
        }
        default:
          return;
      }
    }
  }

  /**
   * 房主為新加入的成員串流初始畫布清單與所有圖層瓦片（64 KB 分片＋LZ4＋背壓）
   */
  private async streamInitialCanvasToGuest(link: PeerLink, stored?: StoredP2PCanvas): Promise<void> {
    if (!this.bridge || !this.authority) return;

    if (!link.syncing) link.queuedDuringSync = [];
    link.syncing = true;

    const tileSeq = this.authority.getSeq(); // edits from here on may be missing from the tiles read below

    try {
      // 更新權威圖層清單至最新
      const canvasNow = this.bridge.getCurrentCanvas();
      if (!stored && canvasNow && canvasNow.id === this.localCanvasId) { // the host may be looking at another canvas
        this.authority.setCanvas(canvasNow);
        const latestLayers = this.bridge.getCurrentLayers();
        if (latestLayers.length > 0) this.authority.setLayersSnapshot(latestLayers);
      }
      const canvas = this.authority.getCanvas();
      const layers = this.authority.getLayers();

      const tilesByLayer = new Map<string, TileData[]>();
      const vectorsByLayer = new Map<string, VectorStroke[]>();
      const layerTileCounts: Record<string, number> = {};
      let totalTileCount = 0;

      for (const layer of layers) {
        if (layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
        const tiles = stored ? stored.tilesByLayer.get(layer.id) ?? []
          : await this.bridge.exportLayerTiles(layer.id, this.localCanvasId ?? undefined).catch(() => []);
        tilesByLayer.set(layer.id, tiles);
        if (layer.layerType === 'vector') {
          const strokes = stored ? stored.vectorsByLayer?.get(layer.id)
            : await this.bridge.exportLayerVectors?.(layer.id, this.localCanvasId ?? undefined);
          if (strokes?.length) vectorsByLayer.set(layer.id, strokes);
        }
        layerTileCounts[layer.id] = tiles.length;
        totalTileCount += tiles.length;
      }

      // 1. 先發送 WELCOME_MANIFEST（客端收到立即啟動 CanvasBusyLock）
      await this.sendPacketToLink(link, {
        type: 'WELCOME_MANIFEST',
        roomTitle: this.snapshot.roomTitle,
        hasPassword: this.snapshot.hasPassword,
        defaultGuestRole: this.snapshot.defaultGuestRole,
        protocolVersion: P2P_STAR_PROTOCOL_VERSION,
        roomCode: this.snapshot.roomCode,
        hostPeerId: this.snapshot.localPeerId,
        hostSeq: this.authority.getSeq(),
        canvas,
        layers,
        members: this.authority.getMembers(),
        totalTileCount,
        layerTileCounts,
        epoch: this.canvasEpoch,
        tileSeq,
        ...(stored ? { resized: true } : null),
      });

      // 2. 分批串流各圖層瓦片（每批交給 64 KB 分片器 + LZ4 + 背壓發送）
      let sentSoFar = 0;
      for (const [layerId, tiles] of tilesByLayer) {
        const strokes = vectorsByLayer.get(layerId) ?? [];
        const batchTotal = Math.max(Math.ceil(tiles.length / INITIAL_SYNC_BATCH_TILES), Math.ceil(strokes.length / 48));
        for (let b = 0; b < batchTotal; b++) {
          if (link.dc?.readyState !== 'open') return;
          const batch = tiles.slice(b * INITIAL_SYNC_BATCH_TILES, (b + 1) * INITIAL_SYNC_BATCH_TILES);
          sentSoFar += batch.length;
          await this.sendPacketToLink(link, {
            type: 'SYNC_LAYER_TILES',
            layerId,
            tiles: batch,
            ...(b * 48 < strokes.length ? { vectorAdded: strokes.slice(b * 48, (b + 1) * 48) } : {}),
            batchIndex: b,
            batchTotal,
            sentTilesSoFar: sentSoFar,
            totalTileCount,
          });
        }
      }

      // 3. 補送同步期間產生的增量操作，確保不遺漏任何即時筆畫
      // A layer or stroke may arrive during any awaited send, even the final room-state packets.
      const drain = async () => {
        while (link.queuedDuringSync.length) {
          const queued = link.queuedDuringSync.splice(0);
          for (const op of queued) {
            if (link.dc?.readyState !== 'open') return;
            await this.sendPacketToLink(link, op);
          }
        }
      };
      await drain();

      // 4. 宣告初始同步完成，解鎖客端 CanvasBusyLock
      await this.sendPacketToLink(link, {
        type: 'SYNC_COMPLETE',
        hostSeq: this.authority.getSeq(),
        syncedTiles: sentSoFar,
      });

      // A new copy belongs to everyone: tell the painter who holds which layer
      await this.sendPacketToLink(link, this.authority.layersSnapshotPacket());

      // 5. Phase 3.1：同步進行中的計時器與投票給新加入成員
      const activeTimer = resolveRoomTimerState(this.roomTimer);
      if (activeTimer) {
        this.roomTimer = activeTimer;
        await this.sendPacketToLink(link, { type: 'ROOM_TIMER_STATE', timer: activeTimer });
      }
      const activePoll = resolveRoomPollState(this.roomPoll);
      if (activePoll) {
        this.roomPoll = activePoll;
        await this.sendPacketToLink(link, { type: 'ROOM_POLL_STATE', poll: activePoll });
      }
      // v1.6.0 batch 3：共用色票、分格搶位與參考圖板
      if (this.roomShared.swatches) await this.sendPacketToLink(link, { type: 'ROOM_SWATCHES_STATE', swatches: this.roomShared.swatches });
      if (this.roomShared.grid) await this.sendPacketToLink(link, { type: 'ROOM_GRID_STATE', grid: this.roomShared.grid });
      if (this.roomShared.board) await this.sendPacketToLink(link, { type: 'ROOM_REF_BOARD_STATE', board: this.roomShared.board });
      if (this.roomShared.scene3d) await this.sendPacketToLink(link, { type: 'ROOM_SCENE3D_STATE', scene: this.roomShared.scene3d });
      while (link.queuedDuringSync.length && link.dc?.readyState === 'open') await drain();
    } finally {
      link.syncing = false;
      link.queuedDuringSync = [];
    }
    if (link.sendAgain) {
      link.sendAgain = false;
      const again = this.localCanvasId ? await this.bridge.exportStoredCanvas(this.localCanvasId) : null;
      if (again && link.dc?.readyState === 'open') await this.streamInitialCanvasToGuest(link, again);
    }
  }

  /** Host: the canvas is about to change size. What painters still send for the old size is left out from here on */
  public holdForResize(): void {
    if (this.snapshot.role !== 'host' || !this.authority) return;
    this.canvasEpoch += 1;
    this.tileMerger.clear();
  }

  /** Host: gives every painter the canvas again after its size changed */
  public async resendCanvas(): Promise<void> {
    if (this.snapshot.role !== 'host' || !this.authority || !this.bridge || !this.localCanvasId) return;
    const links: PeerLink[] = [];
    for (const link of this.peers.values()) {
      if (link.admission !== 'accepted') continue;
      if (link.syncing) { link.sendAgain = true; continue; }
      if (link.dc?.readyState !== 'open') continue;
      link.syncing = true; // strokes from now on wait until the new canvas is there
      link.queuedDuringSync = [];
      links.push(link);
    }
    const stored = await this.bridge.exportStoredCanvas(this.localCanvasId).catch((err) => {
      console.warn('[P2PStar] Could not read the resized canvas:', err);
      return null;
    });
    if (stored) {
      this.authority.setCanvas(stored.canvas);
      this.authority.setLayersSnapshot(stored.layers);
    }
    await Promise.all(links.map((link) => this.streamInitialCanvasToGuest(link, stored ?? undefined).catch((err) => console.warn('[P2PStar] Resize not sent:', err))));
  }

  // ==================== ICE Restart 自動重連與防白畫保檔（Phase 2.5.4） ====================

  private handleIceStateChange(link: PeerLink): void {
    if (!this.snapshot.active) return;
    const state = link.pc.iceConnectionState;

    if (state === 'connected' || state === 'completed') {
      this.clearReconnectCountdown(link);
      if (this.snapshot.role === 'guest' && this.snapshot.status === 'reconnecting') {
        this.emitSnapshot({ status: 'connected', reconnectSecondsLeft: null, natDiagnosis: null });
      }
      return;
    }

    if (state === 'disconnected' || state === 'failed') {
      const diag = diagnoseNatFailure({
        iceConnectionState: state,
        localCandidateTypes: link.localCandidateTypes,
        remoteCandidateTypes: link.remoteCandidateTypes,
        hasTurnConfigured: getP2PNetworkSettings().turnServers.length > 0,
      });

      // 尚未建立過任何畫布就失敗 → 直接回報 NAT 診斷
      if (this.snapshot.role === 'guest' && !this.localCanvasId && state === 'failed') {
        this.releaseSyncBusyLock();
        this.emitSnapshot({
          status: 'failed',
          natDiagnosis: diag,
          errorMessage: 'P2P 直連穿透失敗',
        });
        return;
      }

      if (this.snapshot.role === 'host') {
        this.startHostReconnectGrace(link);
      } else if (this.snapshot.role === 'guest') {
        this.emitSnapshot({ natDiagnosis: diag });
        this.startGuestReconnectGrace(link);
      }
    }
  }

  private async triggerHostIceRestart(link: PeerLink): Promise<void> {
    if (this.snapshot.mode !== 'signaling' || !this.transport?.isConnected()) return;
    try {
      const offer = await link.pc.createOffer({ iceRestart: true });
      await link.pc.setLocalDescription(offer);
      this.transport.send({
        type: 'signal',
        roomCode: this.snapshot.roomCode,
        fromPeerId: this.snapshot.localPeerId,
        toPeerId: link.peerId,
        sdp: link.pc.localDescription?.toJSON?.() ?? offer,
        iceRestart: true,
      });
    } catch {
      // 重試將於下次重連檢查或逾時結束
    }
  }

  private startHostReconnectGrace(link: PeerLink): void {
    if (link.reconnectTimer) return;
    link.reconnectDeadline = Date.now() + this.reconnectGraceMs;
    void this.triggerHostIceRestart(link);

    link.reconnectTimer = setInterval(() => {
      if (!this.snapshot.active || !this.peers.has(link.peerId)) {
        this.clearReconnectCountdown(link);
        return;
      }
      if (link.dc?.readyState === 'open' && (link.pc.iceConnectionState === 'connected' || link.pc.iceConnectionState === 'completed')) {
        this.clearReconnectCountdown(link);
        return;
      }
      if (Date.now() >= (link.reconnectDeadline ?? 0)) {
        this.clearReconnectCountdown(link);
        this.removeGuestFromHost(link.peerId);
      }
    }, 1000);
  }

  private startGuestReconnectGrace(link: PeerLink): void {
    if (link.reconnectTimer) return;
    const deadline = Date.now() + this.reconnectGraceMs;
    link.reconnectDeadline = deadline;
    this.emitSnapshot({
      status: 'reconnecting',
      reconnectSecondsLeft: Math.ceil(this.reconnectGraceMs / 1000),
    });

    link.reconnectTimer = setInterval(() => {
      if (!this.snapshot.active) {
        this.clearReconnectCountdown(link);
        return;
      }
      if (link.dc?.readyState === 'open' && (link.pc.iceConnectionState === 'connected' || link.pc.iceConnectionState === 'completed')) {
        this.clearReconnectCountdown(link);
        this.emitSnapshot({ status: 'connected', reconnectSecondsLeft: null });
        return;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        this.clearReconnectCountdown(link);
        void this.handleHostPermanentlyLeft();
      } else {
        this.emitSnapshot({
          status: 'reconnecting',
          reconnectSecondsLeft: Math.ceil(remainingMs / 1000),
        });
      }
    }, 1000);
  }

  private clearReconnectCountdown(link: PeerLink): void {
    if (link.reconnectTimer) {
      clearInterval(link.reconnectTimer);
      link.reconnectTimer = null;
    }
    link.reconnectDeadline = null;
  }

  /**
   * 房主徹底離線：保留成員本機畫布（絕不清空、絕不踢出）並立即觸發一鍵另存 .lumina 提示
   */
  private async handleHostPermanentlyLeft(): Promise<void> {
    this.releaseSyncBusyLock();
    try {
      await this.bridge?.flushLocalBackup();
    } catch {
      // ignore flush errors
    }
    await this.leaveRoom({ notifyPeers: false, preserveBanner: true });
  }

  private removeGuestFromHost(peerId: string): void {
    const link = this.peers.get(peerId);
    if (link) {
      this.cleanupPeerLink(link);
      this.peers.delete(peerId);
    }
    if (this.voicePeers.has(peerId)) {
      const removed = this.voicePeers.get(peerId)!;
      this.voicePeers.delete(peerId);
      const leftPkt: P2PVoicePacket = {
        type: 'VOICE_LEAVE',
        peerId,
        userId: removed.userId,
      };
      this.dispatchVoicePacket(leftPkt);
      this.broadcastFromHost(leftPkt, peerId);
    }
    if (this.authority) {
      this.authority.removeMember(peerId);
      const members = this.authority.getMembers();
      this.emitSnapshot({ members });
      this.broadcastFromHost({ type: 'MEMBERS_UPDATE', members });
    }
  }

  // ==================== P2P 無伺服器房語音信令轉發 ====================

  public onVoicePacket(cb: (packet: P2PVoicePacket) => void): () => void {
    this.voicePacketListeners.add(cb);
    return () => this.voicePacketListeners.delete(cb);
  }

  private dispatchVoicePacket(packet: P2PVoicePacket): void {
    for (const cb of this.voicePacketListeners) {
      try {
        cb(packet);
      } catch (err) {
        console.warn('[P2PStarSession] voice listener error:', err);
      }
    }
  }

  public sendVoicePacket(packet: P2PVoicePacket): void {
    if (!this.snapshot.active) return;
    if (this.snapshot.role === 'host') {
      const selfPeerId = this.snapshot.localPeerId;
      if (packet.type === 'VOICE_JOIN') {
        const existing = Array.from(this.voicePeers.values()).filter((u) => u.peerId !== selfPeerId);
        this.voicePeers.set(selfPeerId, {
          peerId: selfPeerId,
          userId: packet.userId,
          displayName: packet.displayName,
          isMuted: false,
          isSpeaking: false,
        });
        this.dispatchVoicePacket({ type: 'VOICE_ROOM_USERS', users: existing });
        this.broadcastFromHost({ ...packet, peerId: selfPeerId });
        return;
      }
      if (packet.type === 'VOICE_LEAVE') {
        this.voicePeers.delete(selfPeerId);
        this.broadcastFromHost({ ...packet, peerId: selfPeerId });
        return;
      }
      if (packet.type === 'VOICE_STATE') {
        const entry = this.voicePeers.get(selfPeerId);
        if (entry) {
          entry.isMuted = packet.isMuted;
          entry.isSpeaking = !packet.isMuted && packet.isSpeaking;
        }
        this.broadcastFromHost({ ...packet, peerId: selfPeerId });
        return;
      }
      if (packet.type === 'VOICE_SIGNAL') {
        const targetLink = this.peers.get(packet.targetPeerId);
        if (targetLink?.dc?.readyState === 'open') {
          void this.sendPacketToLink(targetLink, { ...packet, fromPeerId: selfPeerId }).catch(() => {});
        }
        return;
      }
      return;
    }

    // Guest sends voice signaling to host for authoritative forwarding
    this.sendFromGuestToHost(packet, false);
  }

  // ==================== Phase 3.1: P2P 房間計時器與投票同步 ====================

  public getRoomTimer(): RoomTimerState | null {
    return resolveRoomTimerState(this.roomTimer);
  }

  public getRoomPoll(): RoomPollState | null {
    return resolveRoomPollState(this.roomPoll);
  }

  public onRoomTimerState(cb: (timer: RoomTimerState | null) => void): () => void {
    this.roomTimerListeners.add(cb);
    return () => this.roomTimerListeners.delete(cb);
  }

  public onRoomPollState(cb: (poll: RoomPollState | null) => void): () => void {
    this.roomPollListeners.add(cb);
    return () => this.roomPollListeners.delete(cb);
  }

  private dispatchRoomTimerState(timer: RoomTimerState | null): void {
    for (const cb of this.roomTimerListeners) {
      try {
        cb(timer);
      } catch (err) {
        console.warn('[P2PStarSession] roomTimer listener error:', err);
      }
    }
  }

  private dispatchRoomPollState(poll: RoomPollState | null): void {
    for (const cb of this.roomPollListeners) {
      try {
        cb(poll);
      } catch (err) {
        console.warn('[P2PStarSession] roomPoll listener error:', err);
      }
    }
  }

  public sendRoomTimerAction(params: {
    action: RoomTimerAction;
    title?: string;
    durationSec?: number;
    soundEnabled?: boolean;
  }): { ok: boolean; errorMessage?: string } {
    if (!this.snapshot.active) return { ok: false, errorMessage: 'P2P session inactive' };
    if (this.snapshot.role === 'host') {
      const res = applyRoomTimerAction({
        current: this.roomTimer,
        action: params.action,
        actor: { userId: this.localUserId, displayName: this.localDisplayName },
        canEdit: true,
        canManage: true,
        title: params.title,
        durationSec: params.durationSec,
        soundEnabled: params.soundEnabled,
      });
      if (!res.ok) return { ok: false, errorMessage: res.errorMessage };
      this.roomTimer = res.state;
      this.dispatchRoomTimerState(this.roomTimer);
      this.broadcastFromHost({ type: 'ROOM_TIMER_STATE', timer: this.roomTimer });
      return { ok: true };
    }

    this.sendFromGuestToHost({
      type: 'ROOM_TIMER_ACTION',
      action: params.action,
      title: params.title,
      durationSec: params.durationSec,
      soundEnabled: params.soundEnabled,
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
      senderName: this.localDisplayName,
    });
    return { ok: true };
  }

  public sendRoomPollCreate(params: {
    question: string;
    options: string[];
    multiSelect?: boolean;
    anonymous?: boolean;
    durationSec?: number | null;
  }): { ok: boolean; errorMessage?: string } {
    if (!this.snapshot.active) return { ok: false, errorMessage: 'P2P session inactive' };
    if (this.snapshot.role === 'host') {
      const res = createRoomPoll({
        current: this.roomPoll,
        question: params.question,
        options: params.options,
        multiSelect: params.multiSelect,
        anonymous: params.anonymous,
        durationSec: params.durationSec,
        actor: { userId: this.localUserId, displayName: this.localDisplayName },
        canEdit: true,
        canManage: true,
      });
      if (!res.ok || !res.state) return { ok: false, errorMessage: res.errorMessage };
      this.roomPoll = res.state;
      this.dispatchRoomPollState(this.roomPoll);
      this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
      return { ok: true };
    }

    this.sendFromGuestToHost({
      type: 'ROOM_POLL_CREATE',
      question: params.question,
      options: params.options,
      multiSelect: params.multiSelect,
      anonymous: params.anonymous,
      durationSec: params.durationSec,
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
      senderName: this.localDisplayName,
    });
    return { ok: true };
  }

  public sendRoomPollVote(pollId: string, optionIds: string[]): { ok: boolean; errorMessage?: string } {
    if (!this.snapshot.active) return { ok: false, errorMessage: 'P2P session inactive' };
    if (this.snapshot.role === 'host') {
      const res = applyRoomPollVote({
        current: this.roomPoll,
        pollId,
        voterId: this.localUserId,
        optionIds,
        canVote: true,
      });
      if (!res.ok || !res.state) return { ok: false, errorMessage: res.errorMessage };
      this.roomPoll = res.state;
      this.dispatchRoomPollState(this.roomPoll);
      this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
      return { ok: true };
    }

    this.sendFromGuestToHost({
      type: 'ROOM_POLL_VOTE',
      pollId,
      optionIds,
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
    });
    return { ok: true };
  }

  public sendRoomPollClose(pollId: string): { ok: boolean; errorMessage?: string } {
    if (!this.snapshot.active) return { ok: false, errorMessage: 'P2P session inactive' };
    if (this.snapshot.role === 'host') {
      const res = closeRoomPoll({
        current: this.roomPoll,
        pollId,
        actorUserId: this.localUserId,
        canManage: true,
      });
      if (!res.ok || !res.state) return { ok: false, errorMessage: res.errorMessage };
      this.roomPoll = res.state;
      this.dispatchRoomPollState(this.roomPoll);
      this.broadcastFromHost({ type: 'ROOM_POLL_STATE', poll: this.roomPoll });
      return { ok: true };
    }

    this.sendFromGuestToHost({
      type: 'ROOM_POLL_CLOSE',
      pollId,
      senderPeerId: this.snapshot.localPeerId,
      senderUserId: this.localUserId,
    });
    return { ok: true };
  }

  // ==================== v1.6.0 批次 3：聊天、共用狀態、雷射筆與圖層權限 ====================

  public getLocalUserId(): string {
    return this.localUserId;
  }

  /** Member-side precheck before a stroke starts (the host checks again) */
  public canPaintLayer(layerId: string): P2PLayerCheck {
    if (this.snapshot.myPermission === 'viewer') return { ok: false, reason: 'not_allowed' };
    if (!this.snapshot.active) return { ok: true };
    const layers = this.authority?.getLayers() ?? this.bridge?.getCurrentLayers() ?? [];
    return canP2PPaintLayer(layers, layerId, this.localUserId);
  }

  public onChatMessage(cb: (message: ChatMessage) => void): () => void {
    this.chatListeners.add(cb);
    return () => this.chatListeners.delete(cb);
  }

  public onLaserPointer(cb: (packet: LaserPointerPacket) => void): () => void {
    this.laserListeners.add(cb);
    return () => this.laserListeners.delete(cb);
  }

  public onOpRejected(cb: (packet: P2PRejectedPacket) => void): () => void {
    this.rejectListeners.add(cb);
    return () => this.rejectListeners.delete(cb);
  }

  public onRoomSharedState(cb: (state: P2PSharedRoomState) => void): () => void {
    this.roomStateListeners.add(cb);
    return () => this.roomStateListeners.delete(cb);
  }

  public getRoomSharedState(): { swatches?: RoomSwatch[]; grid?: CanvasGridConfig; board?: RoomReferenceBoardState; scene3d?: unknown } {
    return { ...this.roomShared };
  }

  /** Sends a chat line (text and / or a layer picture); the host relays it to everyone else */
  public sendChatMessage(message: ChatMessage): boolean {
    if (!this.snapshot.active) return false;
    const clean = this.normalizeChat({ ...message, userId: this.localUserId, displayName: this.localDisplayName });
    if (!clean) return false;
    if (this.snapshot.role === 'host') this.broadcastFromHost({ type: 'CHAT_MESSAGE', message: clean });
    else this.sendFromGuestToHost({ type: 'CHAT_MESSAGE', message: clean });
    return true;
  }

  /** Shares the latest swatches / grid / reference board (last writer wins, the host relays) */
  public sendRoomSharedState(state: P2PSharedRoomState, opts?: { broadcast?: boolean }): void {
    const accepted = this.acceptRoomState(this.roomStatePacket(state));
    if (!this.snapshot.active || opts?.broadcast === false) return;
    const packet = this.roomStatePacket(accepted);
    if (this.snapshot.role === 'host') this.broadcastFromHost(packet);
    else this.sendFromGuestToHost(packet);
  }

  public sendLaserPointer(packet: LaserPointerPacket): void {
    if (!this.snapshot.active) return;
    const laser = normalizeLaserPointerPacket({ ...packet, userId: this.localUserId, displayName: this.localDisplayName });
    if (!laser) return;
    if (this.snapshot.role === 'host') this.broadcastFromHost({ type: 'LASER_POINTER', packet: laser });
    else this.sendFromGuestToHost({ type: 'LASER_POINTER', packet: laser }, false);
  }

  /** Claim / release / transfer / lock a layer. The host decides (and may force a takeover). */
  public async requestLayerAcl(layerId: string, action: P2PLayerAclAction, targetUserId?: string): Promise<P2PLayerCheck> {
    if (this.snapshot.myPermission === 'viewer') return { ok: false, reason: 'not_allowed' };
    if (!this.snapshot.active) return { ok: false, reason: 'not_allowed' };
    if (this.snapshot.role === 'host') {
      return this.applyAclAsHost(layerId, action, this.localUserId, this.localDisplayName, true, targetUserId);
    }
    this.sendFromGuestToHost({ type: 'OP_LAYER_ACL_REQ', senderPeerId: this.snapshot.localPeerId, senderUserId: this.localUserId, layerId, action, targetUserId });
    return { ok: true };
  }

  private async applyAclAsHost(
    layerId: string,
    action: P2PLayerAclAction,
    userId: string,
    displayName: string,
    isHost: boolean,
    targetUserId?: string
  ): Promise<P2PLayerCheck> {
    if (!this.authority) return { ok: false, reason: 'not_allowed' };
    const layer = this.authority.getLayers().find((l) => l.id === layerId);
    const memberUserIds = this.authority.getMembers().map((m) => m.userId).concat(this.localUserId);
    const res = resolveP2PLayerAcl(layer, action, { userId, isHost }, { targetUserId, memberUserIds });
    if (!res.ok) return res;
    const syncPacket = this.authority.applyLayerAcl(userId, displayName, layerId, res.patch);
    if (!syncPacket) return { ok: false, reason: 'missing' };
    this.emitSnapshot({ hostSeq: syncPacket.seq });
    if (this.localCanvasId && this.bridge) {
      await this.bridge.applyRemoteLayersSync(this.localCanvasId, syncPacket.layers, { action: 'update', affectedLayerId: layerId });
    }
    this.broadcastFromHost(syncPacket);
    return { ok: true };
  }

  private rejectRequest(link: PeerLink, requestType: P2PRejectedPacket['requestType'], layerId: string, reason: P2PLayerDenyReason): void {
    void this.sendPacketToLink(link, { type: 'OP_REJECTED', requestType, layerId, reason }).catch(() => {});
  }

  private ackTilePatch(link: PeerLink, packet: P2PTilePatch, seq: number, tiles?: TileData[]): void {
    const ack: P2PStarPacket = { type: 'TILE_ACK', layerId: packet.layerId, clientOpId: packet.clientOpId!, seq, ...(tiles ? { tiles } : null) };
    if (link.syncing) link.queuedDuringSync.push(ack);
    else void this.sendPacketToLink(link, ack).catch(() => {});
  }

  /** Refuses a stroke and sends the member the host's copy of the tiles it touched, so it snaps back */
  private async rejectTilePatch(
    link: PeerLink,
    packet: Extract<P2PStarPacket, { type: 'OP_TILE_PATCH' }>,
    reason: P2PLayerDenyReason
  ): Promise<void> {
    let revertTiles: TileData[] = [];
    try {
      const hostTiles = this.bridge ? await this.bridge.exportLayerTiles(packet.layerId, this.localCanvasId ?? undefined) : [];
      const byKey = new Map(hostTiles.map((t) => [`${t.col},${t.row}`, t]));
      revertTiles = packet.tiles.map((t) => byKey.get(`${t.col},${t.row}`) ?? {
        col: t.col,
        row: t.row,
        width: t.width,
        height: t.height,
        compression: 'raw' as const,
        data: new Uint8Array(t.width * t.height * 4),
      });
    } catch (err) {
      console.warn('[P2PStar] Could not read tiles to revert a refused stroke:', err);
    }
    void this.sendPacketToLink(link, {
      type: 'OP_REJECTED',
      requestType: 'OP_TILE_PATCH',
      layerId: packet.layerId,
      reason,
      clientOpId: packet.clientOpId,
      revertTiles,
    }).catch(() => {});
  }

  private normalizeChat(raw: ChatMessage): ChatMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, CHAT_TEXT_MAX) : '';
    const attachment = raw.attachment == null ? null : normalizeChatAttachment(raw.attachment);
    if (raw.attachment != null && !attachment) return null;
    if (!text && !attachment) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.length <= 64 ? raw.id : `msg_${Math.random().toString(36).slice(2, 10)}`,
      canvasId: typeof raw.canvasId === 'string' ? raw.canvasId : this.localCanvasId ?? 'p2p',
      userId: String(raw.userId ?? '').slice(0, 128),
      displayName: String(raw.displayName ?? 'Painter').slice(0, 40),
      avatarUrl: null,
      color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : '#22D3EE',
      text,
      timestamp: Date.now(),
      ...(attachment ? { attachment } : {}),
    };
  }

  /** Host side: the sender's identity comes from its connection, and pictures are rate limited */
  private acceptChatFromPeer(raw: ChatMessage, link: PeerLink): ChatMessage | null {
    const message = this.normalizeChat({ ...raw, userId: link.userId, displayName: link.displayName });
    if (!message) return null;
    if (message.attachment) {
      const now = Date.now();
      const recent = (this.chatAttachmentLog.get(link.peerId) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= P2P_CHAT_ATTACHMENTS_PER_MINUTE) return null;
      recent.push(now);
      this.chatAttachmentLog.set(link.peerId, recent);
    }
    return message;
  }

  private roomStatePacket(state: P2PSharedRoomState): P2PStarPacket {
    if (state.kind === 'swatches') return { type: 'ROOM_SWATCHES_STATE', swatches: state.swatches };
    if (state.kind === 'grid') return { type: 'ROOM_GRID_STATE', grid: state.grid };
    if (state.kind === 'scene3d') return { type: 'ROOM_SCENE3D_STATE', scene: state.scene };
    return { type: 'ROOM_REF_BOARD_STATE', board: state.board };
  }

  private acceptRoomState(packet: P2PStarPacket): P2PSharedRoomState {
    if (packet.type === 'ROOM_SWATCHES_STATE') {
      this.roomShared.swatches = normalizeRoomSwatches(packet.swatches);
      return { kind: 'swatches', swatches: this.roomShared.swatches };
    }
    if (packet.type === 'ROOM_GRID_STATE') {
      this.roomShared.grid = normalizeGridConfig(packet.grid);
      return { kind: 'grid', grid: this.roomShared.grid };
    }
    if (packet.type === 'ROOM_SCENE3D_STATE') {
      // Kept as sent (each painter normalizes it on arrival); too big or not an object is dropped
      const scene = acceptSharedScene3D(packet.scene);
      if (scene !== undefined) this.roomShared.scene3d = scene;
      return { kind: 'scene3d', scene: this.roomShared.scene3d ?? null };
    }
    if (packet.type !== 'ROOM_REF_BOARD_STATE') throw new Error(`not a room state packet: ${packet.type}`);
    this.roomShared.board = normalizeReferenceBoard(packet.board);
    return { kind: 'board', board: this.roomShared.board };
  }

  private dispatchChat(message: ChatMessage): void {
    for (const cb of this.chatListeners) {
      try { cb(message); } catch (err) { console.warn('[P2PStarSession] chat listener error:', err); }
    }
  }

  private dispatchLaser(packet: LaserPointerPacket): void {
    for (const cb of this.laserListeners) {
      try { cb(packet); } catch (err) { console.warn('[P2PStarSession] laser listener error:', err); }
    }
  }

  private dispatchRoomState(state: P2PSharedRoomState): void {
    for (const cb of this.roomStateListeners) {
      try { cb(state); } catch (err) { console.warn('[P2PStarSession] room state listener error:', err); }
    }
  }

  // ==================== 3D 圖層與 3D 上色 ====================

  private asked3D = new Map<number, (answer: Room3DAnswer | null) => void>();
  private next3D = 1;
  private room3DListeners = new Set<(msg: Room3DMessage) => void>();
  /** Host: answers for the room (scene3dSync) */
  public answerFor3D: ((msg: Room3DMessage, peerId: string) => Promise<Room3DAnswer>) | null = null;

  public onRoom3D(cb: (msg: Room3DMessage) => void): () => void {
    this.room3DListeners.add(cb);
    return () => this.room3DListeners.delete(cb);
  }

  /** Member: asks the host. Null: no answer came */
  public ask3D(msg: Room3DMessage): Promise<Room3DAnswer | null> {
    if (!this.snapshot.active || this.snapshot.role !== 'guest') return Promise.resolve(null);
    const id = this.next3D++;
    return new Promise((resolve) => {
      const done = (answer: Room3DAnswer | null) => { clearTimeout(timer); this.asked3D.delete(id); resolve(answer); };
      const timer = setTimeout(() => done(null), 30_000);
      this.asked3D.set(id, done);
      this.sendFromGuestToHost({ type: 'ROOM_3D_ASK', id, msg }, false);
    });
  }

  public tell3D(msg: Room3DMessage, except?: string | null): void {
    if (this.snapshot.active && this.snapshot.role === 'host') this.broadcastFromHost({ type: 'ROOM_3D', msg }, except ?? undefined);
  }

  private async answer3D(link: PeerLink, id: number, raw: unknown): Promise<void> {
    if (this.snapshot.role !== 'host') return;
    const msg = normalizeRoom3DMessage(raw);
    const layerId = msg?.t === 'layer' || msg?.t === 'paint' ? msg.layerId : null;
    const paint = layerId && this.authority ? canP2PPaintLayer(this.authority.getLayers(), layerId, link.userId) : null;
    const answer: Room3DAnswer = msg && this.answerFor3D && (!paint || paint.ok || paint.reason === 'missing')
      ? await this.answerFor3D(msg, link.peerId).catch(() => ({ ok: false as const, why: 'later' as const }))
      : { ok: false, why: 'denied' };
    await this.sendPacketToLink(link, { type: 'ROOM_3D_ANSWER', id, answer }).catch(() => {});
  }

  // ==================== 圖層附件 ====================

  /** Asks the room for an attachment; it lands in the attachment store. Ask again if it does not come */
  public requestAttachment(hash: string): void {
    if (!this.snapshot.active || !isAttachmentHash(hash)) return;
    this.wantedAttachments.add(hash);
    const packet: P2PStarPacket = { type: 'ATTACHMENT_REQ', hash };
    if (this.snapshot.role === 'host') this.broadcastFromHost(packet);
    else this.sendFromGuestToHost(packet, false);
  }

  private async answerAttachmentRequest(link: PeerLink, hash: string): Promise<void> {
    if (!isAttachmentHash(hash)) return;
    const data = await layerAttachments.get(hash);
    if (data) {
      void this.sendPacketToLink(link, { type: 'ATTACHMENT_DATA', hash, data }).catch(() => {});
      return;
    }
    if (this.snapshot.role !== 'host') return;
    // The host passes the question on, and the answer back
    const waiting = this.attachmentWaiters.get(hash) ?? new Set<string>();
    if (!this.attachmentWaiters.has(hash) && this.attachmentWaiters.size >= 256) return;
    waiting.add(link.peerId);
    this.attachmentWaiters.set(hash, waiting);
    this.broadcastFromHost({ type: 'ATTACHMENT_REQ', hash }, link.peerId);
  }

  private async receiveAttachment(hash: string, data: Uint8Array): Promise<void> {
    const waiting = this.attachmentWaiters.get(hash);
    if (!waiting && !this.wantedAttachments.has(hash)) return;
    if (!(data instanceof Uint8Array) || !(await layerAttachments.accept(hash, data))) return;
    this.wantedAttachments.delete(hash);
    this.attachmentWaiters.delete(hash);
    for (const peerId of waiting ?? []) {
      const link = this.peers.get(peerId);
      if (link) void this.sendPacketToLink(link, { type: 'ATTACHMENT_DATA', hash, data }).catch(() => {});
    }
  }

  // ==================== 底層發送與鎖定管理 ====================

  private broadcastFromHost(packet: P2PStarPacket, excludePeerId?: string): void {
    for (const [peerId, link] of this.peers) {
      if (peerId === excludePeerId || link.admission === 'pending' || link.admission === 'rejected') continue;
      if (link.syncing && (packet.type === 'OP_TILE_PATCH' || packet.type === 'LAYERS_SYNC')) {
        link.queuedDuringSync.push(packet);
        continue;
      }
      if (link.dc?.readyState === 'open') {
        void this.sendPacketToLink(link, packet).catch(() => {});
      }
    }
  }

  private hostLink(): PeerLink | null {
    return (this.snapshot.hostPeerId ? this.peers.get(this.snapshot.hostPeerId) : null) ??
      Array.from(this.peers.values())[0] ??
      null;
  }

  private sendFromGuestToHost(packet: P2PStarPacket, queueIfReconnecting = true): void {
    const hostLink = this.hostLink();
    if (hostLink?.dc?.readyState === 'open') {
      void this.sendPacketToLink(hostLink, packet).catch(() => {
        if (queueIfReconnecting && this.guestPendingOutbound.length < 120) {
          this.guestPendingOutbound.push(packet);
        }
      });
    } else if (queueIfReconnecting && this.snapshot.status === 'reconnecting' && this.guestPendingOutbound.length < 120) {
      this.guestPendingOutbound.push(packet);
    }
  }

  private async sendPacketToLink(link: PeerLink, packet: P2PStarPacket | (() => Promise<P2PStarPacket>)): Promise<void> {
    const job = link.outboundQueue.then(async () => {
      const message = typeof packet === 'function' ? await packet() : packet;
      if (link.admission !== 'accepted' && message.type !== 'HOST_KICKED' && message.type !== 'PONG') return;
      if (!link.dc || link.dc.readyState !== 'open') return;
      const msgId = this.nextMessageId++;
      const result = await sendChunkedWithBackpressure(link.dc, msgId, message);
      this.emitSnapshot({ bytesSent: this.snapshot.bytesSent + result.wireBytesSent });
    });
    link.outboundQueue = job.catch(() => {});
    await job;
  }

  private acquireSyncBusyLock(canvasTitle: string, totalTiles: number): void {
    this.releaseSyncBusyLock();
    this.syncBusyHandle = canvasBusyLock.acquire({
      reason: 'room-hydrate',
      messageKey: 'roomHydrate',
      progress: totalTiles > 0 ? 0 : null,
      detail: canvasTitle || 'P2P',
      timeoutMs: 30_000,
      onCancel: () => {
        void this.leaveRoom({ notifyPeers: false, preserveBanner: false });
      },
    });
  }

  private releaseSyncBusyLock(): void {
    if (this.syncBusyHandle) {
      this.syncBusyHandle.release();
      this.syncBusyHandle = null;
    }
  }

  private cleanupPeerLink(link: PeerLink): void {
    link.admission = 'rejected';
    this.clearReconnectCountdown(link);
    link.reassembler.clear();
    if (link.dc) {
      link.dc.onopen = null;
      link.dc.onclose = null;
      link.dc.onerror = null;
      link.dc.onmessage = null;
      try {
        link.dc.close();
      } catch {
        // ignore
      }
      link.dc = null;
    }
    link.pc.onicecandidate = null;
    link.pc.oniceconnectionstatechange = null;
    link.pc.onconnectionstatechange = null;
    link.pc.ondatachannel = null;
    try {
      link.pc.close();
    } catch {
      // ignore
    }
  }
}
