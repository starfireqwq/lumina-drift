/** One page of a PDF made of pictures: a JPEG that fills the page */
export interface ImagePdfPage {
  jpeg: Uint8Array;
  /** Pixels of the JPEG */
  width: number;
  height: number;
}

/** A4 upright, in PDF points (1/72 inch) */
export const A4_POINTS = { width: 595.28, height: 841.89 } as const;

const ascii = (text: string) => {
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

/** A PDF 1.4 file with one full-page picture per page. Nothing else is needed for a printed sheet. */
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
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  // 1 catalog, 2 page list, 3 info, then page + drawing + picture for each page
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
