import { hasActiveLayerEffects, normalizeLayerEffectsMeta, type LayerEffectOverlayBlendMode, type LayerEffectsMeta } from '@atelier/shared';
import type { Color, LayerEffectsInfo, UnitsValue } from 'ag-psd';
import { mapToPsdBlendMode, toPsdColor } from './psdTileExporter';

const px = (value: number): UnitsValue => ({ value, units: 'Pixels' });

/** Size and solid share of a soft edge: a file keeps the whole reach and how many percent of it are solid */
const softEdge = (blur: number, spread: number) => {
  const size = Math.max(0, blur) + Math.max(0, spread);
  return { size: px(size), choke: px(size > 0 ? (Math.max(0, spread) / size) * 100 : 0) };
};

/** Layer effects as a PSD keeps them. Everything lies plainly over what is below, as on the canvas */
export const mapPsdEffects = (fx: LayerEffectsMeta | null | undefined): LayerEffectsInfo | undefined => {
  if (!hasActiveLayerEffects(fx) || !fx) return undefined;
  const on = { enabled: true, present: true } as const;
  const out: LayerEffectsInfo = { scale: 1 };
  const { border, dropShadow, outerGlow, colorOverlay } = fx;
  if (border?.enabled && border.mode === 'edge' && border.width > 0 && border.opacity > 0) {
    out.stroke = [{
      ...on, position: 'outside', fillType: 'color', blendMode: 'normal', size: px(border.width), opacity: border.opacity, color: toPsdColor(border.color),
    }];
  }
  if (dropShadow?.enabled && dropShadow.opacity > 0) {
    const { offsetX, offsetY } = dropShadow;
    const distance = Math.hypot(offsetX, offsetY);
    out.dropShadow = [{
      ...on, blendMode: 'normal', color: toPsdColor(dropShadow.color), opacity: dropShadow.opacity,
      distance: px(distance),
      // Where the light comes from, counted from the right and upwards: the shadow falls the other way
      angle: distance > 0 ? (Math.atan2(offsetY, -offsetX) * 180) / Math.PI : 120,
      ...softEdge(dropShadow.blur, dropShadow.spread ?? 0),
      useGlobalLight: false, antialiased: true,
    }];
  }
  if (outerGlow?.enabled && outerGlow.opacity > 0) {
    out.outerGlow = {
      ...on, blendMode: 'normal', color: toPsdColor(outerGlow.color), opacity: outerGlow.opacity,
      ...softEdge(outerGlow.radius, outerGlow.spread ?? 0), antialiased: true,
    };
  }
  if (colorOverlay?.enabled && colorOverlay.opacity > 0) {
    out.solidFill = [{
      ...on, blendMode: mapToPsdBlendMode(colorOverlay.blendMode ?? 'normal'), color: toPsdColor(colorOverlay.color), opacity: colorOverlay.opacity,
    }];
  }
  return (out.stroke || out.dropShadow || out.outerGlow || out.solidFill) ? out : undefined;
};

/** null: a colour space that is not read here */
const hexOf = (color: Color | undefined): string | null => {
  if (!color) return null;
  let rgb: number[] | null = null;
  if ('r' in color) rgb = [color.r, color.g, color.b];
  else if ('fr' in color) rgb = [color.fr * 255, color.fg * 255, color.fb * 255];
  else if ('c' in color) rgb = [color.c, color.m, color.y].map((ink) => (255 - ink) * (255 - color.k) / 255);
  else if ('h' in color) {
    const s = color.s / 255, v = color.b, h = (color.h / 255) * 6;
    rgb = [5, 3, 1].map((n) => { const k = (n + h) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); });
  } else if ('k' in color) rgb = [255 - color.k, 255 - color.k, 255 - color.k];
  if (!rgb) return null;
  return `#${rgb.map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`;
};

const OVERLAY_BLENDS = new Set<string>(['normal', 'multiply', 'screen', 'overlay']);

