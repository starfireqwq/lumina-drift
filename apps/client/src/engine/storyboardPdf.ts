import { computeStoryboardTiming, formatSecondsPlusFrames, sanitizeStoryboardDataUrl, type StoryboardCutTiming, type StoryboardDocument } from '@atelier/shared';
import { A4_POINTS, StreamingImagePdfWriter } from './imagePdf';
import { drawWrappedText, loadImageElement, type StoryboardExportSheetLabels } from './storyboardExport';

/** The usual animation storyboard sheet: A4 upright, five cuts, columns for cut, picture, action, dialogue, special tech, audio and time */
export const STORYBOARD_SHEET_ROWS = 5;
const PAGE_W = 1240;
const PAGE_H = 1754;
/** Pixels per layout unit: about 240 dpi on paper */
const SCALE = 1.6;
const MARGIN = 44;
const HEADER_H = 104;
const HEAD_ROW_H = 38;
const FOOTER_H = 44;
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "Noto Sans JP", "Microsoft JhengHei", sans-serif';
const INK = '#111111';
const SOFT = '#555555';

export interface StoryboardSheetPage {
  entries: StoryboardCutTiming[];
  /** Frames on this page, and from the first page to the end of this one */
  frames: number;
  framesSoFar: number;
}

/** Five cuts to a page; an empty storyboard still gives one blank sheet */
export function planStoryboardSheets(doc: StoryboardDocument): StoryboardSheetPage[] {
  const { entries } = computeStoryboardTiming(doc.cuts, doc.fps);
  const pages: StoryboardSheetPage[] = [];
  let soFar = 0;
  for (let at = 0; at < Math.max(1, entries.length); at += STORYBOARD_SHEET_ROWS) {
    const rows = entries.slice(at, at + STORYBOARD_SHEET_ROWS);
    const frames = rows.reduce((sum, entry) => sum + (entry.endFrame - entry.startFrame), 0);
    soFar += frames;
    pages.push({ entries: rows, frames, framesSoFar: soFar });
  }
  return pages;
}

