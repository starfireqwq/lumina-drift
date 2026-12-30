import type { CanvasMode } from '@atelier/shared';
import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { io as socketIO, Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import { loadCurrentShot } from '../services/shotStore';
import {
  addRoomSwatch as addRoomSwatchHelper,
  applyRoomPollVote,
  applyRoomTimerAction,
  tileSocketParser,
  calculatePainterLevel,
  chunkTilesForStreaming,
  CanvasGridConfig,
  CanvasModel,
  CanvasSticker,
  ChatMessage,
  type ChatLayerAttachment,
  type LaserPointerPacket,
  normalizeLaserPointerPacket,
  claimGridSlot as claimGridSlotHelper,
  closeRoomPoll as closeRoomPollHelper,
  createDefaultGridConfig,
  createDefaultReferenceBoard,
  createRoomPoll as createRoomPollHelper,
  CursorPacket,
  estimateTilePayloadBytes,
  FollowStatePacket,
  LayerModel,
  MAX_ROOM_REFERENCE_ITEMS,
  MemberPresence,
  MemberToolUpdatePacket,
  MemberViewportPacket,
  normalizeGridConfig,
  normalizeReferenceBoard,
  normalizeReferenceItem,
  normalizeRoomPollState,
  normalizeRoomSwatches,
  normalizeRoomTimerState,
  OfflineMemberInfo,
  OpBroadcastPacket,
  OpRejectedPacket,
  PainterLevelInfo,
  PRESENCE_IDLE_AFTER_MS,
  PresenceUpdatePacket,
  PreviewDabPacket,
  releaseGridSlot as releaseGridSlotHelper,
  removeRoomSwatch as removeRoomSwatchHelper,
  RoomCollabStateSnapshot,
  RoomMemberInfo,
  RoomPollState,
  RoomReferenceBoardState,
  RoomReferenceItem,
  RoomKnockRequest,
  RoomStatePacket,
  RoomSwatch,
  RoomTimerAction,
  RoomTimerState,
  STREAM_CHUNK_BYTES_CONSTRAINED,
  STREAM_CHUNK_BYTES_DESKTOP,
  STREAM_MAX_TILES_CONSTRAINED,
  STREAM_MAX_TILES_DESKTOP,
  TileData,
  TilePatchPacket,
  TileStreamBackpressureController,
  ViewportCameraState,
  normalizeRoom3DMessage,
  type Room3DAnswer,
} from '@atelier/shared';
import { detectRgba16fSupport } from '../engine/color/highColorDepth';
import { detectConstrainedDevice } from '../engine/gpuProfile';
import { useAuth } from './AuthContext';
import { atelierAlert, atelierConfirm } from '../components/atelierDialogStore';
import { ApiService } from '../services/api';
import { LOCAL_ARTIST_ID, OfflineSessionStore } from '../services/offlineStore';
import { sessionJournal } from '../services/sessionJournal';
import { UnsyncedOutbox, indexedDbOutboxStorage, type OutboxRow, type OutboxScope } from '../services/unsyncedOutbox';
import { currentTranslations } from '../locales';
import { VoiceChatManager, VoiceChatState } from '../engine/VoiceChatManager';
import { packTileBases } from '../engine/commitWorkers';
import { P2PTileManager, P2PStats } from '../engine/P2PTileManager';
import { ownTilePatchConfirmation, vectorPatch } from '../engine/p2p/p2pStarProtocol';
import { P2PStarSession, type OwnTilePatch, type P2PRoomSnapshot, type P2PSharedRoomState } from '../engine/p2p/P2PStarSession';
import { getUserColor } from '../utils/userColors';
import { sharedRoomFromLocation } from '../utils/serverLinks';
import { resolveInitialActiveCanvasId, sanitizeOnlineGuestName } from '../utils/roomJoinGuard';
import { loadOfflineCollabState, saveOfflineCollabState } from '../utils/collabLocalStore';
import { scene3dSync } from '../engine/reference3d/scene3dSync';

export interface EventLogItem {
  id: string;
  time: string;
  type: 'OP' | 'MEMBER' | 'CURSOR' | 'ERROR' | 'LAYER';
  message: string;
  color?: string;
}

type TilePatchMeta = Pick<TilePatchPacket, 'targetOpSeq' | 'historyTiles'> & {
  baseSeq?: number;
  clientOpId?: string;
  layerType?: LayerModel['layerType'];
  /** The same tiles before the edit */
  before?: TileData[];
};

/** A large edit is streamed in parts whose ids end in _c1, _c2, … */
const wholeEditId = (clientOpId: string) => clientOpId.replace(/_c\d+$/, '');

/** Delay of one other painter's live previews (ms, last ~200 packets) */
export interface PreviewLatencyStat {
  socketId: string;
  userId: string;
  p50: number;
  p95: number;
  last: number;
  count: number;
}

export interface SocketTelemetrySnapshot {
  eventLogs: EventLogItem[];
  personalStrokes: number;
  totalCanvasStrokes: number;
  painterLevel: PainterLevelInfo;
  p2pStats: P2PStats;
  memberStats: Map<string, MemberStat>;
}

/** Live per-user figures that change with every op (drawTimeMs: on the active canvas) */
export interface MemberStat {
  strokeCount: number;
  level: number;
  drawTimeMs?: number;
}

interface SocketTelemetryContextValue {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => SocketTelemetrySnapshot;
  clearLogs: () => void;
}

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
  activeCanvasId: string | null;
  members: RoomMemberInfo[];
  roomHighColorDepthEditable?: boolean;
  /** Members of the active canvas with no connected tab, most recently seen first */
  offlineMembers: OfflineMemberInfo[];
  // Live, high-rate streams bypass React state: re-rendering every consumer (the whole workspace)
  // on each cursor / preview packet starved the main thread once several painters drew at once
  getRemoteCursors: () => Map<string, CursorPacket>;
  subscribeRemoteCursors: (cb: () => void) => () => void;
  subscribePreviewDabs: (cb: (packet: PreviewDabPacket) => void) => () => void;
  /** How late other painters' live previews arrive (server clock, so device clocks do not matter) */
  getPreviewLatency: () => PreviewLatencyStat[];
  /** Called as soon as remote ops are queued (drain them with takeBroadcastOps) */
  subscribeOps: (cb: () => void) => () => void;
  takeBroadcastOps: () => OpBroadcastPacket[]; // drains every remote op received since the last call
  /** Latest canvas op sequence number observed by this client */
  getLatestSeq: () => number;
  /** Set while a direct room (P2PStarSession.getTileOrder) or the server merges and confirms the edits of this canvas */
  getTileOrder: (canvasId: string | null | undefined) => { room: string; baseSeq: number } | null;
  /** Called when the server assigns a seq number to an op this socket committed */
  subscribeOwnOpSeq: (cb: (clientOpId: string, seq: number, layerId: string) => void) => () => void;
  layerUpdateEvent: { layer: LayerModel; action: string; byUser: string } | null;
  stickers: CanvasSticker[];
  voiceState: VoiceChatState;
  p2pTileManager: P2PTileManager;
  joinCanvas: (canvasId: string) => void;
  getActiveCanvasId: () => string | null;
  clearActiveCanvas: () => void;
  emitCursor: (x: number, y: number, isDrawing?: boolean, brushSize?: number) => void;
  emitPreviewDab: (
    layerId: string,
    dabs: Array<{ x: number; y: number; pressure: number }>,
    color: string,
    brushSize: number,
    opacity?: number,
    isEraser?: boolean,
    quickShapePreviewId?: number
  ) => void;
  /** `before`: the payload's tiles before the edit */
  commitOp: (layerId: string, opType: string, payload: unknown, before?: TileData[]) => void;
  flushCanvasWrites: () => Promise<void>;
  commitTilePatch: (
    layerId: string,
    tiles: TileData[],
    isUndo?: boolean,
    actionDesc?: string,
    meta?: TilePatchMeta
  ) => void;
  releaseLayer: (layerId: string) => void;
  claimLayer: (layerId: string, force?: boolean) => void;
  transferLayer: (layerId: string, targetUserId: string) => void;
  reorderLayer: (layerId: string, newSortOrder: number) => void;
  reorderLayersList: (layerIds: string[]) => void;
  layersSyncEvent: { canvasId: string; layers: LayerModel[] } | null;
  /** Someone in the room resized the canvas: the workspace rebuilds at this size */
  /** offsetX, offsetY: how far the picture moved */
  canvasResizedEvent: { canvasMode?: CanvasMode; canvasId: string; width: number; height: number; shifted?: boolean; offsetX?: number; offsetY?: number } | null;
  canvasCreatedEvent: { canvas: CanvasModel; byUser: string } | null;
  canvasUpdatedEvent: { canvasId: string; title: string; bgColor: string; accessMode: string; hasPassword?: boolean; updatedAt: number; byUser: string } | null;
  canvasDeletedEvent: { canvasId: string } | null;
  addSticker: (sticker: Omit<CanvasSticker, 'id' | 'createdAt'>) => void;
  updateSticker: (stickerId: string, updates: Partial<CanvasSticker>) => void;
  removeSticker: (stickerId: string) => void;
  joinVoice: () => Promise<void>;
  setVoiceInputDevice: (id: string) => Promise<void>;
  setVoiceOutputDevice: (id: string) => Promise<void>;
  leaveVoice: () => void;
  toggleVoiceMute: () => boolean;
  adminForceMuteVoice?: (targetSocketId: string, targetUserId?: string) => void;
  adminKickVoice?: (targetSocketId: string, targetUserId?: string) => void;
  chatMessages: ChatMessage[];
  /** Text and / or a layer picture; P2P rooms relay through the host. Returns false when nothing was sent. */
  sendChatMessage: (text: string, attachment?: ChatLayerAttachment | null) => boolean;
  /** M2 laser pointer: sends one slice of the local trail to the room (Socket.IO or P2P) */
  sendLaserPointer: (packet: Omit<LaserPointerPacket, 'canvasId' | 'userId' | 'displayName'>) => void;
  subscribeLaserPointer: (cb: (packet: LaserPointerPacket) => void) => () => void;
  serverUrl: string;
  reconnectServer: (newServerUrl?: string) => void;
  /** Set when the server refused the active canvas for a missing / wrong room password */
  roomAccessError: { canvasId: string; code: 'PASSWORD_REQUIRED' | 'PASSWORD_INVALID' | 'WHITELIST_REQUIRED' | 'ROOM_FULL' | 'ROOM_BANNED' | 'APPROVAL_REQUIRED'; message: string } | null;
  pendingKnocks: RoomKnockRequest[];
  myKnockPending: RoomKnockRequest | null;
  myKnockRejectedCanvasId: string | null;
  roomKickedEvent: { canvasId: string; code: string; message: string; at: number } | null;
  clearRoomKickedEvent: () => void;
  refreshPendingKnocks: (canvasId: string) => Promise<void>;
  /** Retries joining a password room; the password is kept for reconnects in this tab */
  unlockRoom: (canvasId: string, password: string) => void;
  // Phase 5 (Collab 2.0): Follow Camera, Tool Presence, Grid Slots, Room Swatches & Reference Board
  followingUserId: string | null;
  followersByTarget: Record<string, string[]>;
  roomGrid: CanvasGridConfig;
  roomSwatches: RoomSwatch[];
  roomReferenceBoard: RoomReferenceBoardState;
  collabError: { code: string; scope: string; message: string; at: number } | null;
  getMemberCameras: () => Map<string, ViewportCameraState>;
  subscribeMemberViewport: (cb: (packet: MemberViewportPacket) => void) => () => void;
  emitViewportSync: (camera: ViewportCameraState, activeTool?: string) => void;
  emitMemberTool: (activeTool: string) => void;
  setFollowTarget: (targetUserId: string | null) => void;
  updateGridConfig: (patch: { enabled?: boolean; rows?: number; cols?: number; showLabels?: boolean; clearSlots?: boolean }) => void;
  claimGridSlot: (slotIndex: number, label?: string, force?: boolean) => void;
  releaseGridSlot: (slotIndex: number) => void;
  addRoomSwatch: (hex: string, name?: string) => void;
  removeRoomSwatch: (swatchId: string) => void;
  addRoomRefItem: (item: {
    title?: string;
    imageDataUrl: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    scale?: number;
  }) => void;
  updateRoomRefItem: (itemId: string, updates: Partial<RoomReferenceItem>) => void;
  removeRoomRefItem: (itemId: string) => void;
  setRoomRefBoardLocked: (lockedByAdmin: boolean) => void;
  // Phase 2.5: Serverless WebRTC P2P Star Room
  p2pStarSession: P2PStarSession;
  p2pRoom: P2PRoomSnapshot;
  enqueueP2PRemoteOp: (op: OpBroadcastPacket) => void;
  emitP2PRemoteCursor: (cursor: CursorPacket) => void;
  emitP2PRemotePreviewDab: (packet: PreviewDabPacket) => void;
  emitP2PLayersSync: (canvasId: string, layers: LayerModel[]) => void;
  // Phase 3.1: Room Floating Timer & Live Poll
  roomTimer: RoomTimerState | null;
  roomPoll: RoomPollState | null;
  updateRoomTimer: (params: {
    action: RoomTimerAction;
    title?: string;
    durationSec?: number;
    soundEnabled?: boolean;
  }) => void;
  createRoomPoll: (params: {
    question: string;
    options: string[];
    multiSelect?: boolean;
    anonymous?: boolean;
    durationSec?: number | null;
  }) => void;
  voteRoomPoll: (pollId: string, optionIds: string[]) => void;
  closeRoomPoll: (pollId: string) => void;
}

