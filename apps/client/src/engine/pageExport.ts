import JSZip from 'jszip';
import { embedDpiInJpeg, embedDpiInPng } from './imageExportMetadata';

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
