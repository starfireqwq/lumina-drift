import {
  type StoryboardCutTiming,
  type StoryboardDocument,
  type StoryboardPrintLabels,
  buildStoryboardCsv,
  buildStoryboardPrintableHtml,
  computeStoryboardTiming,
  sanitizeStoryboardDataUrl,
} from '@atelier/shared';

export type StoryboardPngMode = 'long' | 'paged';

export interface StoryboardPngLayoutOptions {
  mode: StoryboardPngMode;
  cutsPerPage?: number;
  width?: number;
  rowHeight?: number;
  headerHeight?: number;
  padding?: number;
}

export interface StoryboardPngPagePlan {
  pageIndex: number;
  totalPages: number;
  width: number;
  height: number;
  headerHeight: number;
  rowHeight: number;
  padding: number;
  entries: StoryboardCutTiming[];
}

export interface StoryboardExportSheetLabels {
  documentTitle?: string;
  cutCol?: string;
  pictureCol?: string;
  actionCol?: string;
  dialogueCol?: string;
  specialTechCol?: string;
  audioCol?: string;
  timeCol?: string;
  fpsLabel?: string;
  totalLabel?: string;
  pageLabel?: string;
  sfxPrefix?: string;
  musicPrefix?: string;
  noImage?: string;
}

/**
 * Pure deterministic layout planner for Storyboard PNG export (long strip or paged sheets).
 */
export function computeStoryboardExportLayout(
  doc: StoryboardDocument,
  options: StoryboardPngLayoutOptions = { mode: 'paged' },
): StoryboardPngPagePlan[] {
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  const width = Math.max(800, Math.min(2400, Math.round(options.width ?? 1400)));
  const rowHeight = Math.max(140, Math.min(320, Math.round(options.rowHeight ?? 190)));
  const headerHeight = Math.max(72, Math.min(140, Math.round(options.headerHeight ?? 96)));
  const padding = Math.max(16, Math.min(64, Math.round(options.padding ?? 28)));
  const cutsPerPage = Math.max(1, Math.min(20, Math.round(options.cutsPerPage ?? 5)));
  const tableHeaderH = 34;

  if (timing.entries.length === 0) {
    return [
      {
        pageIndex: 0,
        totalPages: 1,
        width,
        height: padding * 2 + headerHeight + tableHeaderH + rowHeight,
        headerHeight,
        rowHeight,
        padding,
        entries: [],
      },
    ];
  }

  if (options.mode === 'long') {
    const height = padding * 2 + headerHeight + tableHeaderH + timing.entries.length * rowHeight;
    return [
      {
        pageIndex: 0,
        totalPages: 1,
        width,
        height,
        headerHeight,
        rowHeight,
        padding,
        entries: timing.entries,
      },
    ];
  }

  const totalPages = Math.ceil(timing.entries.length / cutsPerPage);
  const pages: StoryboardPngPagePlan[] = [];
  for (let p = 0; p < totalPages; p++) {
    const slice = timing.entries.slice(p * cutsPerPage, (p + 1) * cutsPerPage);
    const height = padding * 2 + headerHeight + tableHeaderH + slice.length * rowHeight;
    pages.push({
      pageIndex: p,
      totalPages,
      width,
      height,
      headerHeight,
      rowHeight,
      padding,
      entries: slice,
    });
  }
  return pages;
}

export function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const NO_LINE_START = new Set([
  '，', '。', '、', '！', '？', '：', '；', '」', '』', '】', '）', '〕', '》', '〉', '…', '—',
  ',', '.', '!', '?', ':', ';', ')', ']',
]);

