/**
 * 星狀拓撲（Host-Authoritative Star）權威協議與序號協調器（v1.5.7 Phase 2.5.3）
 *
 * - 採房主為權威節點（建議 2～6 人即時同畫）：每位成員僅與房主維護 1 條雙向加密 DataChannel
 * - 房主統一分配遞增 `hostSeq`、序列化圖層編號／增刪／排序與瓦片筆畫順序，徹底避免 Mesh 狀態衝突
 * - 提供純邏輯 `HostAuthoritySequencer`，可於無瀏覽器環境直接進行完整單元測試
 */

import type {
  BlendMode,
  CanvasGridConfig,
  CanvasModel,
  ChatMessage,
  LaserPointerPacket,
  RoomReferenceBoardState,
  RoomSwatch,
  LayerMeta,
  LayerModel,
  LayerType,
  OpBroadcastPacket,
  RoomPollState,
  RoomTimerAction,
  RoomTimerState,
  TileBase,
  TileData,
  VectorStroke,
  Room3DAnswer,
  Room3DMessage,
} from '@atelier/shared';
import { convertLayerType, tidyLayerModels } from '@atelier/shared';
import { reorderedLayout } from '../layerEditHistory';
import type { P2PLayerAclAction, P2PLayerDenyReason } from './p2pLayerAcl';

/** Preserve editable strokes alongside the rendered tiles, including edits with no dirty pixels. */
export function vectorPatch(layerId: string, source: {
  vectorAdded?: VectorStroke[]; vectorRemovedIds?: string[]; vectorStroke?: VectorStroke;
} | null) {
  const added = Array.isArray(source?.vectorAdded) ? source.vectorAdded : source?.vectorStroke ? [source.vectorStroke] : [];
  const strokes = added.filter(s => s?.layerId === layerId && typeof s.id === 'string' && Array.isArray(s.anchors));
  const removed = Array.isArray(source?.vectorRemovedIds) ? source.vectorRemovedIds.filter(id => typeof id === 'string') : [];
  return {
    ...(strokes.length ? { vectorAdded: strokes } : {}),
    ...(removed.length ? { vectorRemovedIds: removed } : {}),
  };
}

export const P2P_STAR_PROTOCOL_VERSION = 1;
export const MAX_P2P_STAR_MEMBERS = 6; // 房主 1 人 + 最多 5 名成員

export interface P2PMemberInfo {
  permission?: 'editor' | 'viewer';
  peerId: string;
  userId: string;
  displayName: string;
  role: 'host' | 'guest';
  joinedAt: number;
  connected: boolean;
}

export interface P2PCreateLayerRequest {
  requestId: string;
  name: string;
  blendMode: BlendMode;
  layerType: LayerType;
  aboveLayerId?: string | null;
  belowLayerId?: string | null;
  parentId?: string | null;
  meta?: LayerMeta | null;
}

export interface P2PUpdateLayerRequest {
  layerId: string;
  patch: Partial<
    Pick<
      LayerModel,
      | 'name'
      | 'opacity'
      | 'blendMode'
      | 'isVisible'
      | 'isLocked'
      | 'alphaLocked'
      | 'clipToBelow'
      | 'parentId'
      | 'sortOrder'
      | 'meta'
      | 'layerType'
    >
  >;
}

export interface P2PVoicePresence {
  peerId: string;
  userId: string;
  displayName: string;
  isMuted: boolean;
  isSpeaking: boolean;
}

export type P2PVoicePacket =
  | {
      type: 'VOICE_JOIN';
      peerId: string;
      userId: string;
      displayName: string;
    }
  | {
      type: 'VOICE_LEAVE';
      peerId: string;
      userId: string;
    }
  | {
      type: 'VOICE_ROOM_USERS';
      users: P2PVoicePresence[];
    }
  | {
      type: 'VOICE_SIGNAL';
      fromPeerId: string;
      fromUserId: string;
      fromDisplayName: string;
      targetPeerId: string;
      signalType: 'offer' | 'answer' | 'candidate';
      signalData: unknown;
    }
  | {
      type: 'VOICE_STATE';
      peerId: string;
      userId: string;
      isMuted: boolean;
      isSpeaking: boolean;
    };

