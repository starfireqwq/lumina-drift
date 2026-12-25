/** One page of a PDF made of pictures: a JPEG that fills the page */
export interface ImagePdfPage {
  jpeg: Uint8Array;
  /** Pixels of the JPEG */
  width: number;
  height: number;
}

/** A4 upright, in PDF points (1/72 inch) */
export const A4_POINTS = { width: 595.28, height: 841.89 } as const;

export const mmToPoints = (mm: number): number => (Math.max(0, mm) * 72) / 25.4;
export const pxToPoints = (px: number, dpi: number): number => (px * 72) / Math.max(1, dpi);

const ascii = (text: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
};

/** Any language in a PDF text field: UTF-16 as hex */
const pdfText = (text: string) => {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `<${hex}>`;
};

const fmtPt = (n: number) => (Math.round(n * 100) / 100).toString();

const escapePdfAscii = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export interface StreamingPdfPageInput {
  jpeg: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  /** Finished trim size in PDF points (1/72 inch) */
  trimWidthPt: number;
  trimHeightPt: number;
  /** Bleed margin on each side in PDF points (default 0) */
  bleedPt?: number;
  /** Draw 0.25 pt corner crop marks outside the bleed area */
  cropMarks?: boolean;
  /** Optional ASCII/numeric footer page number label drawn centered beneath trim box */
  pageNumberText?: string;
}

/**
 * Low-memory streaming PDF 1.4 writer (Order 24).
 *
 * Each page is appended immediately as independent `BlobPart` chunks instead of concatenating
 * one giant contiguous `Uint8Array`, so exporting 40+ A4 300 dpi pages stays memory-friendly.
 * Supports `/MediaBox`, `/BleedBox`, `/TrimBox`, vector corner crop marks, and page numbers.
 */
export class StreamingImagePdfWriter {
  private readonly chunks: BlobPart[] = [];
  private readonly offsets: number[] = [];
  private readonly pageObjIds: number[] = [];
  private length = 0;
  private nextId = 5; // 1 Catalog, 2 Pages, 3 Info, 4 Helvetica Font
  private readonly title: string;
  private finished = false;

  constructor(options: { title?: string } = {}) {
    this.title = options.title ?? '';
    this.push('%PDF-1.4\n');
    this.push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    // Reserve IDs 1..4 so object numbering stays fixed while streaming pages in
    this.offsets[1] = 0;
    this.offsets[2] = 0;
    this.offsets[3] = 0;
    this.offsets[4] = 0;
  }

  private push(part: string | Uint8Array) {
    const bytes: Uint8Array<ArrayBuffer> = typeof part === 'string'
      ? ascii(part)
      : new Uint8Array(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) as ArrayBuffer);
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  private writeObject(id: number, ...parts: Array<string | Uint8Array>) {
    this.offsets[id] = this.length;
    this.push(`${id} 0 obj\n`);
    for (const part of parts) this.push(part);
    this.push('\nendobj\n');
  }

  public get pageCount(): number {
    return this.pageObjIds.length;
  }

