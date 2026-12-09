import { hexToRgb } from '@atelier/shared';
import type { ColorDropThresholdMap } from '../../../engine/colorDropThresholdMap';

export function sampleColorDropPreview(
  map: ColorDropThresholdMap, width: number, height: number, selection: Uint8Array | null, color: string,
) {
  const scale = Math.min(1, 768 / Math.max(width, height));
  const pw = Math.ceil(width * scale);
  const ph = Math.ceil(height * scale);
  const pixels = new Uint32Array(pw * ph);
  const rgbaPixels = new Uint8Array(pixels.buffer);
  const thresholds = new Uint16Array(pixels.length);
  // Pack premultiplied RGBA bytes for each selection coverage value.
  const palette = new Uint32Array(256);
  const rgba = new Uint8Array(palette.buffer);
  const rgb = hexToRgb(color);
  for (let i = 1; i < 256; i++) {
    const alpha = Math.round(i * 0.6);
    rgba[i * 4] = Math.round(rgb.r * alpha / 255);
    rgba[i * 4 + 1] = Math.round(rgb.g * alpha / 255);
    rgba[i * 4 + 2] = Math.round(rgb.b * alpha / 255);
    rgba[i * 4 + 3] = alpha;
  }
  const colors = selection ? new Uint32Array(pixels.length) : null;
  const xs = Array.from({ length: pw }, (_, x) => Math.floor(x * width / pw));
  for (let py = 0; py < ph; py++) {
    const y = Math.floor(py * height / ph);
    for (let px = 0; px < pw; px++) {
      const x = xs[px];
      const i = py * pw + px;
      thresholds[i] = map.thresholdAt(x, y);
      if (colors && selection) colors[i] = palette[selection[y * width + x]];
    }
  }
  const opaque = palette[255];
  return {
    width: pw,
    height: ph,
    rgba: rgbaPixels,
    paint(tolerance: number) {
      for (let i = 0; i < pixels.length; i++) {
        pixels[i] = thresholds[i] <= tolerance ? colors?.[i] ?? opaque : 0;
      }
    },
  };
}