export type P2PRoomCollabPacket =
  | {
      type: 'ROOM_TIMER_STATE';
      timer: RoomTimerState | null;
    }
  | {
      type: 'ROOM_TIMER_ACTION';
      action: RoomTimerAction;
      title?: string;
      durationSec?: number;
      soundEnabled?: boolean;
      senderPeerId: string;
      senderUserId: string;
      senderName: string;
    }
  | {
      type: 'ROOM_POLL_STATE';
      poll: RoomPollState | null;
    }
  | {
      type: 'ROOM_POLL_CREATE';
      question: string;
      options: string[];
      multiSelect?: boolean;
      anonymous?: boolean;
      durationSec?: number | null;
      senderPeerId: string;
      senderUserId: string;
      senderName: string;
    }
  | {
      type: 'ROOM_POLL_VOTE';
      pollId: string;
      optionIds: string[];
      senderPeerId: string;
      senderUserId: string;
    }
  | {
      type: 'ROOM_POLL_CLOSE';
      pollId: string;
      senderPeerId: string;
      senderUserId: string;
    };

/**
 * v1.6.0 batch 3: room chat (with layer pictures), shared swatches / grid slots / reference board,
 * the laser pointer, and layer ownership (M0 ACL) for serverless rooms.
 */
export type P2PRoomStatePacket =
  | { type: 'CHAT_MESSAGE'; message: ChatMessage }
  | { type: 'ROOM_SWATCHES_STATE'; swatches: RoomSwatch[] }
  | { type: 'ROOM_GRID_STATE'; grid: CanvasGridConfig }
  | { type: 'ROOM_REF_BOARD_STATE'; board: RoomReferenceBoardState }
  /** The shared 3D reference scene (objects, camera, light; never model files) */
  | { type: 'ROOM_SCENE3D_STATE'; scene: unknown }
  | { type: 'LASER_POINTER'; packet: LaserPointerPacket }
  /** The host gave the paper another colour */
  | { type: 'PAPER_COLOR'; color: string }
  /** Asking for, and sending, a layer attachment (binary data a layer refers to by its SHA-256) */
  /** 3D layers and paint on 3D objects (room-3d.ts): a member asks, the host answers and tells the others */
  | { type: 'ROOM_3D_ASK'; id: number; msg: Room3DMessage }
  | { type: 'ROOM_3D_ANSWER'; id: number; answer: Room3DAnswer }
  | { type: 'ROOM_3D'; msg: Room3DMessage }
  | { type: 'ATTACHMENT_REQ'; hash: string }
  | { type: 'ATTACHMENT_DATA'; hash: string; data: Uint8Array }
  | {
      type: 'OP_LAYER_ACL_REQ';
      senderPeerId: string;
      senderUserId: string;
      layerId: string;
      action: P2PLayerAclAction;
      targetUserId?: string;
    }
  | {
      type: 'OP_REJECTED';
      requestType: 'OP_TILE_PATCH' | 'OP_LAYER_UPDATE_REQ' | 'OP_LAYER_DELETE_REQ' | 'OP_LAYER_ACL_REQ';
      layerId: string;
      reason: P2PLayerDenyReason;
      clientOpId?: string;
      /** For a refused stroke: the host's own copy of the touched tiles, so the member's canvas snaps back */
      revertTiles?: TileData[];
    };