// Reuse the workspace renderer. A cold join stays read-only until its context is ready.
let cachedRgba16f: boolean | undefined;
export function supportsRgba16f() {
  return (globalThis as any).__ATELIER_FORCE_DISABLE_RGBA16F__ ? false : cachedRgba16f;
}
export function probeWorkspaceRgba16f(renderer: unknown, highDepth: boolean) {
  const previous = cachedRgba16f === true;
  cachedRgba16f = detectRgba16fSupport(renderer).supported;
  if (highDepth && previous !== supportsRgba16f()) window.dispatchEvent(new Event('atelier:rgba16f-ready'));
}

const SocketContext = createContext<SocketContextType | undefined>(undefined);
const SocketTelemetryContext = createContext<SocketTelemetryContextValue | undefined>(undefined);

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user, isGuest, isLoading: authLoading } = useAuth();
  const socketRef = useRef<Socket | null>(null);
  const userRef = useRef(user);
  userRef.current = user;
  const [roomAccessError, setRoomAccessError] = useState<SocketContextType['roomAccessError']>(null);
  const [pendingKnocks, setPendingKnocks] = useState<RoomKnockRequest[]>([]);
  const [myKnockPending, setMyKnockPending] = useState<RoomKnockRequest | null>(null);
  const [myKnockRejectedCanvasId, setMyKnockRejectedCanvasId] = useState<string | null>(null);
  const [roomKickedEvent, setRoomKickedEvent] = useState<SocketContextType['roomKickedEvent']>(null);
  const knockRevision = useRef(0);
  const refreshPendingKnocks = React.useCallback(async (canvasId: string) => {
    if (canvasId !== activeCanvasIdRef.current) return;
    const revision = ++knockRevision.current;
    try {
      const knocks = await ApiService.getCanvasKnocks(canvasId);
      if (revision === knockRevision.current && canvasId === activeCanvasIdRef.current) setPendingKnocks(knocks);
    } catch { /* Keep the live queue on failure. */ }
  }, []);
  const clearRoomKickedEvent = React.useCallback(() => setRoomKickedEvent(null), []);
  const joinPayload = (canvasId: string) => {
    const password = ApiService.getRoomPassword(canvasId);
    return { canvasId, ...(password ? { password } : {}), supportsRgba16f: supportsRgba16f() === true };
  };
  const voiceManagerRef = useRef<VoiceChatManager>(null!);
  voiceManagerRef.current ??= new VoiceChatManager();

  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [activeCanvasId, setActiveCanvasId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return resolveInitialActiveCanvasId({
        isOfflineMode: OfflineSessionStore.isOfflineMode(),
        sharedRoomId: sharedRoomFromLocation(),
        savedCanvasId: localStorage.getItem('atelier_active_canvas_id'),
      });
    }
    return null;
  });
  const activeCanvasIdRef = useRef<string | null>(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  // Emitters are captured once by the canvas engine, so they must read live values through refs
  const isGuestRef = useRef<boolean>(isGuest);
  isGuestRef.current = isGuest;
  // Remote ops are queued, not held in state: React batches state updates, so two ops arriving
  // together would otherwise collapse into one and the first would never be drawn
  const opQueueRef = useRef<OpBroadcastPacket[]>([]);
  const latestSeqRef = useRef<number>(0);
  const pendingCanvasWrites = useRef(new Map<string, { socket: Socket; opId: string }>());
  const outboxRef = useRef<UnsyncedOutbox>(null!);
  outboxRef.current ??= new UnsyncedOutbox(indexedDbOutboxStorage(), sessionJournal.id);
  /** Edits a crashed session left behind, sent again: their echo must be drawn here like someone else's edit */
  const resentOpsRef = useRef(new Set<string>());
  const outboxScope = (canvasId: string): OutboxScope => ({
    origin: ApiService.getServerOrigin(),
    userId: userRef.current?.id ?? '',
    canvasId,
  });
  /** The server room whose edits are merged and confirmed by the server (see UnconfirmedTileEdits) */
  const mergingRoomRef = useRef<string | null>(null);
  /** Edits this tab sent, to recognise them in a catch-up after a dropped connection */
  const sentOpsRef = useRef(new Set<string>());
  /** Writes wait here while the tiles from before the edit are packed for one of them, so the order stays */
  const writeQueueRef = useRef<{ waiting: number; tail: Promise<void> }>({ waiting: 0, tail: Promise.resolve() });
  const sendCanvasWrite = (
    socket: Socket, event: OutboxRow['event'], canvasId: string, opId: string | undefined, packet: any,
    edit?: { before: TileData[]; tiles: TileData[] },
  ) => {
    if (opId) {
      pendingCanvasWrites.current.set(canvasId, { socket, opId });
      outboxRef.current.track(outboxScope(canvasId), event, opId, packet);
      sentOpsRef.current.add(opId);
      if (sentOpsRef.current.size > 500) sentOpsRef.current.delete(sentOpsRef.current.values().next().value!);
    }
    const queue = writeQueueRef.current;
    // Alone in the room nobody can edit at the same time
    const merges = edit && mergingRoomRef.current === canvasId && (membersRef.current.length > 1 || !socket.connected);
    if (!merges && !queue.waiting) {
      socket.emit(event, packet);
      return;
    }
    const bases = merges ? packTileBases(edit.before, edit.tiles) : null;
    queue.waiting++;
    queue.tail = queue.tail.then(async () => {
      const tileBases = await bases?.catch(() => undefined);
      const withBases = (payload: object) => (tileBases ? { ...payload, tileBases } : payload);
      socket.emit(event, event === 'op_commit' ? { ...packet, payload: withBases(packet.payload) } : withBases(packet));
    }).catch((err) => console.warn('[Socket] Edit not sent:', err)).finally(() => { queue.waiting--; });
  };
  const joinedCanvasIdRef = useRef<string | null>(null);
  const [depthState, setDepthState] = useState<{ canvasId: string; editable?: boolean } | null>(null);
  useEffect(() => {
    const refreshCapability = () => {
      const id = activeCanvasIdRef.current;
      if (id && !OfflineSessionStore.isOfflineCanvas(id) && socketRef.current?.connected) {
        socketRef.current.emit('join_canvas', joinPayload(id));
      }
    };
    window.addEventListener('atelier:rgba16f-ready', refreshCapability);
    return () => window.removeEventListener('atelier:rgba16f-ready', refreshCapability);
  }, []);
  const [members, setMembers] = useState<RoomMemberInfo[]>([]);
  const membersRef = useRef(members);
  membersRef.current = members;
  const [offlineMembers, setOfflineMembers] = useState<OfflineMemberInfo[]>([]);
  /** What this tab last reported: idle after a while without input (see the presence effect) */
  const presenceRef = useRef<MemberPresence>('online');
  const remoteCursorsRef = useRef(new Map<string, CursorPacket>());
  const cursorListenersRef = useRef(new Set<() => void>());
  const previewListenersRef = useRef(new Set<(packet: PreviewDabPacket) => void>());
  const laserListenersRef = useRef(new Set<(packet: LaserPointerPacket) => void>());
  const applyP2PRoomStateRef = useRef<(state: P2PSharedRoomState) => void>(() => {});
  const opListenersRef = useRef(new Set<() => void>());
  const ownOpSeqListenersRef = useRef(new Set<(clientOpId: string, seq: number, layerId: string) => void>());
  const memberCamerasRef = useRef(new Map<string, ViewportCameraState>());
  const memberViewportListenersRef = useRef(new Set<(packet: MemberViewportPacket) => void>());
  const viewportSyncThrottleRef = useRef<{
    lastSentAt: number;
    timer: ReturnType<typeof setTimeout> | null;
    pending: { camera: ViewportCameraState; activeTool?: string } | null;
  }>({ lastSentAt: 0, timer: null, pending: null });
  const [followingUserId, setFollowingUserId] = useState<string | null>(null);
  const followingUserIdRef = useRef<string | null>(null);
  followingUserIdRef.current = followingUserId;
  const [followersByTarget, setFollowersByTarget] = useState<Record<string, string[]>>({});
  const [roomGrid, setRoomGrid] = useState<CanvasGridConfig>(() => createDefaultGridConfig());
  const roomGridRef = useRef(roomGrid);
  roomGridRef.current = roomGrid;
  const [roomSwatches, setRoomSwatches] = useState<RoomSwatch[]>([]);
  const roomSwatchesRef = useRef(roomSwatches);
  roomSwatchesRef.current = roomSwatches;
  const [roomReferenceBoard, setRoomReferenceBoard] = useState<RoomReferenceBoardState>(() => createDefaultReferenceBoard());
  const roomReferenceBoardRef = useRef(roomReferenceBoard);
  roomReferenceBoardRef.current = roomReferenceBoard;
  const [roomTimer, setRoomTimer] = useState<RoomTimerState | null>(null);
  const roomTimerRef = useRef<RoomTimerState | null>(null);
  roomTimerRef.current = roomTimer;
  const [roomPoll, setRoomPoll] = useState<RoomPollState | null>(null);
  const roomPollRef = useRef<RoomPollState | null>(null);
  roomPollRef.current = roomPoll;
  const [collabError, setCollabError] = useState<{ code: string; scope: string; message: string; at: number } | null>(null);
  /** Same call shape as the old state setter, but only the cursor layer hears about it */
  const setRemoteCursors = (update: Map<string, CursorPacket> | ((prev: Map<string, CursorPacket>) => Map<string, CursorPacket>)) => {
    const next = typeof update === 'function' ? update(remoteCursorsRef.current) : update;
    if (next === remoteCursorsRef.current) return;
    remoteCursorsRef.current = next;
    cursorListenersRef.current.forEach((l) => l());
  };
  // Preview latency: our clock's offset to the server, and the last delays per sending socket
  const clockOffsetRef = useRef(0);
  const latencyRef = useRef(new Map<string, { userId: string; samples: number[]; at: number }>());
  const [liveStreams] = useState(() => ({
    getPreviewLatency: (): PreviewLatencyStat[] => {
      const now = Date.now();
      const out: PreviewLatencyStat[] = [];
      for (const [socketId, s] of latencyRef.current) {
        if (now - s.at > 60000 || s.samples.length === 0) continue; // only painters drawing in the last minute
        const sorted = [...s.samples].sort((a, b) => a - b);
        const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
        out.push({ socketId, userId: s.userId, p50: q(0.5), p95: q(0.95), last: s.samples[s.samples.length - 1], count: s.samples.length });
      }
      return out;
    },
    getRemoteCursors: () => remoteCursorsRef.current,

    subscribeRemoteCursors: (cb: () => void) => {
      cursorListenersRef.current.add(cb);
      return () => { cursorListenersRef.current.delete(cb); };
    },
    subscribePreviewDabs: (cb: (packet: PreviewDabPacket) => void) => {
      previewListenersRef.current.add(cb);
      return () => { previewListenersRef.current.delete(cb); };
    },
    subscribeOps: (cb: () => void) => {
      opListenersRef.current.add(cb);
      return () => { opListenersRef.current.delete(cb); };
    },
    getLatestSeq: () => latestSeqRef.current,
    getTileOrder: (canvasId: string | null | undefined) => {
      const session = p2pStarSessionRef.current;
      if (!canvasId) return null;
      if (!OfflineSessionStore.isOfflineCanvas(canvasId)) {
        return mergingRoomRef.current === canvasId ? { room: `server:${canvasId}`, baseSeq: 0 } : null;
      }
      return session.getSnapshot().canvasId === canvasId ? session.getTileOrder() : null;
    },
    subscribeOwnOpSeq: (cb: (clientOpId: string, seq: number, layerId: string) => void) => {
      ownOpSeqListenersRef.current.add(cb);
      return () => { ownOpSeqListenersRef.current.delete(cb); };
    },
    getMemberCameras: () => memberCamerasRef.current,
    subscribeMemberViewport: (cb: (packet: MemberViewportPacket) => void) => {
      memberViewportListenersRef.current.add(cb);
      return () => { memberViewportListenersRef.current.delete(cb); };
    },
  }));
  // For the browser load test (tests/load-browsers.ts), like window.__debugPixi
  (window as unknown as { __atelierLatency?: () => PreviewLatencyStat[] }).__atelierLatency = liveStreams.getPreviewLatency;

  // Status that follows every op (log lines, stroke stats, P2P) lives outside SocketContext React
  // state so busy multi-painter rooms only re-render the tiny panels that actually show telemetry.
  const p2pManagerRef = useRef<P2PTileManager>(new P2PTileManager());
  const p2pStarSessionRef = useRef<P2PStarSession>(new P2PStarSession());
  const [p2pRoom, setP2PRoom] = useState<P2PRoomSnapshot>(() => p2pStarSessionRef.current.getSnapshot());

  useEffect(() => {
    const session = p2pStarSessionRef.current;
    const unsub = session.subscribe((snap) => setP2PRoom(snap));
    const unsubTimer = session.onRoomTimerState((timer) => setRoomTimer(timer));
    const unsubPoll = session.onRoomPollState((poll) => setRoomPoll(poll));
    // v1.6.0 batch 3: P2P chat, shared swatches / grid / reference board and the laser pointer
    const unsubChat = session.onChatMessage((msg) => {
      setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-99), msg]));
    });
    const unsubState = session.onRoomSharedState((state) => applyP2PRoomStateRef.current(state));
    session.answerFor3D = (msg, from) => scene3dSync.answer3D(msg, from);
    const unsub3D = session.onRoom3D((msg) => {
      const { canvasId } = session.getSnapshot();
      if (canvasId) scene3dSync.receive3D(canvasId, msg);
    });
    // Each member keeps the room under its own local canvas id: point the trail at ours
    const unsubLaser = session.onLaserPointer((packet) => {
      const local = { ...packet, canvasId: session.getSnapshot().canvasId ?? packet.canvasId };
      laserListenersRef.current.forEach((l) => l(local));
    });
    (window as unknown as { __atelierP2P?: P2PStarSession }).__atelierP2P = session;
    return () => {
      unsub();
      unsubTimer();
      unsubPoll();
      unsubChat();
      unsubState();
      unsub3D();
      unsubLaser();
    };
  }, []);
  const telemetryListenersRef = useRef(new Set<() => void>());
  const telemetryRef = useRef<SocketTelemetrySnapshot>({
    eventLogs: [],
    personalStrokes: 0,
    totalCanvasStrokes: 0,
    painterLevel: calculatePainterLevel(0),
    p2pStats: p2pManagerRef.current.getStats(),
    memberStats: new Map(),
  });
  const notifyTelemetry = () => {
    telemetryRef.current = { ...telemetryRef.current };
    telemetryListenersRef.current.forEach((l) => l());
  };
  const uiBatchRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    logs: Array<{ type: EventLogItem['type']; message: string; color?: string }>;
    totalCanvasStrokes?: number;
    personalStrokes?: number;
    memberUpdates: Map<string, MemberStat>;
  }>({ timer: null, logs: [], memberUpdates: new Map() });
  const scheduleUiFlush = () => {
    const batch = uiBatchRef.current;
    if (batch.timer) return;
    batch.timer = setTimeout(() => {
      const { logs, totalCanvasStrokes, personalStrokes, memberUpdates } = batch;
      batch.timer = null;
      batch.logs = [];
      batch.totalCanvasStrokes = undefined;
      batch.personalStrokes = undefined;
      batch.memberUpdates = new Map();
      const cur = telemetryRef.current;
      let changed = false;
      let nextLogs = cur.eventLogs;
      if (logs.length) {
        const time = new Date().toLocaleTimeString('zh-TW', { hour12: false });
        const recent = logs.slice(-50).reverse().map((l) => ({
          id: Math.random().toString(36).slice(2),
          time,
          type: l.type,
          message: l.message,
          color: l.color,
        }));
        nextLogs = [...recent, ...cur.eventLogs].slice(0, 50);
        changed = true;
      }
      let nextTotal = cur.totalCanvasStrokes;
      if (totalCanvasStrokes !== undefined && totalCanvasStrokes !== cur.totalCanvasStrokes) {
        nextTotal = totalCanvasStrokes;
        changed = true;
      }
      let nextPersonal = cur.personalStrokes;
      let nextLevel = cur.painterLevel;
      if (personalStrokes !== undefined && personalStrokes !== cur.personalStrokes) {
        nextPersonal = personalStrokes;
        nextLevel = calculatePainterLevel(personalStrokes);
        changed = true;
      }
      let nextMembers = cur.memberStats;
      if (memberUpdates.size > 0) {
        nextMembers = new Map(cur.memberStats);
        memberUpdates.forEach((v, k) => nextMembers.set(k, v));
        changed = true;
      }
      if (changed) {
        telemetryRef.current = {
          ...cur,
          eventLogs: nextLogs,
          totalCanvasStrokes: nextTotal,
          personalStrokes: nextPersonal,
          painterLevel: nextLevel,
          memberStats: nextMembers,
        };
        telemetryListenersRef.current.forEach((l) => l());
      }
    }, 300);
  };
  const [telemetryContextValue] = useState<SocketTelemetryContextValue>(() => ({
    subscribe: (cb: () => void) => {
      telemetryListenersRef.current.add(cb);
      return () => { telemetryListenersRef.current.delete(cb); };
    },
    getSnapshot: () => telemetryRef.current,
    clearLogs: () => {
      uiBatchRef.current.logs = [];
      telemetryRef.current = { ...telemetryRef.current, eventLogs: [] };
      telemetryListenersRef.current.forEach((l) => l());
    },
  }));
  const [layerUpdateEvent, setLayerUpdateEvent] = useState<{ layer: LayerModel; action: string; byUser: string } | null>(null);
  const [layersSyncEvent, setLayersSyncEvent] = useState<{ canvasId: string; layers: LayerModel[] } | null>(null);
  const [canvasResizedEvent, setCanvasResizedEvent] = useState<SocketContextType['canvasResizedEvent']>(null);
  const [canvasCreatedEvent, setCanvasCreatedEvent] = useState<SocketContextType['canvasCreatedEvent']>(null);
  const [canvasUpdatedEvent, setCanvasUpdatedEvent] = useState<SocketContextType['canvasUpdatedEvent']>(null);
  const [canvasDeletedEvent, setCanvasDeletedEvent] = useState<SocketContextType['canvasDeletedEvent']>(null);

  // Phase 6: Stickers & Voice state
  const [stickers, setStickers] = useState<CanvasSticker[]>([]);
  const [voiceState, setVoiceState] = useState<VoiceChatState>(voiceManagerRef.current.getState());

  // Dynamic server endpoint connection
  const [currentServerUrl, setCurrentServerUrl] = useState<string>(() =>
    OfflineSessionStore.isOfflineMode() ? 'offline' : ApiService.getServerUrl()
  );
  // Realtime Text Chat Room State
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  /** The active canvas is the local copy of a live P2P room */
  const isP2PCanvas = (canvasId: string | null | undefined) => {
    const session = p2pStarSessionRef.current;
    return Boolean(canvasId) && session.isActive() && session.getSnapshot().canvasId === canvasId;
  };

  const sendChatMessage = (text: string, attachment?: ChatLayerAttachment | null): boolean => {
    if (!text.trim() && !attachment) return false;
    const cid = activeCanvasIdRef.current || activeCanvasId || 'canvas_global';
    const msgId = 'msg_' + Math.random().toString(36).substring(2, 10);
    const localMsg: ChatMessage = {
      id: msgId,
      canvasId: cid,
      userId: user?.id || 'guest',
      displayName: user?.displayName || '訪客畫師',
      avatarUrl: user?.avatarUrl || null,
      color: user?.id ? getUserColor(user.id).hex : '#6366F1',
      text: text.trim().slice(0, 500),
      timestamp: Date.now(),
      ...(attachment ? { attachment } : {}),
    };
    if (isP2PCanvas(cid)) {
      const session = p2pStarSessionRef.current;
      localMsg.userId = session.getLocalUserId();
      if (!session.sendChatMessage(localMsg)) return false;
      setChatMessages((prev) => [...prev.slice(-99), localMsg]);
      return true;
    }
    // Optimistic UI: display immediately in drawer!
    setChatMessages((prev) => [...prev.slice(-99), localMsg]);

    if (socketRef.current) {
      socketRef.current.emit('chat_message', {
        canvasId: cid,
        text: text.trim(),
        id: msgId,
        ...(attachment ? { attachment } : {}),
      });
    }
    return true;
  };

  const sendLaserPointer = (packet: Omit<LaserPointerPacket, 'canvasId' | 'userId' | 'displayName'>) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (isP2PCanvas(canvasId)) {
      p2pStarSessionRef.current.sendLaserPointer({ ...packet, canvasId });
      return;
    }
    if (OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) return;
    socketRef.current.volatile.emit('laser_pointer', { ...packet, canvasId });
  };

  const subscribeLaserPointer = (cb: (packet: LaserPointerPacket) => void) => {
    laserListenersRef.current.add(cb);
    return () => {
      laserListenersRef.current.delete(cb);
    };
  };

  const reconnectServer = (newServerUrl?: string) => {
    if (newServerUrl === 'offline') {
      OfflineSessionStore.setSessionMode('offline');
      setCurrentServerUrl('offline');
      return;
    }
    if (OfflineSessionStore.isOfflineMode()) {
      OfflineSessionStore.setSessionMode('collaborative');
      setMembers((prev) => (prev.some((m) => m.userId === LOCAL_ARTIST_ID) ? [] : prev));
    }
    if (newServerUrl !== undefined) ApiService.setServerUrl(newServerUrl);
    setCurrentServerUrl(ApiService.getServerUrl());
  };

  useEffect(() => {
    const onServerChanged = () => {
      if (!OfflineSessionStore.isOfflineMode()) setCurrentServerUrl(ApiService.getServerUrl());
    };
    window.addEventListener('atelier:server-changed', onServerChanged);
    return () => window.removeEventListener('atelier:server-changed', onServerChanged);
  }, []);

  useEffect(() => {
    voiceManagerRef.current.setP2PSession(p2pStarSessionRef.current);
    const unsub = voiceManagerRef.current.subscribe((state) => {
      setVoiceState(state);
    });
    return () => {
      unsub();
      voiceManagerRef.current.setP2PSession(null);
    };
  }, []);

  useEffect(() => {
    return p2pManagerRef.current.subscribe((stats) => {
      telemetryRef.current.p2pStats = stats;
      notifyTelemetry();
    });
  }, []);

  useEffect(() => {
    voiceManagerRef.current.setCanvasId(activeCanvasId);
    p2pManagerRef.current.setCanvas(activeCanvasId, user?.id || 'guest');
  }, [activeCanvasId, user?.id]);

  const addLog = (type: EventLogItem['type'], message: string, color?: string) => {
    uiBatchRef.current.logs.push({ type, message, color });
    if (uiBatchRef.current.logs.length > 100) uiBatchRef.current.logs.splice(0, uiBatchRef.current.logs.length - 50);
    scheduleUiFlush();
  };

  const enqueueOp = (op: OpBroadcastPacket) => {
    opQueueRef.current.push(op);
    opListenersRef.current.forEach((l) => l());
    scheduleUiFlush();
  };
  /** While a catch-up is being fetched, live edits wait for the ones that came before them */
  const catchUpRef = useRef<{ canvasId: string; held: OpBroadcastPacket[] } | null>(null);
  const enqueueRoomOp = (op: OpBroadcastPacket) => {
    if (catchUpRef.current?.canvasId === op.canvasId) catchUpRef.current.held.push(op);
    else enqueueOp(op);
  };
  /** One of our own edits as the server ordered it: its canvas hears so in turn with everyone else's edits */
  const ownConfirmation = (op: OpBroadcastPacket, clientOpId: string, tilesChanged: boolean): OpBroadcastPacket | null => {
    const tiles = (op.payload as { tiles?: TileData[] } | null)?.tiles;
    if (mergingRoomRef.current !== op.canvasId || !op.layerId || !Array.isArray(tiles)) return null;
    return ownTilePatchConfirmation(op.canvasId, op.layerId, wholeEditId(clientOpId), op.seq, tilesChanged ? tiles : [],
      { part: tiles.map(({ col, row }) => ({ col, row })), roomOrdered: false });
  };
  const takeBroadcastOps = () => opQueueRef.current.splice(0);

  useEffect(() => {
    // Wait for AuthContext to settle: connecting before /auth/me returned and again after it
    // (the user object changed) opened two sockets on every page load
    if (authLoading) {
      if (!OfflineSessionStore.isOfflineMode() && currentServerUrl !== 'offline') {
        setMembers((prev) => (prev.some((m) => m.userId === LOCAL_ARTIST_ID) ? [] : prev));
      }
      return;
    }
    if (OfflineSessionStore.isOfflineMode() || currentServerUrl === 'offline') {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      joinedCanvasIdRef.current = null;
      setRoomAccessError(null);
      setIsConnected(false);
      setMembers([
        {
          socketId: 'local_offline',
          userId: LOCAL_ARTIST_ID,
          displayName: userRef.current?.displayName || '本機畫師',
          serverRole: 'admin',
          isGuest: false,
          joinedAt: Date.now(),
          presence: 'online',
          color: '#6366F1',
        },
      ]);
      return;
    }
    setMembers((prev) => (prev.some((m) => m.userId === LOCAL_ARTIST_ID) ? [] : prev));
    // Connect to Socket.io with specified server endpoint or relative origin
    const target = currentServerUrl || '/';

    const socket = socketIO(target, {
      // A function, so every (re)connection sends the canvas that is active right now: the server
      // joins it during the handshake, before the ops buffered while offline are flushed.
      // (socket.io flushes that buffer before 'connect' fires, i.e. before join_canvas below.)
      auth: (cb) => {
        const liveId = activeCanvasIdRef.current;
        const onlineCanvasId = liveId && !OfflineSessionStore.isOfflineCanvas(liveId) ? liveId : null;
        cb({
          token: token || undefined,
          displayName: sanitizeOnlineGuestName(userRef.current?.displayName, '訪客'),
          ...(onlineCanvasId && joinPayload(onlineCanvasId)),
        });
      },
      transports: ['websocket', 'polling'],
      autoConnect: true,
      parser: tileSocketParser(socketParser), // more than 10 tiles per op, see tileSocketParser
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      // Clock offset to the server from the fastest of a few round trips (half the round trip each way)
      let best = Infinity;
      for (let i = 0; i < 5; i++) {
        setTimeout(() => {
          const t0 = Date.now();
          socket.timeout(3000).emit('time_sync', null, (err: unknown, serverNow: number) => {
            const rtt = Date.now() - t0;
            if (err || typeof serverNow !== 'number' || rtt >= best) return;
            best = rtt;
            clockOffsetRef.current = serverNow - (t0 + rtt / 2);
          });
        }, i * 200);
      }
      addLog('MEMBER', `已建立即時連線 (Socket ID: ${socket.id})`, '#10B981');
      const liveId = activeCanvasIdRef.current;
      if (liveId && !OfflineSessionStore.isOfflineCanvas(liveId)) {
        joinedCanvasIdRef.current = liveId;
        socket.emit('join_canvas', joinPayload(liveId));
      }
      voiceManagerRef.current.init(socket);
      p2pManagerRef.current.init(socket, (p2pPacket) => {
        if (p2pPacket.canvasId === activeCanvasIdRef.current) {
          enqueueOp({
            type: 'OP_BROADCAST',
            canvasId: p2pPacket.canvasId,
            seq: 0,
            userId: p2pPacket.senderUserId,
            displayName: 'P2P 畫友',
            layerId: p2pPacket.layerId,
            opType: 'TILE_PATCH',
            payload: {
              tiles: p2pPacket.tiles,
              clientOpId: p2pPacket.clientOpId,
              baseSeq: p2pPacket.baseSeq,
              ...(p2pPacket.samplePoints?.length && p2pPacket.size
                ? { samplePoints: p2pPacket.samplePoints, size: p2pPacket.size }
                : {}),
            },
            timestamp: p2pPacket.timestamp,
          });
        }
      });
    });

    socket.on('connect_error', (err) => {
      console.warn('[Socket] Connect error:', err.message);
      setIsConnected(false);
    });

    socket.on('disconnect', () => {
      setIsConnected(false);
      addLog('MEMBER', '與伺服器中斷連線', '#EF4444');
    });

    socket.on('auth_ack', (data) => {
      console.log('[Socket] Auth ACK:', data);
    });

    socket.on('chat_message', (msg: ChatMessage) => {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev.slice(-99), msg];
      });
      addLog('MEMBER', `💬 [${msg.displayName}]: ${msg.text}`, msg.color || '#6366F1');
    });

    socket.on('laser_pointer', (raw: unknown) => {
      const packet = normalizeLaserPointerPacket(raw);
      if (packet && packet.canvasId === activeCanvasIdRef.current) laserListenersRef.current.forEach((l) => l(packet));
    });

    socket.on('sticker_sync', (data: { canvasId: string; stickers: CanvasSticker[] }) => {
      setStickers(data.stickers || []);
    });

    socket.on('sticker_added', (data: { canvasId: string; sticker: CanvasSticker }) => {
      setStickers((prev) => [...prev.filter((s) => s.id !== data.sticker.id), data.sticker]);
      addLog('OP', `${data.sticker.ownerName} 釘選了「${data.sticker.title || '貼圖'}」`, '#8B5CF6');
    });

    socket.on(
      'sticker_updated',
      (data: { canvasId: string; stickerId: string; updates: Partial<CanvasSticker> }) => {
        setStickers((prev) =>
          prev.map((s) => (s.id === data.stickerId ? { ...s, ...data.updates } : s))
        );
      }
    );

    socket.on('sticker_removed', (data: { canvasId: string; stickerId: string }) => {
      setStickers((prev) => prev.filter((s) => s.id !== data.stickerId));
    });

    socket.on('collab_state_sync', (snapshot: RoomCollabStateSnapshot) => {
      if (snapshot.canvasId !== activeCanvasIdRef.current) return;
      setRoomGrid(normalizeGridConfig(snapshot.grid));
      setRoomSwatches(normalizeRoomSwatches(snapshot.swatches));
      setRoomReferenceBoard(normalizeReferenceBoard(snapshot.referenceBoard));
      setFollowersByTarget(snapshot.followersByTarget ?? {});
      const cams = new Map<string, ViewportCameraState>();
      if (snapshot.latestCameras) {
        for (const [uid, cam] of Object.entries(snapshot.latestCameras)) {
          cams.set(uid, cam);
        }
      }
      memberCamerasRef.current = cams;
    });

    socket.on('member_viewport', (packet: MemberViewportPacket) => {
      if (packet.canvasId !== activeCanvasIdRef.current) return;
      memberCamerasRef.current.set(packet.userId, packet.camera);
      if (packet.activeTool) {
        setMembers((prev) =>
          prev.some((m) => m.socketId === packet.socketId && m.activeTool !== packet.activeTool)
            ? prev.map((m) => (m.socketId === packet.socketId ? { ...m, activeTool: packet.activeTool } : m))
            : prev
        );
      }
      memberViewportListenersRef.current.forEach((cb) => cb(packet));
    });

    socket.on('member_tool_update', (packet: MemberToolUpdatePacket) => {
      if (packet.canvasId !== activeCanvasIdRef.current) return;
      setMembers((prev) =>
        prev.map((m) => (m.socketId === packet.socketId ? { ...m, activeTool: packet.activeTool } : m))
      );
    });

    socket.on('follow_state', (packet: FollowStatePacket) => {
      if (packet.canvasId !== activeCanvasIdRef.current) return;
      const map = packet.followersByTarget ?? {};
      setFollowersByTarget(map);
      // If our target left or server cleared our follow, sync local followingUserId
      const currentTarget = followingUserIdRef.current;
      const myUid = userRef.current?.id;
      if (currentTarget && myUid && !(map[currentTarget] ?? []).includes(myUid)) {
        setFollowingUserId(null);
      }
    });

    socket.on('scene3d_state', (data: { canvasId?: string; scene?: unknown }) => {
      if (!data || data.canvasId !== activeCanvasIdRef.current) return;
      scene3dSync.receive(data.canvasId, data.scene ?? null);
    });

    socket.on('room_3d', (data: { canvasId?: string; msg?: unknown }) => {
      const msg = data?.canvasId === activeCanvasIdRef.current ? normalizeRoom3DMessage(data?.msg) : null;
      if (msg) scene3dSync.receive3D(data.canvasId!, msg);
    });

    socket.on('grid_state_updated', (data: { canvasId: string; grid: CanvasGridConfig }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomGrid(normalizeGridConfig(data.grid));
    });

    socket.on('room_swatches_updated', (data: { canvasId: string; swatches: RoomSwatch[] }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomSwatches(normalizeRoomSwatches(data.swatches));
    });

    socket.on('room_ref_board_updated', (data: { canvasId: string; board: RoomReferenceBoardState }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomReferenceBoard(normalizeReferenceBoard(data.board));
    });

    socket.on('room_timer_state', (data: { canvasId: string; timer: RoomTimerState | null }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomTimer(data.timer ? normalizeRoomTimerState(data.timer) : null);
    });

    socket.on('room_poll_state', (data: { canvasId: string; poll: RoomPollState | null }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomPoll(data.poll ? normalizeRoomPollState(data.poll) : null);
    });

    socket.on('collab_error', (err: { code: string; scope: string; message: string }) => {
      setCollabError({ ...err, at: Date.now() });
      addLog('ERROR', `[${err.code}] ${err.message}`, '#F59E0B');
    });

    socket.on('room_state', (state: RoomStatePacket & { totalCanvasStrokes?: number }) => {
      if (state.canvasId === activeCanvasIdRef.current) {
        setMyKnockPending(null);
        setMyKnockRejectedCanvasId(null);
        setRoomAccessError(null);
        setDepthState({ canvasId: state.canvasId, editable: state.highColorDepthEditable });
        setMembers(state.members);
        setOfflineMembers(state.offlineMembers ?? []);
        // A (re)joined socket starts out online on the server: tell it if this tab is idle
        const mine = state.members.find((m) => m.socketId === socket.id);
        if (mine && (mine.presence ?? 'online') !== presenceRef.current) {
          socket.emit('presence', { canvasId: state.canvasId, presence: presenceRef.current });
        }

        // A rejoin after a dropped connection reports a newer seq than the last op seen here:
        // those ops were broadcast while this socket was away, so fetch exactly that gap
        const seenSeq = latestSeqRef.current;
        latestSeqRef.current = Math.max(seenSeq, state.latestSeq);
        mergingRoomRef.current = state.mergesTiles ? state.canvasId : null;
        if (seenSeq > 0 && state.latestSeq > seenSeq) {
          const catchUp = { canvasId: state.canvasId, held: catchUpRef.current?.canvasId === state.canvasId ? catchUpRef.current.held : [] };
          catchUpRef.current = catchUp;
          let reached = 0;
          ApiService.getOpsSince(state.canvasId, seenSeq)
            .then((res) => {
              if (state.canvasId !== activeCanvasIdRef.current) return;
              for (const op of res?.ops || []) {
                reached = Math.max(reached, op.seq);
                const missed: OpBroadcastPacket = { type: 'OP_BROADCAST', displayName: '', timestamp: op.createdAt, ...op };
                const id = (op.payload as any)?.clientOpId;
                const own = typeof id === 'string' && sentOpsRef.current.has(id) ? ownConfirmation(missed, id, true) : null;
                if (own) ownOpSeqListenersRef.current.forEach((l) => l(id, op.seq, op.layerId ?? ''));
                enqueueOp(own ?? missed);
              }
            })
            .catch((err) => console.warn('[Socket] Missed-op catch-up failed:', err))
            .finally(() => {
              if (catchUpRef.current !== catchUp) return;
              catchUpRef.current = null;
              for (const op of catchUp.held) if (op.seq > reached || op.seq === 0) enqueueOp(op);
            });
        }

        const nextStats = new Map<string, MemberStat>();
        for (const m of state.members) {
          if (m.strokeCount !== undefined) {
            nextStats.set(m.userId, { strokeCount: m.strokeCount, level: m.level ?? 1, drawTimeMs: m.drawTimeMs });
          }
        }
        telemetryRef.current.memberStats = nextStats;
        if (state.totalCanvasStrokes !== undefined) {
          telemetryRef.current.totalCanvasStrokes = state.totalCanvasStrokes;
        }
        const myMem = state.members.find((m) => m.userId === user?.id);
        if (myMem?.strokeCount !== undefined) {
          telemetryRef.current.personalStrokes = myMem.strokeCount;
          telemetryRef.current.painterLevel = calculatePainterLevel(myMem.strokeCount);
        }
        notifyTelemetry();
        p2pManagerRef.current.syncRoomMembers(state.members.map((m) => m.socketId));

        // Purge obsolete remote cursors from members who left / logged in with new identity
        const activeUserIds = new Set(state.members.map((m) => m.userId));
        setRemoteCursors((prev) => {
          let changed = false;
          const next = new Map(prev);
          for (const uid of next.keys()) {
            if (!activeUserIds.has(uid) || uid === user?.id) {
              next.delete(uid);
              changed = true;
            }
          }
          return changed ? next : prev;
        });

        addLog('MEMBER', `房間狀態更新：目前在線人數 ${state.members.length} 人`, '#3B82F6');
      }
    });

    socket.on('cursor_remove', (data: { canvasId: string; userId: string }) => {
      if (data.canvasId === activeCanvasIdRef.current) {
        setRemoteCursors((prev) => {
          if (!prev.has(data.userId)) return prev;
          const next = new Map(prev);
          next.delete(data.userId);
          return next;
        });
      }
    });

    socket.on(
      'stroke_stats_update',
      (data: {
        canvasId: string;
        userId: string;
        strokeCount: number;
        level: number;
        totalCanvasStrokes: number;
        drawTimeMs?: number;
      }) => {
        if (data.canvasId === activeCanvasIdRef.current) {
          const batch = uiBatchRef.current;
          batch.totalCanvasStrokes = data.totalCanvasStrokes;
          if (data.userId === user?.id) {
            batch.personalStrokes = data.strokeCount;
          }
          const drawTimeMs = data.drawTimeMs
            ?? batch.memberUpdates.get(data.userId)?.drawTimeMs
            ?? telemetryRef.current.memberStats.get(data.userId)?.drawTimeMs;
          batch.memberUpdates.set(data.userId, { strokeCount: data.strokeCount, level: data.level, drawTimeMs });
          scheduleUiFlush();
        }
      }
    );

    socket.on('presence_update', (p: PresenceUpdatePacket) => {
      if (p.canvasId !== activeCanvasIdRef.current) return;
      setMembers((prev) => prev.map((m) => (m.socketId === p.socketId ? { ...m, presence: p.presence } : m)));
    });

    socket.on('cursor', (cursor: CursorPacket) => {
      if (cursor.canvasId === activeCanvasIdRef.current && cursor.userId !== user?.id) {
        remoteCursorsRef.current.set(cursor.userId, cursor);
        cursorListenersRef.current.forEach((l) => l());
      }
    });

    // A busy link gets several painters' previews merged into one message (server: sendPreview)
    socket.on('preview_batch', (packets: PreviewDabPacket[]) => {
      if (Array.isArray(packets)) packets.forEach(onPreview);
    });
    socket.on('preview_dab', (packet: PreviewDabPacket) => onPreview(packet));
    function onPreview(packet: PreviewDabPacket) {
      if (packet?.canvasId === activeCanvasIdRef.current) {
        previewListenersRef.current.forEach((l) => l(packet));
        if (typeof packet.sentAt === 'number') {
          const key = packet.socketId ?? packet.userId;
          const s = latencyRef.current.get(key) ?? { userId: packet.userId, samples: [], at: 0 };
          s.samples.push(Math.max(0, Date.now() + clockOffsetRef.current - packet.sentAt));
          if (s.samples.length > 200) s.samples.shift();
          s.at = Date.now();
          latencyRef.current.set(key, s);
        }
      }
    }

    socket.on('op_broadcast', (op: OpBroadcastPacket) => {
      const pending = pendingCanvasWrites.current.get(op.canvasId);
      if (pending?.socket === socket && op.socketId === socket.id && pending.opId === (op.payload as any)?.clientOpId) {
        pendingCanvasWrites.current.delete(op.canvasId);
      }
      const echoedId = op.userId === userRef.current?.id ? (op.payload as any)?.clientOpId : undefined;
      if (typeof echoedId === 'string') outboxRef.current.ack(op.canvasId, echoedId);
      const resent = typeof echoedId === 'string' && resentOpsRef.current.delete(echoedId);
      if (op.canvasId === activeCanvasIdRef.current) {
        latestSeqRef.current = Math.max(latestSeqRef.current, op.seq);
        // Skip our own echo by socket, not by user: the same account on a second device must sync
        if (op.socketId !== socket.id || resent) {
          enqueueRoomOp(op);
        } else {
          const clientOpId = (op.payload as any)?.clientOpId;
          if (typeof clientOpId === 'string' && op.seq > 0) {
            ownOpSeqListenersRef.current.forEach((l) => l(clientOpId, op.seq, op.layerId ?? ''));
            const own = ownConfirmation(op, clientOpId, op.tilesMerged === true);
            if (own) enqueueRoomOp(own);
          }
        }
        addLog(
          'OP',
          `#${op.seq} [${op.opType}] 來自 ${op.displayName}`,
          '#F59E0B'
        );
      }
    });

    socket.on('checkpoint_created', (data: { canvasId: string; seq: number; snapshotId: string; timestamp: number }) => {
      if (data.canvasId === activeCanvasIdRef.current) {
        addLog('OP', `[檢查點快照] 畫布已自動產生增量快照 #${data.seq}`, '#10B981');
      }
    });

    socket.on('layer_updated', (data: { canvasId: string; layer: LayerModel; action: string; byUser: string }) => {
      if (data.canvasId === activeCanvasIdRef.current) {
        setLayerUpdateEvent(data);
        if (data.action === 'create' || data.action === 'update') return;
        const actionText =
          data.action === 'release'
            ? '已釋放圖層為所有人皆可拿取'
            : data.action === 'force_claim'
            ? '管理員強制接管了圖層'
            : '已接管圖層';
        addLog(
          'LAYER',
          `[圖層異動] ${data.byUser} ${actionText}「${data.layer.name}」`,
          '#A855F7'
        );
      }
    });

    socket.on('layers_sync', (data: { canvasId: string; layers: LayerModel[] }) => {
      if (data.canvasId === activeCanvasIdRef.current) {
        setLayersSyncEvent(data);
        addLog('LAYER', `[圖層同步] 圖層堆疊順序已更新 (共 ${data.layers.length} 層)`, '#10B981');
      }
    });

    socket.on('canvas_resized', (data: NonNullable<SocketContextType['canvasResizedEvent']>) => {
      setCanvasResizedEvent(data);
      addLog('LAYER', `[畫布] 尺寸已調整為 ${data.width}×${data.height}`, '#10B981');
    });

    socket.on('canvas_created', setCanvasCreatedEvent);
    socket.on('canvas_updated', setCanvasUpdatedEvent);
    socket.on('canvas_deleted', setCanvasDeletedEvent);

    socket.on('op_rejected', (rej: OpRejectedPacket) => {
      outboxRef.current.reject(rej.canvasId);
      // Nothing more will come for this edit
      if (rej.layerId && rej.clientOpId && rej.canvasId === activeCanvasIdRef.current && mergingRoomRef.current === rej.canvasId) {
        enqueueRoomOp(ownTilePatchConfirmation(rej.canvasId, rej.layerId, wholeEditId(rej.clientOpId), 0, [], { roomOrdered: false }));
      }
      addLog('ERROR', `操作遭拒絕: ${rej.reason}`, '#EF4444');
    });

    socket.on('room_knock_pending', (knock: RoomKnockRequest) => {
      if (knock.canvasId !== activeCanvasIdRef.current) return;
      setMyKnockPending(knock);
      setMyKnockRejectedCanvasId(null);
    });
    socket.on('room_knock_resolved', ({ canvasId, approved }: { canvasId: string; approved: boolean }) => {
      if (canvasId !== activeCanvasIdRef.current) return;
      setMyKnockPending(null);
      if (approved) {
        setMyKnockRejectedCanvasId(null);
        setRoomAccessError(null);
        socket.emit('join_canvas', joinPayload(canvasId));
      } else {
        setMyKnockRejectedCanvasId(canvasId);
        setRoomAccessError({ canvasId, code: 'APPROVAL_REQUIRED', message: currentTranslations().publicLobby.knockRejectedDesc });
      }
    });
    socket.on('room_knock_request', (knock: RoomKnockRequest) => {
      if (knock.canvasId !== activeCanvasIdRef.current) return;
      ++knockRevision.current;
      setPendingKnocks(prev => [...prev.filter(k => k.userId !== knock.userId), knock]);
      addLog('MEMBER', currentTranslations().publicLobby.knocksSectionTitle + ' · ' + knock.displayName, '#6366F1');
    });
    socket.on('room_knocks_updated', (data: { canvasId: string; knocks: RoomKnockRequest[] }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      ++knockRevision.current;
      setPendingKnocks(data.knocks);
    });
    socket.on('room_kicked', (data: { canvasId: string; code: string; message: string }) => {
      if (data.canvasId !== activeCanvasIdRef.current) return;
      setRoomKickedEvent({ ...data, at: Date.now() });
      setRoomAccessError({ canvasId: data.canvasId, code: data.code === 'ROOM_BANNED' ? 'ROOM_BANNED' : 'WHITELIST_REQUIRED', message: data.message });
      addLog('ERROR', `[${data.code}] ${data.message}`, '#EF4444');
    });

    socket.on('error', (err: { canvasId?: string; code: string; message: string }) => {
      if (err.code === 'PASSWORD_REQUIRED' || err.code === 'PASSWORD_INVALID' || err.code === 'WHITELIST_REQUIRED' ||
          err.code === 'ROOM_FULL' || err.code === 'ROOM_BANNED' || err.code === 'APPROVAL_REQUIRED') {
        const canvasId = err.canvasId || activeCanvasIdRef.current;
        if (canvasId && canvasId === activeCanvasIdRef.current) {
          if (err.code === 'PASSWORD_INVALID') {
            ApiService.setRoomPassword(canvasId, null);
          }
          setRoomAccessError({ canvasId, code: err.code, message: err.message });
        }
        return;
      }
      addLog('ERROR', `[${err.code}] ${err.message}`, '#EF4444');
    });

    return () => {
      socket.off('room_knock_pending');
      socket.off('room_knock_resolved');
      socket.off('room_knock_request');
      socket.off('room_knocks_updated');
      socket.off('room_kicked');
      socket.off('error');
      socket.off('room_state');
      socket.off('canvas_created', setCanvasCreatedEvent);
      socket.off('canvas_updated', setCanvasUpdatedEvent);
      socket.off('canvas_deleted', setCanvasDeletedEvent);
      socket.disconnect();
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
      joinedCanvasIdRef.current = null;
    };
  }, [token, user?.id, user?.displayName, currentServerUrl, authLoading]);

  // Presence: idle after a while with no pointer / key / touch input on this page, online again on
  // the next input. `atelier_idle_after_ms` in localStorage shortens the wait (tests).
  useEffect(() => {
    let override = 0;
    try {
      override = Number(localStorage.getItem('atelier_idle_after_ms')) || 0;
    } catch {
      /* storage blocked: keep the default */
    }
    const idleAfter = override > 0 ? override : PRESENCE_IDLE_AFTER_MS;
    let lastInput = Date.now();
    const report = (presence: MemberPresence) => {
      presenceRef.current = presence;
      const socket = socketRef.current;
      const canvasId = activeCanvasIdRef.current;
      // Offline: the room_state of the next join compares and resends it
      if (socket?.connected && canvasId) socket.emit('presence', { canvasId, presence });
    };
    const onInput = () => {
      lastInput = Date.now();
      if (presenceRef.current === 'idle') report('online');
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, onInput, { capture: true, passive: true });
    const timer = setInterval(() => {
      if (presenceRef.current === 'online' && Date.now() - lastInput >= idleAfter) report('idle');
    }, Math.min(15_000, Math.max(250, idleAfter / 4)));
    return () => {
      for (const e of events) window.removeEventListener(e, onInput, { capture: true });
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    ++knockRevision.current;
    setPendingKnocks([]);
    setMyKnockPending(null);
    setMyKnockRejectedCanvasId(null);
  }, [activeCanvasId]);

  // When activeCanvasId changes, rejoin (or hydrate persisted offline canvas telemetry)
  useEffect(() => {
    if (!activeCanvasId) {
      const previous = joinedCanvasIdRef.current;
      if (previous && socketRef.current) {
        socketRef.current.emit('leave_canvas', { canvasId: previous });
      }
      joinedCanvasIdRef.current = null;
      setRoomAccessError(null);
      setFollowingUserId(null);
      setFollowersByTarget({});
      memberCamerasRef.current = new Map();
      setRoomGrid(createDefaultGridConfig());
      setRoomSwatches([]);
      setRoomReferenceBoard(createDefaultReferenceBoard());
      if (!p2pStarSessionRef.current.isActive()) {
        setRoomTimer(null);
        setRoomPoll(null);
      }
      return;
    }
    if (OfflineSessionStore.isOfflineCanvas(activeCanvasId)) {
      const localCollab = loadOfflineCollabState(activeCanvasId);
      setFollowingUserId(null);
      setFollowersByTarget({});
      memberCamerasRef.current = new Map();
      setRoomGrid(localCollab.grid);
      setRoomSwatches(localCollab.swatches);
      setRoomReferenceBoard(localCollab.referenceBoard);
      if (!OfflineSessionStore.isOfflineMode()) {
        const previous = joinedCanvasIdRef.current;
        if (previous && socketRef.current) {
          socketRef.current.emit('leave_canvas', { canvasId: previous });
        }
        joinedCanvasIdRef.current = null;
        return;
      }
      void OfflineSessionStore.ensureInitialized().then(() => {
        if (activeCanvasIdRef.current !== activeCanvasId) return;
        const tel = OfflineSessionStore.getCanvasTelemetry(activeCanvasId);
        const lvl = calculatePainterLevel(tel.strokeCount);
        const nextMembers = new Map(telemetryRef.current.memberStats);
        nextMembers.set(LOCAL_ARTIST_ID, {
          strokeCount: tel.strokeCount,
          level: lvl.level,
          drawTimeMs: tel.drawTimeMs,
        });
        telemetryRef.current = {
          ...telemetryRef.current,
          totalCanvasStrokes: tel.strokeCount,
          personalStrokes: tel.strokeCount,
          painterLevel: lvl,
          memberStats: nextMembers,
        };
        telemetryListenersRef.current.forEach((l) => l());
        setMembers((prev) =>
          prev.map((m) =>
            m.userId === LOCAL_ARTIST_ID
              ? { ...m, strokeCount: tel.strokeCount, level: lvl.level, drawTimeMs: tel.drawTimeMs }
              : m
          )
        );
      });
      return;
    }
    if (!socketRef.current) return;

    // Leave the previous room first: otherwise this socket stays listed there as a ghost member
    // and keeps downloading every tile painted on a canvas it no longer shows
    const previous = joinedCanvasIdRef.current;
    if (previous === activeCanvasId) return;
    if (previous && previous !== activeCanvasId) {
      socketRef.current.emit('leave_canvas', { canvasId: previous });
    }
    joinedCanvasIdRef.current = activeCanvasId;
    opQueueRef.current = [];
    latestSeqRef.current = 0;

    setRoomAccessError(null);
    setFollowingUserId(null);
    setFollowersByTarget({});
    memberCamerasRef.current = new Map();
    setRoomGrid(createDefaultGridConfig());
    setRoomSwatches([]);
    setRoomReferenceBoard(createDefaultReferenceBoard());
    if (!p2pStarSessionRef.current.isActive()) {
      setRoomTimer(null);
      setRoomPoll(null);
    }
    socketRef.current.emit('join_canvas', joinPayload(activeCanvasId));
    setRemoteCursors(new Map());
    addLog('MEMBER', `正在切換並同步畫布 #${activeCanvasId.slice(0, 8)}...`, '#6366F1');
  }, [activeCanvasId]);

  const joinCanvas = (canvasId: string) => {
    setActiveCanvasId(canvasId);
    activeCanvasIdRef.current = canvasId;
    if (typeof window !== 'undefined') {
      localStorage.setItem('atelier_active_canvas_id', canvasId);
    }
  };

  const getActiveCanvasId = () => activeCanvasIdRef.current;

  const clearActiveCanvas = () => {
    setDepthState(null);
    setActiveCanvasId(null);
    activeCanvasIdRef.current = null;
  };

  const emitCursor = (x: number, y: number, isDrawing: boolean = false, brushSize: number = 8) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    const shotId = loadCurrentShot(canvasId);
    if (p2pStarSessionRef.current.isActive()) {
      p2pStarSessionRef.current.sendCursor(x, y, isDrawing, brushSize, shotId);
    }
    if (!socketRef.current) return;
    socketRef.current.volatile.emit('cursor', {
      canvasId,
      x,
      y,
      pressure: 0.5,
      isDrawing: isGuestRef.current ? false : isDrawing,
      brushSize,
      ...(shotId ? { shotId } : {}),
    });
  };

  const emitPreviewDab = (
    layerId: string,
    dabs: Array<{ x: number; y: number; pressure: number }>,
    color: string,
    brushSize: number,
    opacity: number = 1.0,
    isEraser: boolean = false,
    quickShapePreviewId?: number
  ) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (p2pStarSessionRef.current.isActive()) {
      p2pStarSessionRef.current.sendPreviewDab({
        layerId,
        dabs: dabs.map((d) => ({ x: Math.round(d.x * 10) / 10, y: Math.round(d.y * 10) / 10, pressure: Math.round(d.pressure * 100) / 100 })),
        color,
        brushSize,
        opacity,
        isEraser,
        quickShapePreviewId,
      });
    }
    if (!socketRef.current || isGuestRef.current) return;
    // Reliable, not volatile: dropped previews showed up as gaps in other painters' live strokes
    socketRef.current.emit('preview_dab', {
      canvasId,
      layerId,
      color,
      brushSize,
      opacity,
      isEraser,
      quickShapePreviewId,
      sentAt: Date.now() + clockOffsetRef.current, // on the server clock
      // 0.1 px / 0.01 pressure is plenty for a preview and keeps packets small
      dabs: dabs.map((d) => ({ x: Math.round(d.x * 10) / 10, y: Math.round(d.y * 10) / 10, pressure: Math.round(d.pressure * 100) / 100 })),
    });
  };

  const sendOwnTilePatch = (canvasId: string, own: OwnTilePatch, clientOpId: string) => {
    const session = p2pStarSessionRef.current;
    session.sendTilePatch(own);
    // The host's own edits are in the order at once; its canvas hears so in turn with everyone else's edits
    if (session.getSnapshot().role !== 'host') return;
    const { layerId, seq, tiles } = own.packet;
    enqueueOp(ownTilePatchConfirmation(canvasId, layerId, clientOpId, seq, own.merged ? tiles : []));
  };

  const commitOp = (layerId: string, opType: string, payload: unknown, before?: TileData[]) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const clientOpId =
        payload && typeof payload === 'object' && typeof (payload as any).clientOpId === 'string'
          ? (payload as any).clientOpId
          : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const p = payload && typeof payload === 'object' ? payload as Record<string, any> : null;
      const vectors = vectorPatch(layerId, p);
      const own = isP2PCanvas(canvasId) && p && (Array.isArray(p.tiles) || vectors.vectorAdded || vectors.vectorRemovedIds)
        ? p2pStarSessionRef.current.orderTilePatch({
            canvasId,
            layerId,
            tiles: p?.tiles ?? [],
            ...vectors,
            before,
            isUndo: p.isUndo === true,
            actionDesc: opType,
            clientOpId,
            baseSeq: typeof p.baseSeq === 'number' ? p.baseSeq : latestSeqRef.current,
            layerType: p.layerType,
            ...(Array.isArray(p.samplePoints) && typeof p.size === 'number'
              ? { samplePoints: p.samplePoints, size: p.size }
              : {}),
          })
        : null;
      const seq = OfflineSessionStore.commitLocalOp(canvasId, layerId, opType, own ? { ...p, tiles: own.packet.tiles } : payload);
      if (own) sendOwnTilePatch(canvasId, own, clientOpId);
      const tel = OfflineSessionStore.recordLocalStroke(canvasId, true);
      const lvl = calculatePainterLevel(tel.strokeCount).level;
      latestSeqRef.current = seq;
      ownOpSeqListenersRef.current.forEach((cb) => cb(clientOpId, seq, layerId));
      uiBatchRef.current.personalStrokes = tel.strokeCount;
      uiBatchRef.current.totalCanvasStrokes = tel.strokeCount;
      uiBatchRef.current.memberUpdates.set(LOCAL_ARTIST_ID, {
        strokeCount: tel.strokeCount,
        level: lvl,
        drawTimeMs: tel.drawTimeMs,
      });
      scheduleUiFlush();
      return;
    }
    if (
      isP2PCanvas(canvasId) &&
      payload &&
      typeof payload === 'object' &&
      Array.isArray((payload as any).tiles) &&
      (payload as any).tiles.length > 0
    ) {
      const p = payload as Record<string, any>;
      const clientOpId =
        typeof p.clientOpId === 'string'
          ? p.clientOpId
          : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const own = p2pStarSessionRef.current.orderTilePatch({
        canvasId,
        layerId,
        tiles: p.tiles,
        isUndo: false,
        actionDesc: opType,
        clientOpId,
        baseSeq: typeof p.baseSeq === 'number' ? p.baseSeq : latestSeqRef.current,
        layerType: p.layerType,
        ...(Array.isArray(p.samplePoints) && typeof p.size === 'number'
          ? { samplePoints: p.samplePoints, size: p.size }
          : {}),
      });
      if (own) p2pStarSessionRef.current.sendTilePatch(own);
    }
    if (!socketRef.current) return;
    if (isGuestRef.current) {
      addLog('ERROR', '訪客僅能即時查看畫布，無法進行繪圖！請先登入帳號。', '#EF4444');
      return;
    }

    const enrichedPayload =
      payload && typeof payload === 'object'
        ? {
            ...(payload as Record<string, unknown>),
            baseSeq: typeof (payload as any).baseSeq === 'number' ? (payload as any).baseSeq : latestSeqRef.current,
            clientOpId:
              typeof (payload as any).clientOpId === 'string'
                ? (payload as any).clientOpId
                : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          }
        : payload;

    // P2P swarm tile distribution offload
    if (Array.isArray((enrichedPayload as any)?.tiles) && !Array.isArray((enrichedPayload as any)?.inkTiles)) {
      const samplePoints = Array.isArray((enrichedPayload as any).samplePoints)
        ? ((enrichedPayload as any).samplePoints as Array<{ x: number; y: number; pressure?: number }>)
        : undefined;
      const size = typeof (enrichedPayload as any).size === 'number' ? ((enrichedPayload as any).size as number) : undefined;
      p2pManagerRef.current.broadcastTiles(
        layerId,
        (enrichedPayload as any).tiles,
        opType,
        (enrichedPayload as any).clientOpId,
        (enrichedPayload as any).baseSeq,
        samplePoints && size ? { samplePoints, size } : undefined
      );
    }

    if (userRef.current?.id) ApiService.setLastDrawnLayerId(canvasId, userRef.current.id, layerId);
    const opId = (enrichedPayload as { clientOpId?: string } | null)?.clientOpId;
    sendCanvasWrite(socketRef.current, 'op_commit', canvasId, opId, {
      canvasId,
      layerId,
      opType,
      payload: enrichedPayload,
    }, before && { before, tiles: (enrichedPayload as { tiles: TileData[] }).tiles });
  };

  const commitTilePatch = (
    layerId: string,
    tiles: TileData[],
    isUndo: boolean = false,
    actionDesc?: string,
    meta?: TilePatchMeta
  ) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const clientOpId =
        typeof meta?.clientOpId === 'string'
          ? meta.clientOpId
          : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const own = isP2PCanvas(canvasId)
        ? p2pStarSessionRef.current.orderTilePatch({
            canvasId,
            layerId,
            tiles,
            before: meta?.before,
            isUndo,
            actionDesc,
            clientOpId,
            baseSeq: meta?.baseSeq ?? latestSeqRef.current,
            layerType: meta?.layerType,
          })
        : null;
      const seq = OfflineSessionStore.commitLocalTilePatch(
        canvasId,
        layerId,
        own?.packet.tiles ?? tiles,
        actionDesc,
        isUndo,
        meta?.layerType
      );
      if (own) sendOwnTilePatch(canvasId, own, clientOpId);
      latestSeqRef.current = seq;
      ownOpSeqListenersRef.current.forEach((cb) => cb(clientOpId, seq, layerId));
      if (!isUndo) {
        const tel = OfflineSessionStore.recordLocalStroke(canvasId, true);
        const lvl = calculatePainterLevel(tel.strokeCount).level;
        uiBatchRef.current.personalStrokes = tel.strokeCount;
        uiBatchRef.current.totalCanvasStrokes = tel.strokeCount;
        uiBatchRef.current.memberUpdates.set(LOCAL_ARTIST_ID, {
          strokeCount: tel.strokeCount,
          level: lvl,
          drawTimeMs: tel.drawTimeMs,
        });
        scheduleUiFlush();
      }
      return;
    }
    if (isP2PCanvas(canvasId) && tiles.length > 0) {
      const clientOpId =
        typeof meta?.clientOpId === 'string'
          ? meta.clientOpId
          : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const own = p2pStarSessionRef.current.orderTilePatch({
        canvasId,
        layerId,
        tiles,
        isUndo,
        actionDesc,
        clientOpId,
        baseSeq: typeof meta?.baseSeq === 'number' ? meta.baseSeq : latestSeqRef.current,
        layerType: meta?.layerType,
      });
      if (own) p2pStarSessionRef.current.sendTilePatch(own);
    }
    if (!socketRef.current) return;
    if (isGuestRef.current) {
      addLog('ERROR', '訪客無法進行修補操作', '#EF4444');
      return;
    }

    const baseSeq = typeof meta?.baseSeq === 'number' ? meta.baseSeq : latestSeqRef.current;
    const clientOpId =
      typeof meta?.clientOpId === 'string'
        ? meta.clientOpId
        : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (!isUndo && userRef.current?.id) ApiService.setLastDrawnLayerId(canvasId, userRef.current.id, layerId);
    // Direct peer-to-peer distribution over WebRTC DataChannel swarm
    if (!meta?.targetOpSeq) {
      p2pManagerRef.current.broadcastTiles(layerId, tiles, actionDesc, clientOpId, baseSeq);
    }

    // Phase 2.6: Large-canvas bulk imports/fills (> chunk threshold) stream in bounded LZ4 chunks
    // with backpressure so 4000×4000 / 8000×8000 uploads do not saturate slow uplinks or mobile decode peaks.
    const constrainedDevice = detectConstrainedDevice().isConstrained;
    const maxSingleTiles = constrainedDevice ? STREAM_MAX_TILES_CONSTRAINED : STREAM_MAX_TILES_DESKTOP;
    const maxSingleBytes = constrainedDevice ? STREAM_CHUNK_BYTES_CONSTRAINED : STREAM_CHUNK_BYTES_DESKTOP;
    let totalTileBytes = 0;
    for (const t of tiles) totalTileBytes += estimateTilePayloadBytes(t);
    const shouldStreamChunked =
      !isUndo &&
      !meta?.targetOpSeq &&
      !meta?.historyTiles?.length &&
      (tiles.length > maxSingleTiles || totalTileBytes > maxSingleBytes);

    if (shouldStreamChunked) {
      const socket = socketRef.current;
      const chunks = chunkTilesForStreaming(tiles, {
        constrained: constrainedDevice,
        ensureCompressed: true,
      });
      const backpressure = new TileStreamBackpressureController({ constrained: constrainedDevice });
      void backpressure.streamChunks(chunks, async (chunk) => {
        // While disconnected socket.io queues the chunk like any other edit; a socket we left for good drops it
        if (socketRef.current !== socket) return;
        const chunkOpId = chunk.index === 0 ? clientOpId : `${clientOpId}_c${chunk.index}`;
        const chunkPacket: TilePatchPacket & {
          baseSeq?: number;
          clientOpId?: string;
          layerType?: LayerModel['layerType'];
          streamBatchIndex?: number;
          streamBatchTotal?: number;
        } = {
          type: 'TILE_PATCH',
          canvasId,
          layerId,
          tiles: chunk.tiles,
          isUndo: false,
          actionDesc: chunk.index === 0 ? actionDesc : undefined,
          baseSeq,
          clientOpId: chunkOpId,
          ...(meta?.layerType ? { layerType: meta.layerType } : {}),
          streamBatchIndex: chunk.index,
          streamBatchTotal: chunk.total,
        };
        sendCanvasWrite(socket, 'tile_patch', canvasId, chunkOpId, chunkPacket, meta?.before && { before: meta.before, tiles: chunk.tiles });
        if (chunk.index + 1 < chunk.total) {
          await socket.timeout(2500).emitWithAck('time_sync', null).catch(() => {});
        }
      });
      return;
    }

    const packet: TilePatchPacket & { baseSeq?: number; clientOpId?: string; layerType?: LayerModel['layerType'] } = {
      type: 'TILE_PATCH',
      canvasId,
      layerId,
      tiles,
      isUndo,
      actionDesc,
      baseSeq,
      clientOpId,
      ...(meta?.layerType ? { layerType: meta.layerType } : {}),
      targetOpSeq: meta?.targetOpSeq,
      historyTiles: meta?.historyTiles,
    };
    sendCanvasWrite(socketRef.current, 'tile_patch', canvasId, clientOpId, packet, meta?.before && { before: meta.before, tiles });
  };

  const flushCanvasWrites = async () => {
    const pending = [...pendingCanvasWrites.current];
    if (!pending.length) return;
    await writeQueueRef.current.tail;
    const socket = socketRef.current;
    if (!socket || pending.some(([, write]) => write.socket !== socket)) {
      throw new Error('最後的多人畫布修改尚未同步到伺服器。');
    }
    // Socket.IO preserves send order and the server stores drawing ops before
    // returning to its next event. This acknowledgement follows the queued edits.
    await socket.timeout(5000).emitWithAck('time_sync', null).catch(() => {
      throw new Error('最後的多人畫布修改尚未同步到伺服器。');
    });
    for (const [canvasId, write] of pending) {
      if (pendingCanvasWrites.current.get(canvasId) === write) pendingCanvasWrites.current.delete(canvasId);
    }
  };

  // A crashed session may have left edits the server never received: offer them once the room is joined
  const offeredRoomsRef = useRef(new Set<string>());
  useEffect(() => {
    const canvasId = activeCanvasId;
    if (!isConnected || !canvasId || !user?.id || isGuest || OfflineSessionStore.isOfflineCanvas(canvasId)) return;
    const scope = outboxScope(canvasId);
    const key = JSON.stringify(scope);
    const timer = window.setTimeout(async () => {
      if (offeredRoomsRef.current.has(key)) return;
      const rows = await outboxRef.current.leftovers(scope, await sessionJournal.liveSessions()).catch(() => []);
      const socket = socketRef.current;
      if (!rows.length || !socket?.connected || activeCanvasIdRef.current !== canvasId || offeredRoomsRef.current.has(key)) return;
      offeredRoomsRef.current.add(key);
      const tr = currentTranslations().crashRecovery;
      const send = await atelierConfirm(tr.unsentMessage.replace('{n}', String(rows.length)), {
        title: tr.unsentTitle,
        confirmLabel: tr.unsentSend,
        cancelLabel: tr.unsentDiscard,
      });
      if (send) {
        if (socketRef.current !== socket || !socket.connected || activeCanvasIdRef.current !== canvasId) {
          offeredRoomsRef.current.delete(key); // The room went away while asking: keep them for the next visit
          return;
        }
        for (const row of rows) {
          resentOpsRef.current.add(row.opId);
          sendCanvasWrite(socket, row.event, canvasId, row.opId, row.packet);
        }
      }
      // Sent rows are tracked again under this session, so the old ones can go either way
      if (send) await outboxRef.current.flush(true);
      await outboxRef.current.discard(rows);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [isConnected, activeCanvasId, user?.id, isGuest]);

  const releaseLayer = (layerId: string) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('release_layer', {
      canvasId: activeCanvasId,
      layerId,
    });
  };

  const claimLayer = (layerId: string, force: boolean = false) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('claim_layer', {
      canvasId: activeCanvasId,
      layerId,
      force,
    });
  };

  const transferLayer = (layerId: string, targetUserId: string) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('transfer_layer', {
      canvasId: activeCanvasId,
      layerId,
      targetUserId,
    });
  };

  const reorderLayer = (layerId: string, newSortOrder: number) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('reorder_layer', {
      canvasId: activeCanvasId,
      layerId,
      newSortOrder,
    });
  };

  const reorderLayersList = (layerIds: string[]) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('reorder_layers', {
      canvasId: activeCanvasId,
      layerIds,
    });
  };

  // Sticker actions
  const addSticker = (sticker: Omit<CanvasSticker, 'id' | 'createdAt'>) => {
    const fullSticker: CanvasSticker = {
      ...sticker,
      id: `stk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      canvasId: activeCanvasId || '',
      createdAt: Date.now(),
    };
    setStickers((prev) => [...prev, fullSticker]);

    if (sticker.isShared && socketRef.current && activeCanvasId) {
      socketRef.current.emit('sticker_add', {
        canvasId: activeCanvasId,
        sticker: fullSticker,
      });
    }
  };

  const updateSticker = (stickerId: string, updates: Partial<CanvasSticker>) => {
    setStickers((prev) =>
      prev.map((s) => (s.id === stickerId ? { ...s, ...updates } : s))
    );

    const st = stickers.find((s) => s.id === stickerId);
    if (st && st.isShared && socketRef.current && activeCanvasId) {
      socketRef.current.emit('sticker_update', {
        canvasId: activeCanvasId,
        stickerId,
        updates,
      });
    }
  };

  const removeSticker = (stickerId: string) => {
    const st = stickers.find((s) => s.id === stickerId);
    setStickers((prev) => prev.filter((s) => s.id !== stickerId));

    if (st && st.isShared && socketRef.current && activeCanvasId) {
      socketRef.current.emit('sticker_remove', {
        canvasId: activeCanvasId,
        stickerId,
      });
    }
  };

  // Voice actions
  const joinVoice = async () => {
    try {
      await voiceManagerRef.current.joinVoice(userRef.current?.id, userRef.current?.displayName);
    } catch (err: any) {
      void atelierAlert(err.message || '無法加入語音通話，請至瀏覽器網址列左側允許麥克風權限', { tone: 'danger' });
    }
  };

  const leaveVoice = () => {
    voiceManagerRef.current.leaveVoice();
  };

  const toggleVoiceMute = () => {
    return voiceManagerRef.current.toggleMute();
  };

  const adminForceMuteVoice = (targetSocketId: string, targetUserId?: string) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('admin_voice_force_mute', {
      canvasId: activeCanvasId,
      targetSocketId,
      targetUserId,
    });
    addLog('MEMBER', `管理員已對成員執行強制閉麥`, '#F59E0B');
  };

  const adminKickVoice = (targetSocketId: string, targetUserId?: string) => {
    if (!socketRef.current || !activeCanvasId) return;
    socketRef.current.emit('admin_voice_kick', {
      canvasId: activeCanvasId,
      targetSocketId,
      targetUserId,
    });
    addLog('MEMBER', `管理員已將成員移出語音通話`, '#EF4444');
  };

  const unlockRoom = (canvasId: string, password: string) => {
    ApiService.setRoomPassword(canvasId, password);
    setRoomAccessError(null);
    socketRef.current?.emit('join_canvas', joinPayload(canvasId));
  };

  // Phase 5 (Collab 2.0) actions
  const persistOfflineCollab = (
    canvasId: string,
    patch: { grid?: CanvasGridConfig; swatches?: RoomSwatch[]; referenceBoard?: RoomReferenceBoardState },
    opts?: { fromPeer?: boolean }
  ) => {
    const nextGrid = patch.grid ?? roomGridRef.current;
    const nextSwatches = patch.swatches ?? roomSwatchesRef.current;
    const nextBoard = patch.referenceBoard ?? roomReferenceBoardRef.current;
    if (patch.grid) setRoomGrid(nextGrid);
    if (patch.swatches) setRoomSwatches(nextSwatches);
    if (patch.referenceBoard) setRoomReferenceBoard(nextBoard);
    saveOfflineCollabState(canvasId, { grid: nextGrid, swatches: nextSwatches, referenceBoard: nextBoard });
    // M1: in a P2P room the change goes to every painter (the host relays it)
    if (!opts?.fromPeer && isP2PCanvas(canvasId)) {
      const session = p2pStarSessionRef.current;
      if (patch.grid) session.sendRoomSharedState({ kind: 'grid', grid: patch.grid });
      if (patch.swatches) session.sendRoomSharedState({ kind: 'swatches', swatches: patch.swatches });
      if (patch.referenceBoard) session.sendRoomSharedState({ kind: 'board', board: patch.referenceBoard });
    }
  };
  applyP2PRoomStateRef.current = (state) => {
    const canvasId = p2pStarSessionRef.current.getSnapshot().canvasId;
    if (!canvasId) return;
    if (state.kind === 'grid') persistOfflineCollab(canvasId, { grid: state.grid }, { fromPeer: true });
    else if (state.kind === 'swatches') persistOfflineCollab(canvasId, { swatches: state.swatches }, { fromPeer: true });
    else if (state.kind === 'scene3d') scene3dSync.receive(canvasId, state.scene);
    else persistOfflineCollab(canvasId, { referenceBoard: state.board }, { fromPeer: true });
  };
  // The 3D reference scene is shared with the room this painter is in (server room or P2P room)
  useEffect(() => {
    const session = p2pStarSessionRef.current;
    if (p2pRoom.active && p2pRoom.canvasId) {
      const id = p2pRoom.canvasId;
      scene3dSync.setRoom(id, (_canvasId, scene) => session.sendRoomSharedState({ kind: 'scene3d', scene }), {
        role: p2pRoom.role === 'host' ? 'host' : 'member',
        ask: (msg) => session.ask3D(msg),
        tell: (msg, except) => session.tell3D(msg, except),
      });
      // The host's scene seeds the room; members get the host's on joining
      if (p2pRoom.role === 'host') scene3dSync.receive(id, session.getRoomSharedState().scene3d ?? null);
      return;
    }
    if (isConnected && activeCanvasId && !OfflineSessionStore.isOfflineMode() && !OfflineSessionStore.isOfflineCanvas(activeCanvasId)) {
      // The server answers join_canvas with the room's scene (scene3d_state)
      scene3dSync.setRoom(activeCanvasId, (canvasId, scene) => socketRef.current?.emit('scene3d_update', { canvasId, scene }), {
        role: 'server',
        ask: (msg) => new Promise((resolve) => {
          const socket = socketRef.current;
          if (!socket?.connected) { resolve(null); return; }
          socket.timeout(20_000).emit('room_3d', { canvasId: activeCanvasId, msg }, (error: Error | null, answer?: Room3DAnswer) => {
            if (!error && answer?.ok && answer.paint) answer.paint.data = new Uint8Array(answer.paint.data);
            resolve(error ? null : answer ?? null);
          });
        }),
        tell: () => undefined,
      });
      return;
    }
    // A lost connection: what is painted meanwhile goes to the room when it is back
    if (activeCanvasId && !OfflineSessionStore.isOfflineMode() && !OfflineSessionStore.isOfflineCanvas(activeCanvasId)) scene3dSync.setRoom(null, null);
    else scene3dSync.leave();
  }, [p2pRoom.active, p2pRoom.role, p2pRoom.canvasId, isConnected, activeCanvasId]);
  // The host's room state seeds what late joiners receive with the canvas
  useEffect(() => {
    if (!p2pRoom.active || p2pRoom.role !== 'host' || !p2pRoom.canvasId) return;
    const session = p2pStarSessionRef.current;
    session.sendRoomSharedState({ kind: 'grid', grid: roomGridRef.current }, { broadcast: false });
    session.sendRoomSharedState({ kind: 'swatches', swatches: roomSwatchesRef.current }, { broadcast: false });
    session.sendRoomSharedState({ kind: 'board', board: roomReferenceBoardRef.current }, { broadcast: false });
  }, [p2pRoom.active, p2pRoom.role, p2pRoom.canvasId]);
  /** P2P members may not force others' grid slots / swatches; the host (and solo painters) may */
  const canForceLocally = (canvasId: string) => !isP2PCanvas(canvasId) || p2pStarSessionRef.current.getSnapshot().role === 'host';

  const emitViewportSync = (camera: ViewportCameraState, activeTool?: string) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) return;
    const throttle = viewportSyncThrottleRef.current;
    const sendNow = (cam: ViewportCameraState, tool?: string) => {
      throttle.lastSentAt = Date.now();
      socketRef.current?.emit('viewport_sync', { canvasId, camera: cam, ...(tool ? { activeTool: tool } : {}) });
    };
    const elapsed = Date.now() - throttle.lastSentAt;
    if (elapsed >= 75) {
      if (throttle.timer) {
        clearTimeout(throttle.timer);
        throttle.timer = null;
      }
      throttle.pending = null;
      sendNow(camera, activeTool);
    } else {
      throttle.pending = { camera, activeTool };
      if (!throttle.timer) {
        throttle.timer = setTimeout(() => {
          throttle.timer = null;
          const p = throttle.pending;
          throttle.pending = null;
          if (p && activeCanvasIdRef.current === canvasId && socketRef.current?.connected) {
            sendNow(p.camera, p.activeTool);
          }
        }, 75 - elapsed);
      }
    }
  };

  const emitMemberTool = (activeTool: string) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) return;
    socketRef.current.emit('member_tool', { canvasId, activeTool });
  };

  const setFollowTarget = (targetUserId: string | null) => {
    const canvasId = activeCanvasIdRef.current;
    const myUid = userRef.current?.id;
    const cleanTarget = targetUserId && targetUserId !== myUid ? targetUserId : null;
    setFollowingUserId(cleanTarget);
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) return;
    socketRef.current.emit('follow_target', { canvasId, targetUserId: cleanTarget });
  };

  const updateGridConfig = (patch: {
    enabled?: boolean;
    rows?: number;
    cols?: number;
    showLabels?: boolean;
    clearSlots?: boolean;
  }) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const cur = roomGridRef.current;
      const next = normalizeGridConfig({
        ...cur,
        enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
        rows: patch.rows !== undefined ? patch.rows : cur.rows,
        cols: patch.cols !== undefined ? patch.cols : cur.cols,
        showLabels: patch.showLabels !== undefined ? patch.showLabels : cur.showLabels,
        slots: patch.clearSlots ? [] : cur.slots,
        updatedAt: Date.now(),
      });
      persistOfflineCollab(canvasId, { grid: next });
      return;
    }
    socketRef.current?.emit('grid_config_update', { canvasId, ...patch });
  };

  const claimGridSlot = (slotIndex: number, label?: string, force?: boolean) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const uid = userRef.current?.id || LOCAL_ARTIST_ID;
      const name = userRef.current?.displayName || 'Local Artist';
      const res = claimGridSlotHelper(
        roomGridRef.current,
        slotIndex,
        { userId: uid, displayName: name, color: getUserColor(uid).hex, label },
        { force: canForceLocally(canvasId) }
      );
      if (res.ok) persistOfflineCollab(canvasId, { grid: res.config });
      return;
    }
    socketRef.current?.emit('grid_slot_claim', { canvasId, slotIndex, ...(label ? { label } : {}), ...(force ? { force } : {}) });
  };

  const releaseGridSlot = (slotIndex: number) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const uid = userRef.current?.id || LOCAL_ARTIST_ID;
      const res = releaseGridSlotHelper(roomGridRef.current, slotIndex, { userId: uid, canForce: canForceLocally(canvasId) });
      if (res.ok) persistOfflineCollab(canvasId, { grid: res.config });
      return;
    }
    socketRef.current?.emit('grid_slot_release', { canvasId, slotIndex });
  };

  const addRoomSwatch = (hex: string, name?: string) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const uid = userRef.current?.id || LOCAL_ARTIST_ID;
      const res = addRoomSwatchHelper(roomSwatchesRef.current, {
        id: `sw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        hex,
        name,
        addedBy: uid,
        addedByName: userRef.current?.displayName || 'Local Artist',
      });
      if (res.ok) persistOfflineCollab(canvasId, { swatches: res.swatches });
      return;
    }
    socketRef.current?.emit('room_swatch_add', { canvasId, hex, ...(name ? { name } : {}) });
  };

  const removeRoomSwatch = (swatchId: string) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const uid = userRef.current?.id || LOCAL_ARTIST_ID;
      const res = removeRoomSwatchHelper(roomSwatchesRef.current, swatchId, { userId: uid, canForce: canForceLocally(canvasId) });
      if (res.ok) persistOfflineCollab(canvasId, { swatches: res.swatches });
      return;
    }
    socketRef.current?.emit('room_swatch_remove', { canvasId, swatchId });
  };

  const addRoomRefItem = (item: {
    title?: string;
    imageDataUrl: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    scale?: number;
  }) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const board = roomReferenceBoardRef.current;
      if (board.items.length >= MAX_ROOM_REFERENCE_ITEMS) return;
      const uid = userRef.current?.id || LOCAL_ARTIST_ID;
      const maxZ = board.items.reduce((acc, it) => Math.max(acc, it.zIndex), 0);
      const nextItem = normalizeReferenceItem({
        id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: item.title,
        imageDataUrl: item.imageDataUrl,
        x: item.x ?? 16 + (board.items.length % 4) * 20,
        y: item.y ?? 16 + (board.items.length % 4) * 20,
        width: item.width ?? 220,
        height: item.height ?? 165,
        scale: item.scale ?? 1,
        rotation: 0,
        opacity: 1,
        zIndex: maxZ + 1,
        addedBy: uid,
        addedByName: userRef.current?.displayName || 'Local Artist',
        updatedAt: Date.now(),
      });
      if (!nextItem) return;
      persistOfflineCollab(canvasId, {
        referenceBoard: { ...board, items: [...board.items, nextItem], updatedAt: Date.now() },
      });
      return;
    }
    socketRef.current?.emit('room_ref_add', { canvasId, ...item });
  };

  const updateRoomRefItem = (itemId: string, updates: Partial<RoomReferenceItem>) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const board = roomReferenceBoardRef.current;
      const nextItems = board.items
        .map((it) => (it.id === itemId ? normalizeReferenceItem({ ...it, ...updates, updatedAt: Date.now() }) ?? it : it));
      persistOfflineCollab(canvasId, {
        referenceBoard: { ...board, items: nextItems, updatedAt: Date.now() },
      });
      return;
    }
    socketRef.current?.emit('room_ref_update', { canvasId, itemId, updates });
  };

  const removeRoomRefItem = (itemId: string) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const board = roomReferenceBoardRef.current;
      persistOfflineCollab(canvasId, {
        referenceBoard: { ...board, items: board.items.filter((it) => it.id !== itemId), updatedAt: Date.now() },
      });
      return;
    }
    socketRef.current?.emit('room_ref_remove', { canvasId, itemId });
  };

  const setRoomRefBoardLocked = (lockedByAdmin: boolean) => {
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId) return;
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const board = roomReferenceBoardRef.current;
      persistOfflineCollab(canvasId, {
        referenceBoard: { ...board, lockedByAdmin, updatedAt: Date.now() },
      });
      return;
    }
    socketRef.current?.emit('room_ref_lock', { canvasId, lockedByAdmin });
  };

  // Phase 3.1: Room Floating Timer & Live Poll (Socket.IO / P2P / Solo)
  const updateRoomTimer = (params: {
    action: RoomTimerAction;
    title?: string;
    durationSec?: number;
    soundEnabled?: boolean;
  }) => {
    if (p2pStarSessionRef.current.isActive()) {
      const res = p2pStarSessionRef.current.sendRoomTimerAction(params);
      if (!res.ok && res.errorMessage) {
        setCollabError({ code: 'TIMER_ERROR', scope: 'timer', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) {
      const actor = {
        userId: userRef.current?.id || LOCAL_ARTIST_ID,
        displayName: userRef.current?.displayName || 'Painter',
      };
      const res = applyRoomTimerAction({
        current: roomTimerRef.current,
        action: params.action,
        actor,
        canEdit: true,
        canManage: true,
        title: params.title,
        durationSec: params.durationSec,
        soundEnabled: params.soundEnabled,
      });
      if (res.ok) {
        setRoomTimer(res.state);
      } else if (res.errorMessage) {
        setCollabError({ code: res.errorCode || 'TIMER_ERROR', scope: 'timer', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    socketRef.current.emit('room_timer_update', { canvasId, ...params });
  };

  const createRoomPoll = (params: {
    question: string;
    options: string[];
    multiSelect?: boolean;
    anonymous?: boolean;
    durationSec?: number | null;
  }) => {
    if (p2pStarSessionRef.current.isActive()) {
      const res = p2pStarSessionRef.current.sendRoomPollCreate(params);
      if (!res.ok && res.errorMessage) {
        setCollabError({ code: 'POLL_CREATE_ERROR', scope: 'poll', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) {
      const actor = {
        userId: userRef.current?.id || LOCAL_ARTIST_ID,
        displayName: userRef.current?.displayName || 'Painter',
      };
      const res = createRoomPollHelper({
        current: roomPollRef.current,
        question: params.question,
        options: params.options,
        multiSelect: params.multiSelect,
        anonymous: params.anonymous,
        durationSec: params.durationSec,
        actor,
        canEdit: true,
        canManage: true,
      });
      if (res.ok && res.state) {
        setRoomPoll(res.state);
      } else if (res.errorMessage) {
        setCollabError({ code: res.errorCode || 'POLL_CREATE_ERROR', scope: 'poll', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    socketRef.current.emit('room_poll_create', { canvasId, ...params });
  };

  const voteRoomPoll = (pollId: string, optionIds: string[]) => {
    if (p2pStarSessionRef.current.isActive()) {
      const res = p2pStarSessionRef.current.sendRoomPollVote(pollId, optionIds);
      if (!res.ok && res.errorMessage) {
        setCollabError({ code: 'POLL_VOTE_ERROR', scope: 'poll', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) {
      const voterId = userRef.current?.id || LOCAL_ARTIST_ID;
      const res = applyRoomPollVote({
        current: roomPollRef.current,
        pollId,
        voterId,
        optionIds,
        canVote: true,
      });
      if (res.ok && res.state) {
        setRoomPoll(res.state);
      }
      return;
    }
    socketRef.current.emit('room_poll_vote', { canvasId, pollId, optionIds });
  };

  const closeRoomPoll = (pollId: string) => {
    if (p2pStarSessionRef.current.isActive()) {
      const res = p2pStarSessionRef.current.sendRoomPollClose(pollId);
      if (!res.ok && res.errorMessage) {
        setCollabError({ code: 'POLL_CLOSE_ERROR', scope: 'poll', message: res.errorMessage, at: Date.now() });
      }
      return;
    }
    const canvasId = activeCanvasIdRef.current;
    if (!canvasId || OfflineSessionStore.isOfflineCanvas(canvasId) || !socketRef.current?.connected) {
      const res = closeRoomPollHelper({
        current: roomPollRef.current,
        pollId,
        actorUserId: userRef.current?.id || LOCAL_ARTIST_ID,
        canManage: true,
      });
      if (res.ok && res.state) {
        setRoomPoll(res.state);
      }
      return;
    }
    socketRef.current.emit('room_poll_close', { canvasId, pollId });
  };

  return (
    <SocketTelemetryContext.Provider value={telemetryContextValue}>
      <SocketContext.Provider
        value={{
          socket: socketRef.current,
          isConnected,
          activeCanvasId,
          members,
          roomHighColorDepthEditable: depthState?.canvasId === activeCanvasId ? depthState?.editable : undefined,
          offlineMembers,
          ...liveStreams,
          takeBroadcastOps,
          layerUpdateEvent,
          stickers,
          voiceState,
          p2pTileManager: p2pManagerRef.current,
          joinCanvas,
          getActiveCanvasId,
          clearActiveCanvas,
          emitCursor,
          emitPreviewDab,
          commitOp,
          flushCanvasWrites,
          commitTilePatch,
          releaseLayer,
          claimLayer,
          transferLayer,
          reorderLayer,
          reorderLayersList,
          layersSyncEvent,
          canvasResizedEvent,
          canvasCreatedEvent,
          canvasUpdatedEvent,
          canvasDeletedEvent,
          addSticker,
          updateSticker,
          removeSticker,
          joinVoice,
          setVoiceInputDevice: (id) => voiceManagerRef.current.setInputDevice(id),
          setVoiceOutputDevice: (id) => voiceManagerRef.current.setOutputDevice(id),
          leaveVoice,
          toggleVoiceMute,
          adminForceMuteVoice,
          adminKickVoice,
          chatMessages,
          sendChatMessage,
          sendLaserPointer,
          subscribeLaserPointer,
          serverUrl: currentServerUrl,
          reconnectServer,
          roomAccessError,
          pendingKnocks,
          myKnockPending,
          myKnockRejectedCanvasId,
          roomKickedEvent,
          clearRoomKickedEvent,
          refreshPendingKnocks,
          unlockRoom,
          followingUserId,
          followersByTarget,
          roomGrid,
          roomSwatches,
          roomReferenceBoard,
          collabError,
          emitViewportSync,
          emitMemberTool,
          setFollowTarget,
          updateGridConfig,
          claimGridSlot,
          releaseGridSlot,
          addRoomSwatch,
          removeRoomSwatch,
          addRoomRefItem,
          updateRoomRefItem,
          removeRoomRefItem,
          setRoomRefBoardLocked,
          p2pStarSession: p2pStarSessionRef.current,
          p2pRoom,
          enqueueP2PRemoteOp: enqueueOp,
          emitP2PRemoteCursor: (cursor) => {
            remoteCursorsRef.current.set(cursor.userId, cursor);
            cursorListenersRef.current.forEach((l) => l());
          },
          emitP2PRemotePreviewDab: (packet) => {
            previewListenersRef.current.forEach((l) => l(packet));
          },
          emitP2PLayersSync: (canvasId, syncedLayers) => {
            setLayersSyncEvent({ canvasId, layers: syncedLayers });
          },
          roomTimer,
          roomPoll,
          updateRoomTimer,
          createRoomPoll,
          voteRoomPoll,
          closeRoomPoll,
        }}
      >
        {children}
      </SocketContext.Provider>
    </SocketTelemetryContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
};

export const useSocketTelemetry = () => {
  const ctx = useContext(SocketTelemetryContext);
  if (!ctx) {
    throw new Error('useSocketTelemetry must be used within a SocketProvider');
  }
  const snapshot = useSyncExternalStore(ctx.subscribe, ctx.getSnapshot, ctx.getSnapshot);
  return { ...snapshot, clearLogs: ctx.clearLogs };
};
