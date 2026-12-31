export type ServerRole = 'admin' | 'member' | 'guest';
export type CanvasRole = 'owner' | 'admin' | 'editor' | 'viewer';
export type AccessMode = 'invite' | 'password' | 'whitelist';

export interface FolderAccessRequest {
  folderId: string;
  requesterId: string;
  requesterName: string;
  ownerId: string;
  status: 'pending' | 'approved';
}
// 'mask': a layer mask, attached to the layer named by its parentId (white shows, black/empty hides)
// 'text': pixels are rendered from meta.text, so the text stays editable
// 'scene3d': independent 3D reference/render layer with offscreen pixel cache & reference-only default export
export const LAYER_TYPES = ['raster', 'folder', 'group', 'adjustment', 'vector', 'mask', 'text', 'scene3d'] as const;
export type LayerType = typeof LAYER_TYPES[number];

export interface LayerScene3DMeta {
  /** Storage key identifying this 3D layer's scene inside scene3dStore and .lumina archives */
  sceneKey: string;
  /** Default false: reference-only layer excluded from flat/image exports unless opted in */
  includeInExport?: boolean;
  /** Render style cached into this layer's offscreen pixel buffer */
  style?: 'shaded' | 'lineart' | 'silhouette';
  /** Monotonic revision of the offscreen render cache (for zero-idle-cost caching) */
  cacheVersion?: number;
  /** Optional embedded normalized Scene3D snapshot for seamless cross-device & legacy upgrade persistence */
  sceneData?: Record<string, unknown>;
}

export interface TextStyleRun {
  start: number;
  end: number;
  color?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  /** Extra space after each character of the run, thousandths of an em (kerning of selected pairs). */
  tracking?: number;
}

export interface LayerTextMeta {
  content: string;
  /** Top-left of the text block in canvas pixels */
  x: number;
  y: number;
  vertical: boolean;
  fontFamily: string;
  fontSize: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  /** Multiple of fontSize */
  lineHeight: number;
  /** Style overrides at UTF-16 offsets [start, end). */
  runs?: TextStyleRun[];
  bold?: boolean;
  italic?: boolean;
  /** Thousandths of an em. */
  letterSpacing?: number;
  /** 'justify' spreads every line but a paragraph's last to the full width; 'distribute' spreads every line. */
  align?: 'start' | 'center' | 'end' | 'justify' | 'distribute';
  /** Glyph scale: horizontal (長體 < 1 < 平體) and vertical, 1 = 100 %. */
  scaleX?: number;
  scaleY?: number;
  box?: { width: number; height: number } | null;
  paintOrder?: 'stroke-behind' | 'stroke-front';
  shadow?: { color: string; offsetX: number; offsetY: number; blur: number; opacity: number } | null;
  kinsoku?: boolean;
  /** 雙重描邊: a second outline wrapped around the inner stroke (px beyond it) */
  outerStrokeWidth?: number;
  outerStrokeColor?: string;
  /** Non-destructive rotation of the whole text block about its centre, in degrees */
  rotationDeg?: number;
  underline?: boolean;
  strikethrough?: boolean;
  /** 文字底框 behind the block (captions, narration boxes) */
  background?: TextBackgroundMeta | null;
  /** Linear gradient fill replacing the glyph colours */
  gradientFill?: TextGradientMeta | null;
  /** Arc / wave / flag warp of the rendered block; amount −100..100 */
  warp?: TextWarpMeta | null;
  /** 路徑文字: horizontal text set along a curve (replaces warp while set) */
  path?: TextPathMeta | null;
  /** 形狀內自動排版文字 (Text-in-Shape): flows lines inside a shape boundary with inner padding */
  shapeBox?: TextShapeBoxMeta | null;
}

export type TextShapeKind = 'rect' | 'ellipse' | 'speech' | 'thought' | 'spiky';
export interface TextShapeBoxMeta {
  shape: TextShapeKind;
  /** Inner margin between shape contour and text flow in canvas pixels */
  padding: number;
  /** Whether to render the vector shape backdrop and border behind the text */
  showOutline?: boolean;
  fillColor?: string;
  fillOpacity?: number;
  strokeColor?: string;
  strokeWidth?: number;
}