  public addPage(page: StreamingPdfPageInput): void {
    if (this.finished) throw new Error('PDF writer is already finished');
    const trimW = Math.max(1, page.trimWidthPt);
    const trimH = Math.max(1, page.trimHeightPt);
    const bleed = Math.max(0, page.bleedPt ?? 0);
    const hasMarks = Boolean(page.cropMarks);
    const hasFooter = Boolean(page.pageNumberText);
    const markMargin = hasMarks ? 18 : hasFooter ? 16 : 0;

    const mediaW = trimW + (bleed + markMargin) * 2;
    const mediaH = trimH + (bleed + markMargin) * 2;
    const bleedX0 = markMargin;
    const bleedY0 = markMargin;
    const bleedW = trimW + bleed * 2;
    const bleedH = trimH + bleed * 2;
    const trimX0 = markMargin + bleed;
    const trimY0 = markMargin + bleed;
    const trimX1 = trimX0 + trimW;
    const trimY1 = trimY0 + trimH;

    const cmds: string[] = [];
    // Draw the raster image filling the bleed box (which equals trim box when bleed == 0)
    cmds.push(`q ${fmtPt(bleedW)} 0 0 ${fmtPt(bleedH)} ${fmtPt(bleedX0)} ${fmtPt(bleedY0)} cm /Im0 Do Q`);

    if (hasMarks) {
      const gap = Math.max(3, bleed + 2);
      const len = 10;
      cmds.push('q 0.25 w 0 0 0 RG');
      // Bottom-left
      cmds.push(`${fmtPt(trimX0 - gap - len)} ${fmtPt(trimY0)} m ${fmtPt(trimX0 - gap)} ${fmtPt(trimY0)} l S`);
      cmds.push(`${fmtPt(trimX0)} ${fmtPt(trimY0 - gap - len)} m ${fmtPt(trimX0)} ${fmtPt(trimY0 - gap)} l S`);
      // Bottom-right
      cmds.push(`${fmtPt(trimX1 + gap)} ${fmtPt(trimY0)} m ${fmtPt(trimX1 + gap + len)} ${fmtPt(trimY0)} l S`);
      cmds.push(`${fmtPt(trimX1)} ${fmtPt(trimY0 - gap - len)} m ${fmtPt(trimX1)} ${fmtPt(trimY0 - gap)} l S`);
      // Top-left
      cmds.push(`${fmtPt(trimX0 - gap - len)} ${fmtPt(trimY1)} m ${fmtPt(trimX0 - gap)} ${fmtPt(trimY1)} l S`);
      cmds.push(`${fmtPt(trimX0)} ${fmtPt(trimY1 + gap)} m ${fmtPt(trimX0)} ${fmtPt(trimY1 + gap + len)} l S`);
      // Top-right
      cmds.push(`${fmtPt(trimX1 + gap)} ${fmtPt(trimY1)} m ${fmtPt(trimX1 + gap + len)} ${fmtPt(trimY1)} l S`);
      cmds.push(`${fmtPt(trimX1)} ${fmtPt(trimY1 + gap)} m ${fmtPt(trimX1)} ${fmtPt(trimY1 + gap + len)} l S`);
      cmds.push('Q');
    }

    if (hasFooter && page.pageNumberText) {
      const label = escapePdfAscii(page.pageNumberText);
      const fontSize = 8;
      const estW = label.length * fontSize * 0.5;
      const tx = Math.max(4, (mediaW - estW) / 2);
      const ty = Math.max(4, bleedY0 * 0.35);
      cmds.push(`q 0.3 0.3 0.3 rg BT /F1 ${fontSize} Tf ${fmtPt(tx)} ${fmtPt(ty)} Td (${label}) Tj ET Q`);
    }

    const draw = cmds.join('\n');
    const pageId = this.nextId++;
    const contentId = this.nextId++;
    const imageId = this.nextId++;
    this.pageObjIds.push(pageId);

    const fontRes = hasFooter ? ' /Font << /F1 4 0 R >>' : '';
    const mediaBox = `[0 0 ${fmtPt(mediaW)} ${fmtPt(mediaH)}]`;
    const bleedBox = `[${fmtPt(bleedX0)} ${fmtPt(bleedY0)} ${fmtPt(bleedX0 + bleedW)} ${fmtPt(bleedY0 + bleedH)}]`;
    const trimBox = `[${fmtPt(trimX0)} ${fmtPt(trimY0)} ${fmtPt(trimX1)} ${fmtPt(trimY1)}]`;

    this.writeObject(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox ${mediaBox} /BleedBox ${bleedBox} /TrimBox ${trimBox} /Resources << /XObject << /Im0 ${imageId} 0 R >>${fontRes} >> /Contents ${contentId} 0 R >>`,
    );
    this.writeObject(contentId, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    this.writeObject(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      '\nendstream',
    );
  }

  /** Finalizes catalog, xref, and trailer and returns a streaming PDF Blob. */
  public finishBlob(): Blob {
    if (this.finished) throw new Error('PDF writer is already finished');
    if (this.pageObjIds.length === 0) throw new Error('A PDF needs at least one page');
    this.finished = true;

    this.writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
    this.writeObject(2, `<< /Type /Pages /Count ${this.pageObjIds.length} /Kids [${this.pageObjIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
    this.writeObject(3, `<< /Title ${pdfText(this.title)} /Producer ${pdfText('Lumina Drift')} >>`);
    this.writeObject(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

    const start = this.length;
    const total = this.nextId;
    this.push(`xref\n0 ${total}\n0000000000 65535 f \n`);
    for (let id = 1; id < total; id++) {
      this.push(`${String(this.offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
    }
    this.push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);

    return new Blob(this.chunks, { type: 'application/pdf' });
  }
}

/** A PDF 1.4 file with one full-page picture per page. Kept for backward compatibility. */
export function buildImagePdf(
  pages: readonly ImagePdfPage[],
  options: { title?: string; pageWidth?: number; pageHeight?: number } = {},
): Uint8Array<ArrayBuffer> {
  if (!pages.length) throw new Error('A PDF needs at least one page');
  const pageW = options.pageWidth ?? A4_POINTS.width;
  const pageH = options.pageHeight ?? A4_POINTS.height;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? ascii(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, ...parts: Array<string | Uint8Array>) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    parts.forEach(push);
    push('\nendobj\n');
  };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const pageId = (index: number) => 4 + index * 3;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
  object(3, `<< /Title ${pdfText(options.title ?? '')} /Producer ${pdfText('Lumina Drift')} >>`);
  pages.forEach((page, i) => {
    const id = pageId(i);
    const draw = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    object(id + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      '\nendstream',
    );
  });
  const start = length;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let id = 1; id < offsets.length; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