export function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
): number {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  let cursorY = y;
  let lineCount = 0;

  for (const para of paragraphs) {
    if (lineCount >= maxLines) break;
    let line = '';
    for (const ch of Array.from(para)) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line.length > 0) {
        if (NO_LINE_START.has(ch)) {
          if (ctx.measureText(test).width <= maxWidth + 10) {
            ctx.fillText(test, x, cursorY);
            cursorY += lineHeight;
            lineCount += 1;
            line = '';
            if (lineCount >= maxLines) break;
            continue;
          }
          if (line.length > 1) {
            const chars = Array.from(line);
            const carry = chars.pop()!;
            ctx.fillText(chars.join(''), x, cursorY);
            cursorY += lineHeight;
            lineCount += 1;
            line = carry + ch;
            if (lineCount >= maxLines) break;
            continue;
          }
        }
        ctx.fillText(line, x, cursorY);
        cursorY += lineHeight;
        lineCount += 1;
        line = ch;
        if (lineCount >= maxLines) break;
      } else {
        line = test;
      }
    }
    if (lineCount < maxLines && (line.length > 0 || para.length === 0)) {
      ctx.fillText(line, x, cursorY);
      cursorY += lineHeight;
      lineCount += 1;
    }
  }
  return cursorY;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode storyboard PNG'));
    }, 'image/png');
  });
}

export interface RenderedStoryboardPng {
  filename: string;
  blob: Blob;
  width: number;
  height: number;
  pageIndex: number;
  totalPages: number;
}

/**
 * Renders Storyboard sheets into one long PNG or multiple paged PNG Blobs using Canvas 2D.
 */