export interface TextBackgroundMeta { color: string; opacity: number; padding: number; radius: number }
export interface TextGradientMeta { from: string; to: string; angle: number }
export type TextWarpStyle = 'none' | 'arc' | 'wave' | 'flag';
export interface TextWarpMeta { style: TextWarpStyle; amount: number }
export type TextPathKind = 'arc' | 'circle' | 'ellipse' | 'polygon' | 'wave' | 'custom';
/**
 * The path is the first line's baseline. `bend` (−100..100) shapes the preset curves (negative
 * flips them); `points` are the drawn path for 'custom', flat [x0, y0, x1, y1, …] in canvas
 * pixels relative to the text's x / y. `offset` moves the text along the path, `shift` lifts it off it.
 *
 * Closed shapes ('circle', 'ellipse', 'polygon') go all the way round: the text starts centred at the
 * top (negative bend: centred at the bottom, read on the inside) and `offset` turns the start point.
 * `radius` is the shape's radius in canvas pixels (missing / 0 = sized so the text just fits once round),
 * `aspect` the ellipse's height ÷ width, `sides` the polygon's number of sides.
 */
export interface TextPathMeta {
  kind: TextPathKind; bend: number; offset: number; shift: number; points?: number[];
  radius?: number; aspect?: number; sides?: number;
}

/** Free-form per-layer data the server stores as JSON */
import type { TransformKeyframe } from '../animation/keyframes';
import type { VectorShapeKey } from '../animation/vector-shape';
import type { DeformAnimMeta } from '../animation/deform-keyframes';
import type { SkeletonRigMeta } from '../animation/skeleton';
import type { MotionBlurMeta } from '../animation/motionBlur';
import type { CameraFrameMeta } from '../animation/camera';
import type { ShotMeta } from '../animation/shots';
import type { PageMeta } from '../canvas/pages';
import type { AudioTrackMeta } from '../animation/audio';
import type { SubtitleTrackMeta } from '../animation/subtitles';
import type { StoryboardDocument } from '../animation/storyboard';
import type { CanvasUnit } from '../canvas/canvas-units';
import type { LayerColorMeta } from '../canvas/layer-color';
import type { FoilMotion } from '../canvas/foil-motion';
import type { LayerEffectsMeta } from '../canvas/layer-effects';
import type { LayerFilterMask } from '../canvas/filter-mask';
import type { LayerAdjustment } from '../adjustment/adjustment-layer';
import type { AdjustmentKey } from '../adjustment/adjustment-keys';
import type { LayerRulerMeta } from '../ruler/layer-ruler';
import type { LiveLayerMeta } from '../live/live-layer';
import type { CelSpacing } from '../animation/spacing';
import type { CelLook, CelPaintMeta, CelPart, PaintSwatch } from '../animation/celPaint';

export type CelMark = 'key' | 'inbetween';

export interface TimelineLabel {
  /** Zero-based frame index on the timeline */
  frame: number;
  text: string;
}