async function drawSheet(
  ctx: CanvasRenderingContext2D, page: StoryboardSheetPage, index: number, total: number,
  doc: StoryboardDocument, labels: StoryboardExportSheetLabels, aspect: number,
) {
  const fps = Math.max(1, Math.round(doc.fps));
  const innerW = PAGE_W - MARGIN * 2;
  const line = (x0: number, y0: number, x1: number, y1: number, width = 1.5) => {
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  };
  const text = (value: string, x: number, y: number, font: string, color = INK, align: CanvasTextAlign = 'left') => {
    ctx.font = `${font} ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
    ctx.textAlign = 'left';
  };
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx.strokeStyle = INK;

  // Title, page number
  ctx.font = `700 34px ${FONT}`;
  let title = labels.documentTitle || doc.title || '';
  while (title.length > 1 && ctx.measureText(title).width > innerW - 260) title = `${title.replace(/…$/, '').slice(0, -1)}…`;
  text(title, MARGIN, MARGIN + 38, '700 34px');
  text(`${labels.pageLabel || 'PAGE'}  ${index + 1} / ${total}`, PAGE_W - MARGIN, MARGIN + 30, '600 20px', INK, 'right');
  text(`${fps} fps`, PAGE_W - MARGIN, MARGIN + 58, '400 17px', SOFT, 'right');

  const widths = [0.07, 0.29, 0.18, 0.13, 0.13, 0.125].map((part) => Math.round(innerW * part));
  widths.push(innerW - widths.reduce((sum, w) => sum + w, 0));
  const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((sum, w) => sum + w, 0));
  const top = MARGIN + HEADER_H - 20;
  const bottom = PAGE_H - MARGIN - FOOTER_H;
  const rowH = (bottom - top - HEAD_ROW_H) / STORYBOARD_SHEET_ROWS;

  const heads = [
    labels.cutCol || 'CUT',
    labels.pictureCol || 'PICTURE',
    labels.actionCol || 'ACTION',
    labels.dialogueCol || 'DIALOGUE',
    labels.specialTechCol || 'SPECIAL TECH',
    labels.audioCol || 'AUDIO',
    labels.timeCol || 'TIME',
  ];
  ctx.fillStyle = '#EEEEEE';
  ctx.fillRect(MARGIN, top, innerW, HEAD_ROW_H);
  heads.forEach((head, i) => {
    let size = 17;
    do ctx.font = `600 ${size}px ${FONT}`; while (ctx.measureText(head).width > widths[i] - 10 && --size > 9);
    text(head, xs[i] + widths[i] / 2, top + 25, `600 ${size}px`, INK, 'center');
  });

  for (let r = 0; r < STORYBOARD_SHEET_ROWS; r++) {
    const y = top + HEAD_ROW_H + r * rowH;
    // The frame has the shape of the canvas, also on a row that is still empty
    const frameW = Math.min(widths[1] - 16, (rowH - 16) * aspect);
    const frameH = frameW / aspect;
    const fx = xs[1] + (widths[1] - frameW) / 2;
    const fy = y + (rowH - frameH) / 2;
    const entry = page.entries[r];
    if (entry) {
      const { cut } = entry;
      if (cut.colorTag) {
        ctx.fillStyle = cut.colorTag;
        ctx.fillRect(MARGIN, y, 8, rowH);
      }
      text(cut.cutNumber, xs[0] + widths[0] / 2 + 3, y + 40, '700 23px', INK, 'center');
      text(cut.sceneNumber, xs[0] + widths[0] / 2 + 3, y + 68, '500 17px', SOFT, 'center');

      const src = sanitizeStoryboardDataUrl(cut.thumbnailDataUrl);
      const img = src ? await loadImageElement(src) : null;
      if (img?.naturalWidth && img.naturalHeight) {
        const fit = Math.min(frameW / img.naturalWidth, frameH / img.naturalHeight);
        const w = img.naturalWidth * fit, h = img.naturalHeight * fit;
        ctx.drawImage(img, fx + (frameW - w) / 2, fy + (frameH - h) / 2, w, h);
      }

      const pad = 10;
      let ty = y + 30;
      ctx.fillStyle = INK;
      if (cut.title.trim()) {
        ctx.font = `700 17px ${FONT}`;
        ty = drawWrappedText(ctx, cut.title, xs[2] + pad, ty, widths[2] - pad * 2, 22, 2) + 4;
      }
      ctx.font = `600 14.5px ${FONT}`;
      ctx.fillStyle = SOFT;
      const camera = [cut.cameraHint, cut.cameraDetail?.trim()].filter(Boolean).join(' · ');
      ty = drawWrappedText(ctx, camera, xs[2] + pad, ty, widths[2] - pad * 2, 20, 2) + 4;
      ctx.font = `400 15.5px ${FONT}`;
      ctx.fillStyle = INK;
      const room = (from: number, step: number) => Math.max(0, Math.floor((y + rowH - 10 - from) / step) + 1);
      if (cut.actionNotes.trim()) drawWrappedText(ctx, cut.actionNotes, xs[2] + pad, ty, widths[2] - pad * 2, 22, room(ty, 22));

      // Col 3: Dialogue
      ctx.font = `400 15.5px ${FONT}`;
      ctx.fillStyle = INK;
      if (cut.dialogue.trim()) drawWrappedText(ctx, cut.dialogue, xs[3] + pad, y + 30, widths[3] - pad * 2, 22, room(y + 30, 22));

      // Col 4: Special Tech / VFX
      const techText = (cut.specialTechNotes ?? '').trim();
      if (techText) {
        ctx.font = `500 15px ${FONT}`;
        ctx.fillStyle = '#4C1D95';
        drawWrappedText(ctx, techText, xs[4] + pad, y + 30, widths[4] - pad * 2, 21, room(y + 30, 21));
      }

      // Col 5: Audio (SE / BGM)
      let ay = y + 30;
      const sfxText = cut.sfxNotes.trim();
      const musicText = (cut.musicNotes ?? '').trim();
      if (sfxText) {
        ctx.font = `500 14.5px ${FONT}`;
        ctx.fillStyle = INK;
        ay = drawWrappedText(ctx, `${labels.sfxPrefix || 'SE'}: ${sfxText}`, xs[5] + pad, ay, widths[5] - pad * 2, 20, Math.max(1, room(ay, 20) - (musicText ? 3 : 0))) + 8;
      }
      if (musicText) {
        ctx.font = `500 14.5px ${FONT}`;
        ctx.fillStyle = '#0F766E';
        drawWrappedText(ctx, `${labels.musicPrefix || 'BGM'}: ${musicText}`, xs[5] + pad, ay, widths[5] - pad * 2, 20, room(ay, 20));
      }

      // Col 6: Time
      text(entry.secondsPlusFrames, xs[6] + widths[6] / 2, y + rowH / 2 + 8, '700 22px', INK, 'center');
      text(`${entry.endFrame - entry.startFrame} f`, xs[6] + widths[6] / 2, y + rowH / 2 + 32, '400 14px', SOFT, 'center');
    }
    ctx.strokeStyle = entry ? INK : '#999999';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(fx, fy, frameW, frameH);
    ctx.strokeStyle = INK;
    line(MARGIN, y, MARGIN + innerW, y);
  }
  for (let i = 1; i < xs.length; i++) line(xs[i], top, xs[i], bottom);
  ctx.lineWidth = 3;
  ctx.strokeRect(MARGIN, top, innerW, bottom - top);

  // Time of this page / of everything up to here
  text(`${formatSecondsPlusFrames(page.frames, fps)}  /  ${formatSecondsPlusFrames(page.framesSoFar, fps)}`, PAGE_W - MARGIN, PAGE_H - MARGIN - 8, '600 20px', INK, 'right');
}

/** The storyboard as a streaming PDF on standard A4 sheets (shares StreamingImagePdfWriter with multi-page export) */
export async function renderStoryboardPdf(
  doc: StoryboardDocument,
  options: {
    labels?: StoryboardExportSheetLabels;
    aspect?: number;
    includePageNumbers?: boolean;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<Blob> {
  const labels = options.labels ?? {};
  const aspect = Math.max(0.3, Math.min(4, options.aspect && Number.isFinite(options.aspect) ? options.aspect : 16 / 9));
  const plans = planStoryboardSheets(doc);
  const writer = new StreamingImagePdfWriter({ title: labels.documentTitle || doc.title || '' });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PAGE_W * SCALE);
  canvas.height = Math.round(PAGE_H * SCALE);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas for the storyboard sheet');
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    for (let i = 0; i < plans.length; i++) {
      options.signal?.throwIfAborted();
      await drawSheet(ctx, plans[i], i, plans.length, doc, labels, aspect);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('Failed to encode a storyboard sheet');
      writer.addPage({
        jpeg: new Uint8Array(await blob.arrayBuffer()),
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
        trimWidthPt: A4_POINTS.width,
        trimHeightPt: A4_POINTS.height,
        pageNumberText: options.includePageNumbers ? `${i + 1} / ${plans.length}` : undefined,
      });
      options.onProgress?.(i + 1, plans.length);
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
  options.signal?.throwIfAborted();
  return writer.finishBlob();
}
