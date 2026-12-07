/**
 * A1 Sprite Sheet export: every distinct frame laid out on one PNG in a grid, plus a JSON atlas in
 * the common "hash" layout (frames → frame rect, sourceSize, duration) that game engines read.
 */
export interface SpriteSheetPlan {
  columns: number;
  rows: number;
  /** Size of one cell (the frame after any downscale) */
  cellWidth: number;
  cellHeight: number;
  padding: number;
  sheetWidth: number;
  sheetHeight: number;
  /** Downscale applied so the sheet fits `maxSide` */
  scale: number;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
}

export const SPRITE_SHEET_MAX_SIDE = 8192;

export function planSpriteSheet(
  frameCount: number,
  frameWidth: number,
  frameHeight: number,
  options: { columns?: number; padding?: number; maxSide?: number } = {},
): SpriteSheetPlan {
  const count = Math.max(1, Math.floor(frameCount));
  const padding = Math.max(0, Math.min(64, Math.floor(options.padding ?? 0)));
  const maxSide = Math.max(64, Math.floor(options.maxSide ?? SPRITE_SHEET_MAX_SIDE));
  const wanted = Math.floor(options.columns ?? 0);
  const columns = Math.max(1, Math.min(count, wanted > 0 ? wanted : Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / columns);
  const fullW = columns * frameWidth + (columns - 1) * padding;
  const fullH = rows * frameHeight + (rows - 1) * padding;
  const scale = Math.min(1, (maxSide - (columns - 1) * padding) / (columns * frameWidth), (maxSide - (rows - 1) * padding) / (rows * frameHeight));
  const cellWidth = Math.max(1, Math.floor(frameWidth * scale));
  const cellHeight = Math.max(1, Math.floor(frameHeight * scale));
  const rects = Array.from({ length: count }, (_, i) => ({
    x: (i % columns) * (cellWidth + padding),
    y: Math.floor(i / columns) * (cellHeight + padding),
    w: cellWidth,
    h: cellHeight,
  }));
  return {
    columns,
    rows,
    cellWidth,
    cellHeight,
    padding,
    sheetWidth: scale < 1 ? columns * cellWidth + (columns - 1) * padding : fullW,
    sheetHeight: scale < 1 ? rows * cellHeight + (rows - 1) * padding : fullH,
    scale,
    rects,
  };
}

export interface SpriteAtlas {
  frames: Record<string, {
    frame: { x: number; y: number; w: number; h: number };
    rotated: false;
    trimmed: false;
    spriteSourceSize: { x: 0; y: 0; w: number; h: number };
    sourceSize: { w: number; h: number };
    duration: number;
  }>;
  meta: {
    app: string;
    version: string;
    image: string;
    format: 'RGBA8888';
    size: { w: number; h: number };
    scale: string;
    fps: number;
    frameTags: Array<{ name: string; from: number; to: number; direction: 'forward' }>;
  };
}

export function spriteFrameName(index: number): string {
  return `frame_${String(index).padStart(4, '0')}`;
}

/** The JSON atlas; `holds` is how many timeline frames each sheet frame stays on screen */
export function buildSpriteAtlas(plan: SpriteSheetPlan, holds: readonly number[], fps: number, imageName: string, tagName = 'animation'): SpriteAtlas {
  const frameMs = 1000 / Math.max(1, fps);
  const frames: SpriteAtlas['frames'] = {};
  plan.rects.forEach((rect, i) => {
    frames[spriteFrameName(i)] = {
      frame: { ...rect },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: rect.w, h: rect.h },
      sourceSize: { w: rect.w, h: rect.h },
      duration: Math.round(Math.max(1, holds[i] ?? 1) * frameMs),
    };
  });
  return {
    frames,
    meta: {
      app: 'Lumina Drift',
      version: '1.6',
      image: imageName,
      format: 'RGBA8888',
      size: { w: plan.sheetWidth, h: plan.sheetHeight },
      scale: String(Math.round(plan.scale * 1000) / 1000),
      fps,
      frameTags: [{ name: tagName, from: 0, to: plan.rects.length - 1, direction: 'forward' }],
    },
  };
}