export type P2PStarPacket =
  | {
      type: 'MEMBER_PERMISSION_UPDATE';
      peerId: string;
      userId: string;
      permission: 'editor' | 'viewer';
      members: P2PMemberInfo[];
    }
  | {
      type: 'HOST_KICKED';
      reason: 'kicked' | 'banned' | 'password_invalid';
      message: string;
    }
  | {
      type: 'HELLO';
      roomPassword?: string;
      protocolVersion: number;
      peerId: string;
      userId: string;
      displayName: string;
    }
  | {
      type: 'WELCOME_MANIFEST';
      roomTitle?: string;
      hasPassword?: boolean;
      defaultGuestRole?: 'editor' | 'viewer';
      protocolVersion: number;
      roomCode: string;
      hostPeerId: string;
      hostSeq: number;
      canvas: CanvasModel;
      layers: LayerModel[];
      members: P2PMemberInfo[];
      totalTileCount: number;
      layerTileCounts: Record<string, number>;
      /** Counts the host's canvas size changes; a painter's strokes carry it back */
      epoch?: number;
      /** The host changed the canvas size: this takes the place of the copy the painter has */
      resized?: boolean;
      /**
       * The host merges edits of the same tile and confirms them (TILE_ACK). Edits up to this one are in the tiles
       * sent along. Missing from versions that only pass tiles on.
       */
      tileSeq?: number;
    }
  | {
      type: 'SYNC_LAYER_TILES';
      vectorAdded?: VectorStroke[];
      layerId: string;
      tiles: TileData[];
      batchIndex: number;
      batchTotal: number;
      sentTilesSoFar: number;
      totalTileCount: number;
    }
  | {
      type: 'SYNC_COMPLETE';
      hostSeq: number;
      syncedTiles: number;
    }
  | {
      type: 'OP_TILE_PATCH';
      vectorAdded?: VectorStroke[];
      vectorRemovedIds?: string[];
      seq: number; // 成員送往房主時為 0，房主定序廣播時為權威 hostSeq (> 0)
      canvasId: string;
      layerId: string;
      tiles: TileData[];
      senderPeerId: string;
      senderUserId: string;
      senderName: string;
      timestamp: number;
      isUndo?: boolean;
      actionDesc?: string;
      clientOpId?: string;
      baseSeq?: number;
      layerType?: LayerType;
      samplePoints?: Array<{ x: number; y: number; pressure?: number }>;
      size?: number;
      /** Which canvas size a painter drew this on (see WELCOME_MANIFEST) */
      epoch?: number;
      /** The painter waits for a TILE_ACK, and `baseSeq` counts in the host's order */
      ordered?: boolean;
      /** What `tiles` looked like before this edit, for merging with edits the painter had not seen */
      bases?: TileBase[];
      /** Sent again after a reconnect, so the painter's new copy may lack it */
      resent?: boolean;
    }
  | {
      /** To the painter of an edit, in the same order as everyone else's edits */
      type: 'TILE_ACK';
      layerId: string;
      clientOpId: string;
      seq: number;
      /** The tiles as they are now, when they are not simply what the painter sent */
      tiles?: TileData[];
    }
  | {
      type: 'OP_LAYER_ADD_REQ';
      senderPeerId: string;
      senderUserId: string;
      request: P2PCreateLayerRequest;
    }
  | {
      type: 'OP_LAYER_DELETE_REQ';
      senderPeerId: string;
      senderUserId: string;
      layerId: string;
      keepContents?: boolean;
    }
  | {
      type: 'OP_LAYER_UPDATE_REQ';
      senderPeerId: string;
      senderUserId: string;
      request: P2PUpdateLayerRequest;
    }
  | {
      type: 'OP_LAYER_REORDER_REQ';
      senderPeerId: string;
      senderUserId: string;
      layerIds: string[];
    }
  | {
      type: 'LAYERS_SYNC';
      seq: number;
      canvasId: string;
      layers: LayerModel[];
      action: 'add' | 'delete' | 'update' | 'reorder' | 'snapshot';
      affectedLayerId?: string;
      deletedIds?: string[];
      liftedIds?: string[];
      requestId?: string;
      byUserId: string;
      byName: string;
    }
  | {
      type: 'CURSOR';
      senderPeerId: string;
      senderUserId: string;
      displayName: string;
      x: number;
      y: number;
      isDrawing: boolean;
      brushSize: number;
      shotId?: string | null;
    }
  | {
      type: 'PREVIEW_DAB';
      senderPeerId: string;
      senderUserId: string;
      displayName: string;
      layerId: string;
      dabs: Array<{ x: number; y: number; pressure: number }>;
      color: string;
      brushSize: number;
      opacity?: number;
      isEraser?: boolean;
      quickShapePreviewId?: number;
    }
  | {
      type: 'MEMBERS_UPDATE';
      members: P2PMemberInfo[];
    }
  | {
      type: 'HOST_LEAVING';
      reason: 'closed' | 'timeout';
      hostSeq: number;
    }
  | {
      type: 'PING' | 'PONG';
      ts: number;
    }
  | P2PVoicePacket
  | P2PRoomCollabPacket
  | P2PRoomStatePacket;