export interface LayerMeta {
  originalAuthor?: string;
  paletteColor?: string | null;
  layerColor?: LayerColorMeta | null;
  effects?: LayerEffectsMeta | null;
  ruler?: LayerRulerMeta | null;
  /**
   * On a group: it is a CSP-style animation folder, each child layer one cel (bottom = first).
   * shared: other painters can see the track. Adding cels requires the owner's approval.
   */
  /** length: timeline length in frames set by the painter (none = up to the end of the longest track) */
  /**
   * holdLast: the last cel of the track stays on screen to the end of the timeline (set on new tracks; tracks
   * made before it, or imported, end where their last hold ends)
   */
  animation?: { fps: number; shared?: boolean; length?: number; holdLast?: boolean; labels?: TimelineLabel[]; storyboard?: StoryboardDocument; palette?: PaintSwatch[]; celLook?: CelLook };
  /**
   * On a cel (a child of an animation folder): how many timeline frames it stays on screen, and
   * ref = the cel it shows instead of itself (reusing one drawing; such entries are empty groups).
   * mark = key (○) / inbetween (●) cel badge; note = short per-cel memo shown in tooltips.
   * gapBefore = empty timeline frames before this cel starts (shifts this clip/folder right).
   * clipBreak = explicit CSP-style track clip split boundary immediately before this cel.
   * end = on the last cel of a `holdLast` track: the painter ended it here. It counts only while it equals
   * `hold`, so anything that changes the hold (a cel put after it, an older version) takes it back.
   */
  cel?: {
    /** true 時保留在動畫資料夾內，不排入時間軸，仍可供 ref 參照或重新指定。舊檔未設定視為 false。 */
    unassigned?: boolean;
    hold?: number;
    ref?: string;
    mark?: CelMark;
    note?: string;
    gapBefore?: number;
    clipBreak?: boolean;
    end?: number;
    /** On a key drawing: how the in-betweens up to the next key are spaced (animation/spacing.ts) */
    spacing?: CelSpacing;
    /** Drawn by 自動產生中割: a print of the lines as they were made. Another print now = changed by hand since */
    drawn?: string;
  };
  /** On the colour layer of a cel: what 跨格自動上色 filled (animation/celPaint.ts); the palette is on the animation folder */
  celPaint?: CelPaintMeta;
  /** On the other layers of a coloured cel: the shadow, highlight and line layers made from the drawing, and the drawing itself */
  celPart?: CelPart;
  /** A print of a line layer as it was made. Another print now = changed by hand since, so it is not made again */
  celPrint?: string;
  /** Non-destructive keyframe transform track (supports interpolation & joint pivot) */
  keyframes?: TransformKeyframe[];
  /** Non-destructive deform animation keyframes (puppet pins / mesh grid) */
  deformAnim?: DeformAnimMeta | null;
  vectorShapeKeys?: VectorShapeKey[];
  /** On a group: 2D skeleton rig animation with FK/IK, bindings & pose keyframes */
  rig?: SkeletonRigMeta | null;
  /** Optional motion blur & trailing afterimage ghosting settings */
  motionBlur?: MotionBlurMeta | null;
  /** Optional multiplane depth Z offset on a layer or group (0 = legacy / neutral plane) */
  depth?: { z?: number };
  /** On a group: 2D camera framing box whose motion is driven by `keyframes` */
  camera?: CameraFrameMeta;
  /** On a top-level group: this folder is a shot of a multi-shot project (animation/shots.ts) */
  shot?: ShotMeta;
  /** On a top-level group: this folder is a page of a multi-page work (canvas/pages.ts) */
  page?: PageMeta;
  /** On a group: timeline audio track metadata (binary audio stays local in IndexedDB) */
  audio?: AudioTrackMeta;
  /** On a group: timeline subtitle & dialogue track metadata */
  subtitle?: SubtitleTrackMeta;
  /** On a mask layer: white hides and black shows */
  maskInverted?: boolean;
  /** Non-destructive color adjustment applied at this layer's position. */
  adjustment?: LayerAdjustment;
  /** On an adjustment layer: its parameters keyed on the timeline (adjustment-keys.ts) */
  adjustmentKeys?: AdjustmentKey[];
  /** The frame whose value `adjustment` holds while keys are set */
  adjustmentKeysFrame?: number;
  text?: LayerTextMeta;
  /** Live layer recipe (clone / transform / fill / file); see live/live-layer.ts */
  live?: LiveLayerMeta;
  /** Independent 3D scene layer metadata (M3) */
  scene3d?: LayerScene3DMeta | null;
  /** On a foil layer: how the card of the tilt preview turns (canvas/foil-motion.ts) */
  foilMotion?: FoilMotion | null;
  /** Non-destructive per-layer filter masks (M6.3) */
  filterMasks?: LayerFilterMask[];
}
export type LayerACLMode = 'owner_only' | 'shared_all' | 'custom';
export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color_dodge'
  | 'color_burn'
  | 'hard_light'
  | 'soft_light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'
  | 'add'
  | string;

