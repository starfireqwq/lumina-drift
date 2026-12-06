/**
 * M3 本輪紀念圖: the merged canvas with a band underneath that carries the round's theme, the date and
 * the painters' names written like signatures.
 */
export interface KeepsakeText {
  theme: string;
  date: string;
  painters: string;
}

/** Unique, non-empty names in the order they appear, at most `max` (the rest folded into "+N") */
export function keepsakePainterLine(names: readonly string[], max = 8): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    unique.push(name);
  }
  const shown = unique.slice(0, max).join('、');
  return unique.length > max ? `${shown} +${unique.length - max}` : shown;
}

/** yyyy-mm-dd hh:mm in local time */
export function keepsakeDate(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}:${p(at.getMinutes())}`;
}

/** Layout of the picture: the art scaled to fit `maxSide`, plus the band height */
export function keepsakeLayout(width: number, height: number, maxSide = 2048): { artW: number; artH: number; band: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const artW = Math.max(1, Math.round(width * scale));
  const artH = Math.max(1, Math.round(height * scale));
  const band = Math.max(96, Math.round(Math.min(artW, 1600) * 0.14));
  return { artW, artH, band };
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && ctx.measureText(`${chars.join('')}…`).width > maxWidth) chars.pop();
  return `${chars.join('')}…`;
}

export async function composeKeepsake(imageUrl: string, text: KeepsakeText): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = imageUrl;
  await img.decode();
  const { artW, artH, band } = keepsakeLayout(img.naturalWidth, img.naturalHeight);
  const out = document.createElement('canvas');
  out.width = artW;
  out.height = artH + band;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, artW, artH);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, artW, artH);

  const grad = ctx.createLinearGradient(0, artH, artW, artH + band);
  grad.addColorStop(0, '#1e1b4b');
  grad.addColorStop(1, '#312e81');
  ctx.fillStyle = grad;
  ctx.fillRect(0, artH, artW, band);
  ctx.fillStyle = 'rgba(165,180,252,0.85)';
  ctx.fillRect(0, artH, artW, Math.max(2, Math.round(band * 0.03)));

  const pad = Math.round(band * 0.22);
  const big = Math.round(band * 0.26);
  const small = Math.round(band * 0.17);
  const font = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${big}px ${font}`;
  ctx.fillText(fitText(ctx, text.theme, artW * 0.62 - pad), pad, artH + pad + big * 0.85);
  ctx.fillStyle = 'rgba(224,231,255,0.92)';
  ctx.font = `italic 500 ${small}px "Segoe Script","Brush Script MT",${font}`;
  ctx.fillText(fitText(ctx, text.painters, artW - pad * 2), pad, artH + band - pad);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(199,210,254,0.9)';
  ctx.font = `500 ${small}px ${font}`;
  ctx.fillText(text.date, artW - pad, artH + pad + big * 0.85);
  ctx.font = `700 ${Math.round(small * 0.85)}px ${font}`;
  ctx.fillStyle = 'rgba(165,180,252,0.75)';
  ctx.fillText('Lumina Drift', artW - pad, artH + band - pad);
  ctx.textAlign = 'left';
  return out;
}
