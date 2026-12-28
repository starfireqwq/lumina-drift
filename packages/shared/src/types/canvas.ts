import {
  AccessMode,
  RoomVisibility,
  RoomDefaultGuestRole,
  BlendMode,
  CanvasMemberModel,
  CanvasColorDepth,
  CanvasColorSpace,
  CanvasMode,
  CanvasModel,
  CanvasRole,
  LayerACLMode,
  LayerMeta,
  LayerModel,
  LayerPermissionModel,
  LayerType,
  ServerRole,
} from './models';
import type { CanvasUnit } from '../canvas/canvas-units';

export const CANVAS_MIN_DIMENSION = 64;
export const CANVAS_MAX_DIMENSION = 32768;
export const INFINITE_TILE_COORD_LIMIT = 4096;
export const INFINITE_WORLD_COORD_LIMIT = INFINITE_TILE_COORD_LIMIT * 256;

export interface CreateCanvasDto {
  colorDepth?: CanvasColorDepth;
  colorSpace?: CanvasColorSpace;
  canvasMode?: CanvasMode;
  visibility?: RoomVisibility;
  tags?: string[];
  maxMembers?: number;
  defaultGuestRole?: RoomDefaultGuestRole;
  requireApproval?: boolean;
  title: string;
  width?: number;
  height?: number;
  dpi?: number;
  unit?: CanvasUnit;
  bgColor?: string;
  accessMode?: AccessMode;
  roomPassword?: string;
  groupId?: string;
  newGroupTitle?: string;
}

export interface UpdateCanvasDto {
  colorSpace?: CanvasColorSpace;
  visibility?: RoomVisibility;
  tags?: string[];
  maxMembers?: number;
  defaultGuestRole?: RoomDefaultGuestRole;
  requireApproval?: boolean;
  title?: string;
  bgColor?: string;
  accessMode?: AccessMode;
  roomPassword?: string | null;
}

export interface AddCanvasMemberDto {
  username?: string;
  userId?: string;
  role?: AssignableCanvasRole;
}

export interface JoinCanvasDto {
  canvasId?: string;
  inviteCode?: string;
  roomPassword?: string;
}

export interface CanvasDetailResponse {
  canvas: CanvasModel;
  myMembership?: CanvasMemberModel | null;
  hasGroupAccess?: boolean;
  layers: LayerModel[];
}

export interface CreateLayerDto {
  name: string;
  parentId?: string | null;
  aboveLayerId?: string | null;
  /** Directly below this layer instead (used when nothing is below the spot) */
  belowLayerId?: string | null;
  layerType?: LayerType;
  blendMode?: BlendMode;
  opacity?: number;
  sortOrder?: number;
  aclMode?: LayerACLMode;
  isPublic?: boolean;
  screentoneEnabled?: boolean;
  screentoneLpi?: number;
  screentoneAngle?: number;
  screentoneDotScale?: number;
  meta?: LayerMeta | null;
}

export interface UpdateLayerDto {
  name?: string;
  blendMode?: BlendMode;
  opacity?: number;
  isVisible?: boolean;
  isLocked?: boolean;
  alphaLocked?: boolean;
  clipToBelow?: boolean;
  sortOrder?: number;
  parentId?: string | null;
  aclMode?: LayerACLMode;
  isPublic?: boolean;
  screentoneEnabled?: boolean;
  screentoneLpi?: number;
  screentoneAngle?: number;
  screentoneDotScale?: number;
  meta?: LayerMeta | null;
  /** Only 'raster' on a text layer (rasterize: the text stops being editable) */
  layerType?: LayerType;
}

export interface SetLayerPermissionDto {
  userId: string;
  canDraw?: boolean;
  canErase?: boolean;
  canFilter?: boolean;
  canModifyProps?: boolean;
}

export interface LayerWithPermissions extends LayerModel {
  permissions?: LayerPermissionModel[];
}

export type AssignableCanvasRole = Exclude<CanvasRole, 'owner'>;

export interface UpdateCanvasMemberRoleDto {
  role: AssignableCanvasRole;
}

export interface CanvasMemberInfo extends CanvasMemberModel {
  username: string;
  displayName: string;
  avatarUrl: string | null;
  serverRole: ServerRole;
  isOnline?: boolean;
  lastSeenAt?: number | null;
  drawTimeMs?: number;
}

export interface CanvasMembersResponse {
  canvasId: string;
  ownerId: string;
  members: CanvasMemberInfo[];
}

export interface UpdateCanvasMemberRoleResponse {
  member: CanvasMemberModel;
}

/**
 * 非破壞性用紙紋理 (canvas paper texture). A procedural, seamless 256×256 grain laid over the
 * whole picture on this viewer's screen only (it never changes a pixel of any layer) and baked
 * into flat exports when asked.
 */
export const PAPER_TEXTURE_KINDS = ['coldPress', 'sketch', 'linen', 'washi', 'kraft', 'halftone'] as const;
export type PaperTextureKind = (typeof PAPER_TEXTURE_KINDS)[number];
export const PAPER_TEXTURE_BLEND_MODES = ['multiply', 'overlay', 'soft-light', 'linear-burn'] as const;
export type PaperTextureBlendMode = (typeof PAPER_TEXTURE_BLEND_MODES)[number];
export const PAPER_TEXTURE_MIN_SCALE = 0.25;
export const PAPER_TEXTURE_MAX_SCALE = 4;

export interface CanvasPaperTexture {
  enabled: boolean;
  kind: PaperTextureKind;
  /** Grain size: 1 = one texel per canvas pixel; 0.25–4 */
  scale: number;
  /** 0–1 */
  strength: number;
  blendMode: PaperTextureBlendMode;
}

export const DEFAULT_PAPER_TEXTURE: CanvasPaperTexture = {
  enabled: false,
  kind: 'coldPress',
  scale: 1,
  strength: 0.45,
  blendMode: 'multiply',
};

export function normalizePaperTexture(raw?: Partial<CanvasPaperTexture> | null): CanvasPaperTexture {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PAPER_TEXTURE };
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
  return {
    enabled: raw.enabled === true,
    kind: (PAPER_TEXTURE_KINDS as readonly string[]).includes(raw.kind as string) ? raw.kind as PaperTextureKind : DEFAULT_PAPER_TEXTURE.kind,
    scale: Math.max(PAPER_TEXTURE_MIN_SCALE, Math.min(PAPER_TEXTURE_MAX_SCALE, num(raw.scale, DEFAULT_PAPER_TEXTURE.scale))),
    strength: Math.max(0, Math.min(1, num(raw.strength, DEFAULT_PAPER_TEXTURE.strength))),
    blendMode: (PAPER_TEXTURE_BLEND_MODES as readonly string[]).includes(raw.blendMode as string)
      ? raw.blendMode as PaperTextureBlendMode : DEFAULT_PAPER_TEXTURE.blendMode,
  };
}

/** True when the texture changes what is shown (on and stronger than nothing) */
export function isPaperTextureVisible(cfg?: Partial<CanvasPaperTexture> | null): boolean {
  const n = normalizePaperTexture(cfg);
  return n.enabled && n.strength > 0;
}
