import {
  DEFAULT_SUBTITLE_STYLE,
  findActiveSubtitlesAtFrame,
  normalizeSubtitleStyle,
  type SubtitleCue,
  type SubtitleStyle,
} from '@atelier/shared';

export interface SubtitleSafeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RenderedSubtitleBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  lines: string[];
  safeBox: SubtitleSafeBox;
}

export function getSubtitleSafeBox(
  canvasWidth: number,
  canvasHeight: number,
  safeMarginRatio = DEFAULT_SUBTITLE_STYLE.safeMarginRatio
): SubtitleSafeBox {
  const w = Math.max(1, canvasWidth);
  const h = Math.max(1, canvasHeight);
  const ratio = Math.max(0.05, Math.min(0.25, Number.isFinite(safeMarginRatio) ? safeMarginRatio : 0.1));
  const mx = w * ratio;
  const my = h * ratio;
  return {
    x: mx,
    y: my,
    width: Math.max(1, w - mx * 2),
    height: Math.max(1, h - my * 2),
  };
}

/**
 * Wraps multi-script text (Traditional/Simplified Chinese, Japanese, English) so no line exceeds `maxWidth`.
 */
export function wrapSubtitleLines(
  measure: (text: string) => number,
  rawText: string,
  maxWidth: number
): string[] {
  const limit = Math.max(16, maxWidth);
  const paragraphs = rawText.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      out.push('');
      continue;
    }
    const tokens = para.match(/(\s+|[\u3000-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[^\s\u3000-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+)/g) ?? [para];
    let current = '';
    for (const token of tokens) {
      const candidate = current + token;
      if (measure(candidate) <= limit || current.length === 0) {
        if (current.length === 0 && measure(token) > limit && token.length > 1) {
          // Force-break an overly long word so it never overflows the safe box
          let piece = '';
          for (const ch of token) {
            if (piece.length > 0 && measure(piece + ch) > limit) {
              out.push(piece);
              piece = ch;
            } else {
              piece += ch;
            }
          }
          current = piece;
        } else {
          current = candidate;
        }
      } else {
        out.push(current.trimEnd());
        current = token.trimStart();
      }
    }
    if (current.length > 0) out.push(current.trimEnd());
  }

  return out.length > 0 ? out : [''];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/**
 * Pure layout solver (no DOM canvas required) so unit tests can mathematically verify safe-box containment
 * across all four languages and extreme font sizes.
 */
export function layoutSubtitleBlock(params: {
  text: string;
  style: SubtitleStyle;
  width: number;
  height: number;
  measureWidth: (text: string, fontSize: number) => number;
}): RenderedSubtitleBounds {
  const style = normalizeSubtitleStyle(params.style);
  const safeBox = getSubtitleSafeBox(params.width, params.height, style.safeMarginRatio);
  const scaleFactor = Math.min(params.width / 1280, params.height / 720);
  let fontSize = Math.max(10, Math.round(style.fontSize * Math.max(0.35, Math.min(2.5, scaleFactor || 1))));

  let padX = Math.max(6, Math.round(fontSize * 0.42));
  let padY = Math.max(4, Math.round(fontSize * 0.24));
  let lines: string[] = [];
  let lineHeight = fontSize * 1.28;
  let blockW = 0;
  let blockH = 0;

  // Shrink font size iteratively if wrapped text would ever overflow the safe box
  for (let attempt = 0; attempt < 18; attempt++) {
    padX = Math.max(4, Math.round(fontSize * 0.42));
    padY = Math.max(3, Math.round(fontSize * 0.24));
    const maxTextW = Math.max(12, safeBox.width - padX * 2 - style.outlineWidth * 2);
    lines = wrapSubtitleLines((s) => params.measureWidth(s, fontSize), params.text, maxTextW);
    lineHeight = fontSize * 1.28;
    const maxLineW = lines.reduce((acc, l) => Math.max(acc, params.measureWidth(l, fontSize)), 0);
    blockW = Math.min(safeBox.width, maxLineW + padX * 2 + style.outlineWidth * 2);
    blockH = lines.length * lineHeight + padY * 2;
    if (blockH <= safeBox.height || fontSize <= 10) break;
    const ratio = Math.min(0.88, (safeBox.height / blockH) * 0.96);
    fontSize = Math.max(10, Math.floor(fontSize * ratio));
  }

  // Final hard clamp inside safeBox
  blockW = Math.min(safeBox.width, Math.max(1, blockW));
  blockH = Math.min(safeBox.height, Math.max(1, blockH));

  let x = safeBox.x;
  if (style.align === 'center') x = safeBox.x + (safeBox.width - blockW) * 0.5;
  else if (style.align === 'right') x = safeBox.x + safeBox.width - blockW;

  let y = safeBox.y + safeBox.height - blockH;
  if (style.position === 'top') y = safeBox.y;
  else if (style.position === 'middle') y = safeBox.y + (safeBox.height - blockH) * 0.5;

  return { x, y, width: blockW, height: blockH, fontSize, lines, safeBox };
}

/**
 * Draws all active subtitle cues for `frame` onto a 2D canvas context.
 * Shared verbatim by live preview overlay and video/GIF/sequence export burn-in.
 */
export function drawSubtitlesOnCanvas(
  ctx: CanvasRenderingContext2D,
  cues: ReadonlyArray<SubtitleCue>,
  frame: number,
  styleInput: SubtitleStyle | undefined | null,
  width: number,
  height: number,
  opts?: { drawSafeBox?: boolean }
): RenderedSubtitleBounds | null {
  const style = normalizeSubtitleStyle(styleInput);
  const safeBox = getSubtitleSafeBox(width, height, style.safeMarginRatio);

  if (opts?.drawSafeBox) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = Math.max(1, Math.min(3, width / 640));
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(safeBox.x, safeBox.y, safeBox.width, safeBox.height);
    ctx.restore();
  }

  const active = findActiveSubtitlesAtFrame(cues, frame);
  if (active.length === 0) return null;

  const combinedText = active
    .map((c) => (c.speaker ? `${c.speaker}: ${c.text}` : c.text))
    .join('\n');

  const fontFor = (size: number) =>
    `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${size}px ${style.fontFamily}`;

  ctx.save();
  const layout = layoutSubtitleBlock({
    text: combinedText,
    style,
    width,
    height,
    measureWidth: (txt, size) => {
      ctx.font = fontFor(size);
      return ctx.measureText(txt).width;
    },
  });

  // Clip strictly to safeBox as final visual guarantee
  ctx.beginPath();
  ctx.rect(safeBox.x, safeBox.y, safeBox.width, safeBox.height);
  ctx.clip();

  if (style.backgroundOpacity > 0) {
    const r = Math.min(12, Math.max(4, layout.fontSize * 0.22));
    ctx.fillStyle = hexToRgba(style.backgroundColor, style.backgroundOpacity);
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(layout.x, layout.y, layout.width, layout.height, r);
    } else {
      ctx.rect(layout.x, layout.y, layout.width, layout.height);
    }
    ctx.fill();
  }

  ctx.font = fontFor(layout.fontSize);
  ctx.textBaseline = 'middle';
  ctx.textAlign = style.align;
  ctx.lineJoin = 'round';
  const lineHeight = layout.fontSize * 1.28;
  const padX = Math.max(4, Math.round(layout.fontSize * 0.42)) + style.outlineWidth;
  const padY = Math.max(3, Math.round(layout.fontSize * 0.24));

  let textX = layout.x + layout.width * 0.5;
  if (style.align === 'left') textX = layout.x + padX;
  else if (style.align === 'right') textX = layout.x + layout.width - padX;

  for (let i = 0; i < layout.lines.length; i++) {
    const lineY = layout.y + padY + lineHeight * (i + 0.5);
    const line = layout.lines[i];
    if (style.outlineWidth > 0) {
      ctx.strokeStyle = style.outlineColor;
      ctx.lineWidth = style.outlineWidth * 2;
      ctx.strokeText(line, textX, lineY);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line, textX, lineY);
  }

  ctx.restore();
  return layout;
}
