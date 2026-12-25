import type { CanvasSticker } from '@atelier/shared';

export type ReactionStickerId =
  | 'slacking'
  | 'amazingCollab'
  | 'greatSketch'
  | 'helpMe'
  | 'speedRun'
  | 'hurryUp';

export interface ReactionStickerPreset {
  id: ReactionStickerId;
  bgColor: string;
}

export const PRESET_REACTION_STICKERS: ReadonlyArray<ReactionStickerPreset> = [
  { id: 'slacking', bgColor: '#3b82f6' },
  { id: 'amazingCollab', bgColor: '#8b5cf6' },
  { id: 'greatSketch', bgColor: '#10b981' },
  { id: 'helpMe', bgColor: '#f97316' },
  { id: 'speedRun', bgColor: '#ec4899' },
  { id: 'hurryUp', bgColor: '#ef4444' },
];

export function buildReactionStickerDataUrl(text: string, bgColor: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 90;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = bgColor;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(4, 4, 232, 82, 16);
  } else {
    const r = 16;
    ctx.moveTo(4 + r, 4);
    ctx.lineTo(236 - r, 4);
    ctx.quadraticCurveTo(236, 4, 236, 4 + r);
    ctx.lineTo(236, 86 - r);
    ctx.quadraticCurveTo(236, 86, 236 - r, 86);
    ctx.lineTo(4 + r, 86);
    ctx.quadraticCurveTo(4, 86, 4, 86 - r);
    ctx.lineTo(4, 4 + r);
    ctx.quadraticCurveTo(4, 4, 4 + r, 4);
    ctx.closePath();
  }
  ctx.fill();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 120, 45);

  return canvas.toDataURL('image/png');
}

export function createReactionStickerInput(params: {
  title: string;
  text: string;
  bgColor: string;
  ownerId: string;
  ownerName: string;
}): Omit<CanvasSticker, 'id' | 'createdAt'> {
  return {
    canvasId: '',
    ownerId: params.ownerId,
    ownerName: params.ownerName,
    title: params.title,
    imageUrl: buildReactionStickerDataUrl(params.text, params.bgColor),
    x: 300,
    y: 300,
    width: 200,
    height: 75,
    opacity: 0.95,
    isLocked: false,
    isFlippedH: false,
    isGrayscale: false,
    isPinnedToScreen: false,
    isShared: true,
  };
}