/**
 * The effects of a PSD layer as this app has them. `partial`: something on the layer has no
 * counterpart here (inner shadow, gradients, bevel, a line inside the shape …).
 */
export function readPsdEffects(
  info: LayerEffectsInfo | undefined,
  { scale = 1, globalAngle }: { scale?: number; globalAngle?: number } = {},
): { effects: LayerEffectsMeta | null; partial: boolean } {
  if (!info) return { effects: null, partial: false };
  const shown = <T extends { enabled?: boolean }>(list: T[] | T | undefined): T[] =>
    (Array.isArray(list) ? list : list ? [list] : []).filter((effect) => effect.enabled);
  const size = (value: UnitsValue | undefined) => Math.max(0, value?.value ?? 0) * scale;
  const cap = (value: number, max: number) => { if (value > max + 0.5) partial = true; return Math.min(value, max); };
  let partial = [info.innerShadow, info.innerGlow, info.bevel, info.satin, info.gradientOverlay, info.patternOverlay]
    .some((effect) => shown<{ enabled?: boolean }>(effect).length > 0);
  const out: LayerEffectsMeta = { enabled: !info.disabled };

  const strokes = shown(info.stroke), shadows = shown(info.dropShadow), fills = shown(info.solidFill), [glow] = shown(info.outerGlow);
  if (strokes.length > 1 || shadows.length > 1 || fills.length > 1) partial = true;

  const [stroke] = strokes;
  if (stroke) {
    const color = (stroke.fillType ?? 'color') === 'color' ? hexOf(stroke.color) : null;
    // Lines are drawn outside only
    if (!color || stroke.position === 'inside') partial = true;
    else {
      if (stroke.position === 'center') partial = true;
      const width = size(stroke.size) / (stroke.position === 'center' ? 2 : 1);
      if (width > 0) out.border = { enabled: true, mode: 'edge', width: cap(Math.max(1, width), 64), color, opacity: stroke.opacity ?? 1 };
    }
  }
  const soft = (effect: { size?: UnitsValue; choke?: UnitsValue }) => {
    const reach = size(effect.size), spread = reach * Math.min(100, Math.max(0, effect.choke?.value ?? 0)) / 100;
    return { blur: cap(reach - spread, 64), spread: cap(spread, 32) };
  };
  const [shadow] = shadows;
  if (shadow) {
    const color = hexOf(shadow.color);
    if (!color) partial = true;
    else {
      const angle = ((shadow.useGlobalLight ? globalAngle ?? shadow.angle : shadow.angle) ?? 120) * Math.PI / 180, distance = size(shadow.distance);
      const at = (value: number) => Math.sign(value) * cap(Math.abs(value), 128) || 0;
      out.dropShadow = { enabled: true, color, opacity: shadow.opacity ?? 1, offsetX: at(-Math.cos(angle) * distance), offsetY: at(Math.sin(angle) * distance), ...soft(shadow) };
    }
  }
  if (glow) {
    const color = hexOf(glow.color);
    if (!color || glow.gradient) partial = true;
    if (color) {
      const { blur, spread } = soft(glow);
      out.outerGlow = { enabled: true, color, opacity: glow.opacity ?? 1, radius: blur, spread };
    }
  }
  const [fill] = fills;
  if (fill) {
    const color = hexOf(fill.color), blend = fill.blendMode ?? 'normal';
    if (!color || !OVERLAY_BLENDS.has(blend)) partial = true;
    if (color) {
      out.colorOverlay = { enabled: true, color, opacity: fill.opacity ?? 1, blendMode: OVERLAY_BLENDS.has(blend) ? blend as LayerEffectOverlayBlendMode : 'normal' };
    }
  }
  const any = out.border || out.dropShadow || out.outerGlow || out.colorOverlay;
  return { effects: any ? normalizeLayerEffectsMeta(out) : null, partial: partial && !info.disabled };
}