/**
 * 房主權威序號與圖層樹狀態協調器（無外部依賴，可直接單測）
 */
export class HostAuthoritySequencer {
  private seq: number = 0;
  private layerIdCounter: number = 0;
  private canvas: CanvasModel;
  private layers: LayerModel[];
  private members = new Map<string, P2PMemberInfo>();
  private readonly maxMembers: number;

  constructor(params: {
    canvas: CanvasModel;
    layers: LayerModel[];
    hostPeerId: string;
    hostUserId: string;
    hostDisplayName: string;
    initialSeq?: number;
    maxMembers?: number;
  }) {
    this.canvas = { ...params.canvas };
    this.layers = params.layers.map((l) => ({ ...l }));
    this.seq = params.initialSeq ?? 0;
    this.maxMembers = params.maxMembers ?? MAX_P2P_STAR_MEMBERS;
    this.members.set(params.hostPeerId, {
      peerId: params.hostPeerId,
      userId: params.hostUserId,
      displayName: params.hostDisplayName,
      role: 'host',
      permission: 'editor',
      joinedAt: Date.now(),
      connected: true,
    });
  }

  public getSeq(): number {
    return this.seq;
  }

  public getCanvas(): CanvasModel {
    return { ...this.canvas };
  }

  public getLayers(): LayerModel[] {
    return this.layers.map((l) => ({ ...l }));
  }

  public getMembers(): P2PMemberInfo[] {
    return Array.from(this.members.values()).map((m) => ({ ...m }));
  }

  public setCanvas(canvas: CanvasModel): void {
    this.canvas = { ...canvas, id: this.canvas.id };
  }

