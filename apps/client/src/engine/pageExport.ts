import JSZip from 'jszip';
import type { PageBinding } from '@atelier/shared';
import { embedDpiInJpeg, embedDpiInPng } from './imageExportMetadata';
import { mmToPoints, pxToPoints, StreamingImagePdfWriter } from './imagePdf';

/** "1-3, 6" → [1, 2, 3, 6]: only pages that exist, in reading order, each once; a wrong text gives none */
export function pageNumbersIn(text: string, count: number): number[] {
  const out = new Set<number>();
  for (const part of text.split(/[,，、\s]+/).filter(Boolean)) {
    const match = /^(\d+)(?:[-–~～](\d+))?$/.exec(part);
    if (!match) return [];
    const from = Number(match[1]), to = Number(match[2] ?? match[1]);
    for (let n = Math.max(1, Math.min(from, to)); n <= Math.min(count, Math.max(from, to)); n += 1) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** title_001.png …: as many digits as the last page needs, at least three, so files sort in order */
export function pageFileName(stem: string, page: number, count: number, extension: string): string {
  return `${stem}_${String(page).padStart(Math.max(3, String(count).length), '0')}.${extension}`;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;

/** One picture per page, zipped. Pages are drawn one after another, and each is freed once it is in the file */
export async function exportPagesZip(opts: {
  pages: readonly number[];
  count: number;
  stem: string;
  format: keyof typeof MIME;
  dpi: number;
  render(page: number): Promise<HTMLCanvasElement>;
  onProgress?(done: number): void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const zip = new JSZip();
  for (const [index, page] of opts.pages.entries()) {
    opts.signal?.throwIfAborted();
    const picture = await opts.render(page);
    try {
      const blob = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, MIME[opts.format], opts.format === 'png' ? undefined : 0.95));
      // A browser that cannot write a format silently hands back a PNG
      if (!blob || blob.type !== MIME[opts.format]) throw new Error('page_encode_failed');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      zip.file(pageFileName(opts.stem, page, opts.count, opts.format),
        opts.format === 'png' ? embedDpiInPng(bytes, opts.dpi) : opts.format === 'jpg' ? embedDpiInJpeg(bytes, opts.dpi) : bytes);
    } finally {
      picture.width = picture.height = 0;
    }
    opts.onProgress?.(index + 1);
  }
  opts.signal?.throwIfAborted();
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export type PdfPageLayout = 'single' | 'spread';

/** Groups 1-based page numbers into single sheets or facing two-page spreads respecting binding direction. */
export function groupPagesForPdf(pages: readonly number[], layout: PdfPageLayout, binding?: PageBinding): number[][] {
  if (layout === 'single' || pages.length <= 1) return pages.map((p) => [p]);
  const rtl = Boolean(binding?.rtl);
  const hasCover = !binding?.noCover;
  const groups: number[][] = [];
  let i = 0;
  if (hasCover && pages[0] === 1) {
    groups.push([1]);
    i = 1;
  }
  while (i < pages.length) {
    if (i + 1 < pages.length) {
      const a = pages[i];
      const b = pages[i + 1];
      groups.push(rtl ? [b, a] : [a, b]);
      i += 2;
    } else {
      groups.push([pages[i]]);
      i += 1;
    }
  }
  return groups;
}

/**
 * Exports multiple pages as a single streaming PDF (Order 24).
 * Frees each temporary canvas right after JPEG encoding so 40-page A4 300 dpi exports stay low-memory.
 */
export async function exportPagesPdf(opts: {
  pages: readonly number[];
  title: string;
  dpi: number;
  bleedMm?: number;
  cropMarks?: boolean;
  includePageNumbers?: boolean;
  layout?: PdfPageLayout;
  binding?: PageBinding;
  render(page: number): Promise<HTMLCanvasElement>;
  onProgress?(done: number, total: number): void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const writer = new StreamingImagePdfWriter({ title: opts.title });
  const groups = groupPagesForPdf(opts.pages, opts.layout ?? 'single', opts.binding);
  const bleedPt = mmToPoints(opts.bleedMm ?? 0);
  const dpi = Math.max(72, Math.min(1200, opts.dpi || 300));

  for (let gi = 0; gi < groups.length; gi++) {
    opts.signal?.throwIfAborted();
    const pair = groups[gi];
    let sheet: HTMLCanvasElement;
    if (pair.length === 1) {
      sheet = await opts.render(pair[0]);
    } else {
      const left = await opts.render(pair[0]);
      const right = await opts.render(pair[1]);
      sheet = document.createElement('canvas');
      sheet.width = left.width + right.width;
      sheet.height = Math.max(left.height, right.height);
      const ctx = sheet.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, sheet.width, sheet.height);
        ctx.drawImage(left, 0, 0);
        ctx.drawImage(right, left.width, 0);
      }
      left.width = left.height = 0;
      right.width = right.height = 0;
    }
    try {
      const blob = await new Promise<Blob | null>((resolve) => sheet.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('page_encode_failed');
      const jpeg = embedDpiInJpeg(new Uint8Array(await blob.arrayBuffer()), dpi);
      const fullW = pxToPoints(sheet.width, dpi);
      const fullH = pxToPoints(sheet.height, dpi);
      const trimW = Math.max(1, fullW - bleedPt * 2);
      const trimH = Math.max(1, fullH - bleedPt * 2);
      writer.addPage({
        jpeg,
        pixelWidth: sheet.width,
        pixelHeight: sheet.height,
        trimWidthPt: trimW,
        trimHeightPt: trimH,
        bleedPt,
        cropMarks: opts.cropMarks,
        pageNumberText: opts.includePageNumbers ? pair.join(' - ') : undefined,
      });
    } finally {
      sheet.width = sheet.height = 0;
    }
    opts.onProgress?.(gi + 1, groups.length);
  }
  opts.signal?.throwIfAborted();
  return writer.finishBlob();
}