export interface UserModel {
  id: string;
  username: string;
  displayName: string;
  passwordHash?: string;
  avatarUrl: string | null;
  serverRole: ServerRole;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export type RoomVisibility = 'public' | 'unlisted' | 'whitelist';
export type RoomDefaultGuestRole = 'editor' | 'viewer';
export const PUBLIC_ROOM_TAGS = ['free_draw', 'draw_tea', 'anim_relay', 'practice', 'spectate'] as const;
export type PublicRoomTagId = (typeof PUBLIC_ROOM_TAGS)[number];

export interface PublicRoomSummary {
  id: string;
  mode: 'server' | 'p2p' | 'tunnel';
  serverUrl?: string;
  title: string;
  ownerId?: string;
  ownerName: string;
  width: number;
  height: number;
  onlineCount: number;
  maxMembers: number;
  tags: string[];
  hasPassword: boolean;
  requireApproval: boolean;
  defaultGuestRole: RoomDefaultGuestRole;
  inviteCode?: string | null;
  roomCode?: string;
  signalingUrl?: string;
  updatedAt: number;
}

export interface RoomKnockRequest {
  canvasId: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  isGuest: boolean;
  requestedAt: number;
}

export interface RoomBannedUserInfo {
  userId: string;
  displayName?: string;
  bannedAt: number;
  bannedBy?: string;
}

export type CanvasMode = 'fixed' | 'infinite';
export type CanvasColorDepth = 8 | 16;
export type CanvasColorSpace = 'srgb' | 'display-p3';

export interface InfiniteExportFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasModel {
  colorDepth?: CanvasColorDepth;
  colorSpace?: CanvasColorSpace;
  canvasMode?: CanvasMode;
  visibility?: RoomVisibility;
  tags?: string[];
  maxMembers?: number;
  defaultGuestRole?: RoomDefaultGuestRole;
  requireApproval?: boolean;
  bannedUsers?: RoomBannedUserInfo[];
  id: string;
  ownerId: string;
  title: string;
  width: number;
  height: number;
  dpi: number;
  unit?: CanvasUnit;
  bgColor: string;
  accessMode: AccessMode;
  inviteCode: string | null;
  roomPassHash: string | null; // never sent to clients; they get hasPassword instead
  hasPassword?: boolean;
  group?: { id: string; title: string; ownerId: string };
  latestSeq: number;
  createdAt: number;
  updatedAt: number;
}

export interface CanvasMemberModel {
  canvasId: string;
  userId: string;
  role: CanvasRole;
  canCreateLayer: boolean;
  canDeleteOtherLayer: boolean;
  canExport: boolean;
  canManageMembers: boolean;
  joinedAt: number;
}

export interface LayerModel {
  id: string;
  canvasId: string;
  parentId: string | null;
  ownerId: string | null;
  ownerDisplayName?: string | null;
  name: string;
  layerType: LayerType;
  blendMode: BlendMode;
  opacity: number;
  isVisible: boolean;
  isLocked: boolean;
  alphaLocked: boolean;
  clipToBelow: boolean;
  sortOrder: number;
  aclMode: LayerACLMode;
  isPublic: boolean;
  screentoneEnabled?: boolean;
  screentoneLpi?: number;
  screentoneAngle?: number;
  screentoneDotScale?: number;
  meta?: LayerMeta | null;
  createdAt: number;
  updatedAt: number;
}

export interface LayerPermissionModel {
  layerId: string;
  userId: string;
  canDraw: boolean;
  canErase: boolean;
  canFilter: boolean;
  canModifyProps: boolean;
}

export interface CanvasSnapshotModel {
  id: string;
  canvasId: string;
  seq: number;
  storagePath: string;
  byteSize: number;
  createdAt: number;
}

export interface CanvasOpModel {
  canvasId: string;
  seq: number;
  userId: string;
  layerId: string | null;
  opType: string;
  payloadBlob: Uint8Array;
  createdAt: number;
}