  /** The whole list as it is now, for one painter who has just received the canvas */
  public layersSnapshotPacket(): Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }> {
    return { type: 'LAYERS_SYNC', seq: this.seq, canvasId: this.canvas.id, layers: this.getLayers(), action: 'snapshot', byUserId: '', byName: '' };
  }

  public setLayersSnapshot(layers: LayerModel[]): void {
    this.layers = layers.map((l) => ({ ...l }));
  }

  public addMember(member: Omit<P2PMemberInfo, 'joinedAt'>): { ok: boolean; reason?: 'ROOM_FULL' } {
    if (!this.members.has(member.peerId) && this.members.size >= this.maxMembers) {
      return { ok: false, reason: 'ROOM_FULL' };
    }
    this.members.set(member.peerId, {
      ...member,
      permission: member.role === 'host' ? 'editor' : member.permission ?? 'editor',
      joinedAt: this.members.get(member.peerId)?.joinedAt ?? Date.now(),
    });
    return { ok: true };
  }

  public setMemberPermission(peerId: string, permission: 'editor' | 'viewer'): boolean {
    const member = this.members.get(peerId);
    if (!member || member.role === 'host') return false;
    member.permission = permission;
    return true;
  }

  public getMemberPermission(peerId: string): 'editor' | 'viewer' {
    return this.members.get(peerId)?.permission ?? 'editor';
  }

  public markMemberConnected(peerId: string, connected: boolean): void {
    const existing = this.members.get(peerId);
    if (existing) {
      existing.connected = connected;
    }
  }

  public removeMember(peerId: string): boolean {
    const existing = this.members.get(peerId);
    if (!existing || existing.role === 'host') return false;
    return this.members.delete(peerId);
  }

  /**
   * 為筆畫／瓦片修補分配嚴格遞增的房主權威序號
   */
  public assignTilePatchSeq(packet: Omit<Extract<P2PStarPacket, { type: 'OP_TILE_PATCH' }>, 'seq'>): Extract<
    P2PStarPacket,
    { type: 'OP_TILE_PATCH' }
  > {
    this.seq += 1;
    return {
      ...packet,
      seq: this.seq,
    };
  }

  /**
   * 房主權威新增圖層：統一分配 ID 與 sortOrder，回傳完整圖層清單與定序封包
   */
  public applyCreateLayer(
    senderUserId: string,
    senderName: string,
    req: P2PCreateLayerRequest
  ): {
    created: LayerModel;
    syncPacket: Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }>;
  } {
    this.seq += 1;
    this.layerIdCounter += 1;
    const now = Date.now();
    const newId = `p2p_layer_${now.toString(36)}_${this.layerIdCounter}_${Math.random().toString(36).slice(2, 6)}`;

    const sorted = [...this.layers].sort((a, b) => a.sortOrder - b.sortOrder);
    let insertIdx = sorted.length;
    if (req.aboveLayerId) {
      const idx = sorted.findIndex((l) => l.id === req.aboveLayerId);
      if (idx !== -1) insertIdx = idx + 1;
    } else if (req.belowLayerId) {
      const idx = sorted.findIndex((l) => l.id === req.belowLayerId);
      if (idx !== -1) insertIdx = idx;
    }

    const created: LayerModel = {
      id: newId,
      canvasId: this.canvas.id,
      parentId: req.parentId ?? null,
      ownerId: senderUserId,
      ownerDisplayName: senderName,
      name: req.name || `Layer ${sorted.length + 1}`,
      layerType: req.layerType || 'raster',
      blendMode: req.blendMode || 'normal',
      opacity: 1,
      isVisible: true,
      isLocked: false,
      alphaLocked: false,
      clipToBelow: false,
      sortOrder: insertIdx,
      aclMode: 'shared_all',
      isPublic: true, // P2P 好友同畫模式預設開放共同繪製，減少權限摩擦
      meta: req.meta ?? null,
      createdAt: now,
      updatedAt: now,
    };

    sorted.splice(insertIdx, 0, created);
    this.layers = sorted.map((l, idx) => ({ ...l, sortOrder: idx }));
    const createdNormalized = this.layers.find((l) => l.id === newId) ?? created;

    return {
      created: createdNormalized,
      syncPacket: {
        type: 'LAYERS_SYNC',
        seq: this.seq,
        canvasId: this.canvas.id,
        layers: this.getLayers(),
        action: 'add',
        affectedLayerId: createdNormalized.id,
        requestId: req.requestId,
        byUserId: senderUserId,
        byName: senderName,
      },
    };
  }

  /**
   * 房主權威刪除圖層（保留至少一個可繪製圖層）
   */
  public applyDeleteLayer(
    senderUserId: string,
    senderName: string,
    layerId: string,
    keepContents?: boolean
  ): {
    deletedIds: string[];
    liftedIds: string[];
    syncPacket: Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }>;
  } | null {
    const target = this.layers.find((l) => l.id === layerId);
    if (!target) return null;

    const nonMaskLayers = this.layers.filter((l) => l.layerType !== 'mask');
    if (nonMaskLayers.length <= 1 && target.layerType !== 'mask') {
      return null;
    }

    const deletedSet = new Set<string>([layerId]);
    const liftedIds: string[] = [];

    if (target.layerType === 'group') {
      if (keepContents) {
        for (const l of this.layers) {
          if (l.parentId === layerId) liftedIds.push(l.id);
        }
      } else {
        // 遞迴移除群組內子層
        let added = true;
        while (added) {
          added = false;
          for (const l of this.layers) {
            if (!deletedSet.has(l.id) && l.parentId && deletedSet.has(l.parentId)) {
              deletedSet.add(l.id);
              added = true;
            }
          }
        }
      }
    }

    // 連帶移除掛在已刪除圖層上的遮色片
    for (const l of this.layers) {
      if (l.layerType === 'mask' && l.parentId && deletedSet.has(l.parentId)) {
        deletedSet.add(l.id);
      }
    }

    const remaining = this.layers
      .filter((l) => !deletedSet.has(l.id))
      .map((l) => (liftedIds.includes(l.id) ? { ...l, parentId: target.parentId ?? null } : l))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((l, idx) => ({ ...l, sortOrder: idx }));

    if (remaining.filter((l) => l.layerType !== 'mask').length === 0) {
      return null;
    }

    this.seq += 1;
    this.layers = remaining;
    const deletedIds = Array.from(deletedSet);

    return {
      deletedIds,
      liftedIds,
      syncPacket: {
        type: 'LAYERS_SYNC',
        seq: this.seq,
        canvasId: this.canvas.id,
        layers: this.getLayers(),
        action: 'delete',
        affectedLayerId: layerId,
        deletedIds,
        liftedIds,
        byUserId: senderUserId,
        byName: senderName,
      },
    };
  }

  /**
   * 房主權威更新圖層屬性
   */
  public applyUpdateLayer(
    senderUserId: string,
    senderName: string,
    req: P2PUpdateLayerRequest
  ): Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }> | null {
    const idx = this.layers.findIndex((l) => l.id === req.layerId);
    if (idx === -1) return null;
    this.seq += 1;
    const { layerType, ...patch } = req.patch;
    const converted = convertLayerType(this.layers[idx], layerType, patch.meta);
    this.layers[idx] = {
      ...this.layers[idx],
      ...patch,
      ...converted,
      id: this.layers[idx].id,
      canvasId: this.canvas.id,
    };
    return {
      type: 'LAYERS_SYNC',
      seq: this.seq,
      canvasId: this.canvas.id,
      layers: this.getLayers(),
      action: 'update',
      affectedLayerId: req.layerId,
      byUserId: senderUserId,
      byName: senderName,
    };
  }

  /**
   * M0: 房主權威套用圖層歸屬／鎖定變更（認領、釋放、轉移、鎖定）
   */
  public applyLayerAcl(
    senderUserId: string,
    senderName: string,
    layerId: string,
    patch: Partial<Pick<LayerModel, 'ownerId' | 'isPublic' | 'isLocked'>>
  ): Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }> | null {
    const idx = this.layers.findIndex((l) => l.id === layerId);
    if (idx === -1) return null;
    this.seq += 1;
    this.layers[idx] = { ...this.layers[idx], ...patch, updatedAt: Date.now() };
    return {
      type: 'LAYERS_SYNC',
      seq: this.seq,
      canvasId: this.canvas.id,
      layers: this.getLayers(),
      action: 'update',
      affectedLayerId: layerId,
      byUserId: senderUserId,
      byName: senderName,
    };
  }

  /**
   * 房主權威重排圖層順序
   */
  public applyReorderLayers(
    senderUserId: string,
    senderName: string,
    layerIds: string[]
  ): Extract<P2PStarPacket, { type: 'LAYERS_SYNC' }> {
    this.seq += 1;
    // A layer the list leaves out (made meanwhile, or a mask) stays above the one it was above
    const now = [...this.layers].sort((a, b) => a.sortOrder - b.sortOrder);
    const wanted = reorderedLayout(now, [...new Set(layerIds)]).map((l, idx) => ({ ...l, sortOrder: idx }));
    const ordered = tidyLayerModels(wanted).layers.sort((a, b) => a.sortOrder - b.sortOrder);
    this.layers = ordered.map((l, idx) => ({ ...l, sortOrder: idx }));
    return {
      type: 'LAYERS_SYNC',
      seq: this.seq,
      canvasId: this.canvas.id,
      layers: this.getLayers(),
      action: 'reorder',
      byUserId: senderUserId,
      byName: senderName,
    };
  }
}

/** Queued with everyone else's edits, because the order between them and a confirmation matters */
export function ownTilePatchConfirmation(
  canvasId: string, layerId: string, clientOpId: string, seq: number, tiles: TileData[],
  { storedSeq, part, roomOrdered = true }: {
    storedSeq?: number;
    /** The tiles this is about, when the edit is sent in parts */
    part?: Array<{ col: number; row: number }>;
    /** `seq` counts the edits of a direct room, not those of the stored canvas */
    roomOrdered?: boolean;
  } = {},
): OpBroadcastPacket {
  return {
    type: 'OP_BROADCAST',
    canvasId,
    seq,
    storedSeq,
    userId: 'p2p-host',
    displayName: '',
    layerId,
    opType: 'TILE_PATCH',
    payload: { tiles, ackOf: clientOpId, part, roomOrdered },
    timestamp: Date.now(),
  };
}
