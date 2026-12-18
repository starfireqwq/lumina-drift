/**
 * 馬克筆混合 (marker blending), drawn with two fixed-function GL blend passes per dab:
 * 1. alpha pass, Pixi's built-in 'max': the layer only gets as opaque as the strongest dab,
 *    so a stroke never builds up past its opacity (like alpha darken);
 * 2. colour pass, MARKER_COLOR_BLEND below: the premultiplied colour moves towards the brush
 *    colour by the tip's coverage alone (opacity and flow left out), at the layer's own alpha,
 *    which this pass never changes. With alpha lock only this pass runs.
 * Exact on empty canvas, inside the stroke's own paint and under the tip's solid core; a soft
 * edge over a different colour leans a little further towards the brush colour (channel max).
 */
export const MARKER_COLOR_BLEND = 'marker-color';

type GlBlendConstants = Pick<WebGLRenderingContext, 'DST_ALPHA' | 'ONE_MINUS_SRC_ALPHA' | 'ZERO' | 'ONE'>;

/** [srcRGB, dstRGB, srcAlpha, dstAlpha] for Pixi's blendModesMap */
export function markerColorBlendFactors(gl: GlBlendConstants): [number, number, number, number] {
  return [gl.DST_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE];
}

/** Premultiplied RGBA, channels 0–1 */
export type Premultiplied = [number, number, number, number];

/**
 * CPU reference of one marker dab on one pixel, exactly what the two GL passes compute.
 * color = straight brush colour, coverage = tip mask there, strength = opacity × flow × pressure.
 */
export function markerDab(dst: Premultiplied, color: [number, number, number], coverage: number, strength: number, alphaLocked = false): Premultiplied {
  let [r, g, b, a] = dst;
  if (!alphaLocked) {
    const sa = coverage * strength;
    r = Math.max(r, color[0] * sa);
    g = Math.max(g, color[1] * sa);
    b = Math.max(b, color[2] * sa);
    a = Math.max(a, sa);
  }
  const m = coverage;
  return [color[0] * m * a + r * (1 - m), color[1] * m * a + g * (1 - m), color[2] * m * a + b * (1 - m), a];
}