export async function renderStoryboardPngSheets(
  doc: StoryboardDocument,
  options: StoryboardPngLayoutOptions & { baseName?: string; labels?: StoryboardExportSheetLabels } = {
    mode: 'paged',
  },
): Promise<RenderedStoryboardPng[]> {
  const pages = computeStoryboardExportLayout(doc, options);
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  const labels = options.labels ?? {};
  const title = labels.documentTitle || doc.title || 'Lumina Drift Storyboard';
  const cutCol = labels.cutCol || 'CUT';
  const pictureCol = labels.pictureCol || 'PICTURE';
  const actionCol = labels.actionCol || 'ACTION / CAMERA';
  const dialogueCol = labels.dialogueCol || 'DIALOGUE';
  const specialTechCol = labels.specialTechCol || 'SPECIAL TECH';
  const audioCol = labels.audioCol || 'AUDIO';
  const timeCol = labels.timeCol || 'TIME';
  const fpsLabel = labels.fpsLabel || 'FPS';
  const totalLabel = labels.totalLabel || 'TOTAL';
  const pageLabel = labels.pageLabel || 'PAGE';
  const sfxPrefix = labels.sfxPrefix || 'SE';
  const musicPrefix = labels.musicPrefix || 'BGM';
  const noImage = labels.noImage || 'No Sketch';
  const safeBase = (options.baseName || doc.title || 'storyboard')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim() || 'storyboard';

  const results: RenderedStoryboardPng[] = [];

  for (const page of pages) {
    const canvas = document.createElement('canvas');
    canvas.width = page.width;
    canvas.height = page.height;
    const ctx = canvas.getContext('2d')!;
    try {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, page.width, page.height);

      const innerX = page.padding;
      const innerW = page.width - page.padding * 2;
      const headerTop = page.padding;

      // Title header
      ctx.fillStyle = '#0F172A';
      ctx.font = '700 24px -apple-system, BlinkMacSystemFont, "Noto Sans TC", "Noto Sans JP", sans-serif';
      ctx.fillText(title, innerX, headerTop + 30);

      ctx.fillStyle = '#475569';
      ctx.font = '500 13px -apple-system, BlinkMacSystemFont, "Noto Sans TC", "Noto Sans JP", sans-serif';
      const metaLine = `${fpsLabel}: ${timing.fps}  |  ${totalLabel}: ${timing.totalSecondsPlusFrames} (${timing.totalFrames}f, ${timing.entries.length} cuts)  |  ${pageLabel}: ${page.pageIndex + 1}/${page.totalPages}`;
      ctx.fillText(metaLine, innerX, headerTop + 58);

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(innerX, headerTop + page.headerHeight - 10);
      ctx.lineTo(innerX + innerW, headerTop + page.headerHeight - 10);
      ctx.stroke();

      // Column widths (7-column animation storyboard sheet proportions)
      const colWidths = [
        Math.round(innerW * 0.08), // Cut
        Math.round(innerW * 0.26), // Picture
        Math.round(innerW * 0.19), // Action
        Math.round(innerW * 0.14), // Dialogue
        Math.round(innerW * 0.13), // Special Tech
        Math.round(innerW * 0.12), // Audio (SE/BGM)
      ];
      colWidths.push(innerW - colWidths.reduce((a, b) => a + b, 0)); // Time
      const colXs: number[] = [];
      let cx = innerX;
      for (const w of colWidths) {
        colXs.push(cx);
        cx += w;
      }

      const tableTop = headerTop + page.headerHeight;
      const tableHeaderH = 34;

      // Table header row
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(innerX, tableTop, innerW, tableHeaderH);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.strokeRect(innerX, tableTop, innerW, tableHeaderH);

      const colTitles = [cutCol, pictureCol, actionCol, dialogueCol, specialTechCol, audioCol, timeCol];
      ctx.fillStyle = '#1E293B';
      ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "Noto Sans TC", "Noto Sans JP", sans-serif';
      for (let i = 0; i < colTitles.length; i++) {
        ctx.fillText(colTitles[i], colXs[i] + 10, tableTop + 21);
        if (i > 0) {
          ctx.beginPath();
          ctx.moveTo(colXs[i], tableTop);
          ctx.lineTo(colXs[i], tableTop + tableHeaderH);
          ctx.stroke();
        }
      }

      // Cut rows
      for (let r = 0; r < page.entries.length; r++) {
        const entry = page.entries[r];
        const cut = entry.cut;
        const rowY = tableTop + tableHeaderH + r * page.rowHeight;

        ctx.fillStyle = r % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
        ctx.fillRect(innerX, rowY, innerW, page.rowHeight);

        if (cut.colorTag) {
          ctx.fillStyle = cut.colorTag;
          ctx.fillRect(innerX, rowY, 6, page.rowHeight);
        }

        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1;
        ctx.strokeRect(innerX, rowY, innerW, page.rowHeight);
        for (let i = 1; i < colXs.length; i++) {
          ctx.beginPath();
          ctx.moveTo(colXs[i], rowY);
          ctx.lineTo(colXs[i], rowY + page.rowHeight);
          ctx.stroke();
        }

        // Col 0: Cut / Scene / Title
        ctx.fillStyle = '#0F172A';
        ctx.font = '700 16px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        ctx.fillText(cut.cutNumber, colXs[0] + 12, rowY + 28);
        ctx.fillStyle = '#475569';
        ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        ctx.fillText(cut.sceneNumber, colXs[0] + 12, rowY + 48);
        if (cut.title.trim()) {
          ctx.fillStyle = '#1E293B';
          ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
          drawWrappedText(ctx, cut.title, colXs[0] + 12, rowY + 72, colWidths[0] - 20, 17, 5);
        }

        // Col 1: Picture thumbnail
        const picPad = 10;
        const picX = colXs[1] + picPad;
        const picY = rowY + picPad;
        const picW = colWidths[1] - picPad * 2;
        const picH = page.rowHeight - picPad * 2;
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(picX, picY, picW, picH);
        ctx.strokeStyle = '#CBD5E1';
        ctx.strokeRect(picX, picY, picW, picH);

        const safeThumb = sanitizeStoryboardDataUrl(cut.thumbnailDataUrl);
        if (safeThumb) {
          const img = await loadImageElement(safeThumb);
          if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
            const scale = Math.min(picW / img.naturalWidth, picH / img.naturalHeight);
            const drawW = img.naturalWidth * scale;
            const drawH = img.naturalHeight * scale;
            ctx.drawImage(
              img,
              picX + (picW - drawW) / 2,
              picY + (picH - drawH) / 2,
              drawW,
              drawH,
            );
          }
        } else {
          ctx.fillStyle = '#94A3B8';
          ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
          const tw = ctx.measureText(noImage).width;
          ctx.fillText(noImage, picX + Math.max(8, (picW - tw) / 2), picY + picH / 2 + 4);
        }

        // Col 2: Camera + Action
        const camText = cut.cameraDetail ? `${cut.cameraHint} · ${cut.cameraDetail}` : cut.cameraHint;
        ctx.fillStyle = '#E0E7FF';
        const camW = Math.min(colWidths[2] - 20, Math.max(54, ctx.measureText(camText).width + 18));
        ctx.fillRect(colXs[2] + 10, rowY + 12, camW, 22);
        ctx.fillStyle = '#3730A3';
        ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        ctx.fillText(camText, colXs[2] + 16, rowY + 27);

        ctx.fillStyle = '#1E293B';
        ctx.font = '400 13px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        drawWrappedText(ctx, cut.actionNotes || '—', colXs[2] + 10, rowY + 54, colWidths[2] - 20, 19, 6);

        // Col 3: Dialogue
        ctx.fillStyle = '#0F172A';
        ctx.font = '400 13px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        drawWrappedText(
          ctx,
          cut.dialogue || '—',
          colXs[3] + 10,
          rowY + 28,
          colWidths[3] - 20,
          19,
          7,
        );

        // Col 4: Special Tech / VFX
        const techText = (cut.specialTechNotes ?? '').trim();
        ctx.fillStyle = techText ? '#4C1D95' : '#94A3B8';
        ctx.font = '400 12.5px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
        drawWrappedText(
          ctx,
          techText || '—',
          colXs[4] + 10,
          rowY + 28,
          colWidths[4] - 20,
          18,
          7,
        );

        // Col 5: Audio (SE / BGM)
        let audioY = rowY + 28;
        const sfxText = cut.sfxNotes.trim();
        const musicText = (cut.musicNotes ?? '').trim();
        if (sfxText) {
          ctx.fillStyle = '#1E293B';
          ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
          audioY = drawWrappedText(
            ctx,
            `${sfxPrefix}: ${sfxText}`,
            colXs[5] + 10,
            audioY,
            colWidths[5] - 20,
            16,
            4,
          ) + 6;
        }
        if (musicText) {
          ctx.fillStyle = '#0F766E';
          ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
          drawWrappedText(
            ctx,
            `${musicPrefix}: ${musicText}`,
            colXs[5] + 10,
            audioY,
            colWidths[5] - 20,
            16,
            4,
          );
        }
        if (!sfxText && !musicText) {
          ctx.fillStyle = '#94A3B8';
          ctx.font = '400 12.5px -apple-system, BlinkMacSystemFont, "Noto Sans TC", sans-serif';
          ctx.fillText('—', colXs[5] + 10, rowY + 28);
        }

        // Col 6: Time
        ctx.fillStyle = '#0F172A';
        ctx.font = '700 17px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(entry.secondsPlusFrames, colXs[6] + 10, rowY + 34);
        ctx.fillStyle = '#475569';
        ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`${cut.durationFrames}f`, colXs[6] + 10, rowY + 56);
        ctx.fillStyle = '#64748B';
        ctx.font = '400 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`F${entry.startFrame + 1}-${entry.endFrame}`, colXs[6] + 10, rowY + 76);
      }

      const blob = await canvasToPngBlob(canvas);
      const suffix =
        options.mode === 'long'
          ? 'storyboard-long.png'
          : `storyboard-p${String(page.pageIndex + 1).padStart(2, '0')}.png`;
      results.push({
        filename: `${safeBase}-${suffix}`,
        blob,
        width: page.width,
        height: page.height,
        pageIndex: page.pageIndex,
        totalPages: page.totalPages,
      });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  return results;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}

export function downloadStoryboardCsv(
  doc: StoryboardDocument,
  baseName?: string,
  headers?: Parameters<typeof buildStoryboardCsv>[1],
): string {
  const csv = buildStoryboardCsv(doc, headers);
  const safeBase = (baseName || doc.title || 'storyboard').replace(/[\\/:*?"<>|]/g, '_').trim() || 'storyboard';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerBlobDownload(blob, `${safeBase}-storyboard.csv`);
  return csv;
}

export function downloadStoryboardPrintableHtml(
  doc: StoryboardDocument,
  baseName?: string,
  labels?: StoryboardPrintLabels,
): string {
  const html = buildStoryboardPrintableHtml(doc, labels);
  const safeBase = (baseName || doc.title || 'storyboard').replace(/[\\/:*?"<>|]/g, '_').trim() || 'storyboard';
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  triggerBlobDownload(blob, `${safeBase}-storyboard.html`);
  return html;
}
