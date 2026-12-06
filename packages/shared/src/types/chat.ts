export interface ChatMessage {
  id: string;
  canvasId: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  color: string;
  text: string;
  timestamp: number;
  /** A layer picture shared from the layer menu (Socket.IO rooms and P2P rooms) */
  attachment?: ChatLayerAttachment | null;
}

/** A snapshot of one layer (or a merged preview of several) sent into the room chat */
export interface ChatLayerAttachment {
  kind: 'layer_image';
  layerId?: string;
  layerName: string;
  /** Layer type, or 'merged' for a multi-layer preview */
  layerType?: string;
  width: number;
  height: number;
  /** data:image/(png|webp|jpeg);base64,… */
  imageDataUrl: string;
}

/** Longest side of a shared layer picture, in pixels */
export const CHAT_ATTACHMENT_MAX_SIDE = 1280;
/** Upper bound on the data URL length (≈ 1.1 MB of image bytes) */
export const CHAT_ATTACHMENT_MAX_BYTES = 1_500_000;
export const CHAT_LAYER_NAME_MAX = 60;
export const CHAT_TEXT_MAX = 500;

const DATA_URL = /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const LAYER_TYPE = /^[a-z_]{1,24}$/;

/**
 * Validates an attachment from the wire. Returns null for anything that is not a well-formed
 * PNG / WebP / JPEG data URL within `maxBytes`, with sane dimensions; trims the layer name.
 */
export function normalizeChatAttachment(raw: unknown, maxBytes = CHAT_ATTACHMENT_MAX_BYTES): ChatLayerAttachment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.kind !== 'layer_image') return null;
  const url = value.imageDataUrl;
  if (typeof url !== 'string' || url.length > maxBytes || !DATA_URL.test(url)) return null;
  const side = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= CHAT_ATTACHMENT_MAX_SIDE ? n : null);
  const width = side(value.width);
  const height = side(value.height);
  if (width === null || height === null) return null;
  const name = typeof value.layerName === 'string' ? value.layerName.replace(/[\u0000-\u001f]/g, ' ').trim() : '';
  const out: ChatLayerAttachment = {
    kind: 'layer_image',
    layerName: Array.from(name || 'Layer').slice(0, CHAT_LAYER_NAME_MAX).join(''),
    width,
    height,
    imageDataUrl: url,
  };
  if (typeof value.layerId === 'string' && value.layerId.length > 0 && value.layerId.length <= 64) out.layerId = value.layerId;
  if (typeof value.layerType === 'string' && LAYER_TYPE.test(value.layerType)) out.layerType = value.layerType;
  return out;
}

/** Byte length of the image a data URL carries */
export function dataUrlByteLength(url: string): number {
  const comma = url.indexOf(',');
  const b64 = comma < 0 ? '' : url.slice(comma + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}
