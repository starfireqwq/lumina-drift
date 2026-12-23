import {
  DEFAULT_LAYER_LIGHT_ANGLE, hasActiveLayerEffects, normalizeLayerEffectsMeta,
  type LayerEffectOverlayBlendMode, type LayerEffectsMeta, type LayerGradientOverlayEffect,
} from '@atelier/shared';
import type { Color, LayerEffectsInfo, UnitsValue } from 'ag-psd';
import { mapToPsdBlendMode, toPsdColor } from './psdTileExporter';

const px = (value: number): UnitsValue => ({ value, units: 'Pixels' });

/** Size and solid share of a soft edge: a file keeps the whole reach and how many percent of it are solid */
const softEdge = (blur: number, spread: number) => {
  const size = Math.max(0, blur) + Math.max(0, spread);
  return { size: px(size), choke: px(size > 0 ? (Math.max(0, spread) / size) * 100 : 0) };
};

const shownOf = <T extends { enabled: boolean; opacity: number }>(effect: T | null | undefined): T | null =>
  (effect?.enabled && effect.opacity > 0 ? effect : null);

/**
 * A gradient as a PSD has it: an angle, a share of the canvas and an offset from its middle. Only
 * straight ones along an axis come out in the same place everywhere; null: this one would not.
 */
function psdGradientPlace(gradient: LayerGradientOverlayEffect): { angle: number; scale: number; offset: { x: number; y: number } } | null {
  const dx = gradient.end.x - gradient.start.x, dy = gradient.end.y - gradient.start.y;
  const flat = Math.abs(dy) < 1e-4, upright = Math.abs(dx) < 1e-4, share = Math.abs(flat ? dx : dy) * 100;
  if (gradient.shape !== 'linear' || gradient.edgeMode !== 'clamp' || flat === upright || share < 10 || share > 150) return null;
  const offset = { x: ((gradient.start.x + gradient.end.x) / 2 - 0.5) * 100, y: ((gradient.start.y + gradient.end.y) / 2 - 0.5) * 100 };
  if (Math.max(Math.abs(offset.x), Math.abs(offset.y)) > 100) return null;
  return { angle: flat ? (dx > 0 ? 0 : 180) : dy > 0 ? -90 : 90, scale: share, offset };
}

/** The effects a PSD cannot hold as they look here: they are worked into the layer's pixels. null: none */
export function psdBakedEffects(fx: LayerEffectsMeta | null | undefined): LayerEffectsMeta | null {
  if (!fx?.enabled) return null;
  const border = shownOf(fx.border), gradient = shownOf(fx.gradientOverlay), pattern = shownOf(fx.patternOverlay), foil = shownOf(fx.foil);
  if (border?.mode === 'watercolor' && border.width > 0) {
    // The rim takes up the colours under it and changes the layer's shape, which everything on the layer goes by
    const { dropShadow, outerGlow, ...onLayer } = fx;
    return fx.bevel?.enabled && fx.bevel.style !== 'inner' ? { ...onLayer, dropShadow, outerGlow } : onLayer;
  }
  // Foil lies on the layer's colours, so those are worked in with it
  if (foil) return { enabled: true, foil, patternOverlay: pattern, gradientOverlay: gradient, colorOverlay: shownOf(fx.colorOverlay) };
  const bakeGradient = gradient && !psdGradientPlace(gradient) ? gradient : null;
  if (!pattern && !bakeGradient) return null;
  return { enabled: true, ...(pattern ? { patternOverlay: pattern } : {}), ...(bakeGradient ? { gradientOverlay: bakeGradient } : {}) };
}

/** Layer effects as a PSD keeps them. Everything lies plainly over what is below, as on the canvas */
export const mapPsdEffects = (fx: LayerEffectsMeta | null | undefined, light = DEFAULT_LAYER_LIGHT_ANGLE): LayerEffectsInfo | undefined => {
  if (!hasActiveLayerEffects(fx) || !fx) return undefined;
  const on = { enabled: true, present: true } as const;
  const out: LayerEffectsInfo = { scale: 1 };
  const baked = psdBakedEffects(fx);
  if (baked) fx = { ...fx, ...Object.fromEntries(Object.keys(baked).filter((key) => key !== 'enabled').map((key) => [key, null])) };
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
  const sameLight = (useLight: boolean | undefined, angle: number) => useLight === true && Math.abs(((angle - light + 540) % 360) - 180) < 0.05;
  const inner = shownOf(fx.innerShadow), glow = shownOf(fx.innerGlow), { bevel } = fx;
  if (inner) {
    out.innerShadow = [{
      ...on, blendMode: mapToPsdBlendMode(inner.blendMode), color: toPsdColor(inner.color), opacity: inner.opacity,
      distance: px(inner.distance), angle: inner.angle, ...softEdge(inner.blur, inner.choke),
      useGlobalLight: sameLight(inner.useLight, inner.angle), antialiased: true,
    }];
  }
  if (glow) {
    out.innerGlow = {
      ...on, blendMode: mapToPsdBlendMode(glow.blendMode), color: toPsdColor(glow.color), opacity: glow.opacity,
      source: glow.source, technique: 'softer', ...softEdge(glow.radius, glow.choke), antialiased: true,
    };
  }
  if (bevel?.enabled && Math.max(bevel.highlightOpacity, bevel.shadowOpacity) > 0) {
    out.bevel = {
      ...on, style: bevel.style === 'inner' ? 'inner bevel' : bevel.style === 'outer' ? 'outer bevel' : 'emboss',
      technique: bevel.soften > 0 ? 'smooth' : 'chisel hard', direction: bevel.direction, strength: bevel.depth * 100,
      size: px(bevel.size), soften: px(bevel.soften), angle: bevel.angle, altitude: 30, useGlobalLight: sameLight(bevel.useLight, bevel.angle),
      highlightBlendMode: mapToPsdBlendMode(bevel.highlightBlend), highlightColor: toPsdColor(bevel.highlightColor), highlightOpacity: bevel.highlightOpacity,
      shadowBlendMode: mapToPsdBlendMode(bevel.shadowBlend), shadowColor: toPsdColor(bevel.shadowColor), shadowOpacity: bevel.shadowOpacity,
      useTexture: false, useShape: false, antialiasGloss: false,
    };
  }
  const gradient = shownOf(fx.gradientOverlay), place = gradient && psdGradientPlace(gradient);
  if (gradient && place) {
    out.gradientOverlay = [{
      ...on, blendMode: mapToPsdBlendMode(gradient.blendMode), opacity: gradient.opacity, type: 'linear', align: false, dither: false, reverse: false, ...place,
      interpolationMethod: 'classic',
      gradient: {
        name: 'Gradient', type: 'solid', smoothness: 0,
        colorStops: gradient.stops.map((stop) => ({ color: toPsdColor(stop.color), location: stop.offset, midpoint: 0.5 })),
        opacityStops: gradient.stops.map((stop) => ({ opacity: stop.opacity, location: stop.offset, midpoint: 0.5 })),
      },
    }];
  }
  return Object.keys(out).length > 1 ? out : undefined;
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

type PsdGradientOverlay = NonNullable<LayerEffectsInfo['gradientOverlay']>[number];
/** `exact`: drawn in the same place with the same colours */
function readGradient(source: PsdGradientOverlay): { effect: LayerGradientOverlayEffect; exact: boolean } | null {
  const { gradient } = source;
  if (gradient?.type !== 'solid' || gradient.colorStops.length < 1) return null;
  const colors = [...gradient.colorStops].sort((a, b) => a.location - b.location).map((stop) => ({ at: stop.location, hex: hexOf(stop.color) }));
  if (colors.some(({ hex }) => !hex)) return null;
  const alphas = [...gradient.opacityStops].sort((a, b) => a.location - b.location).map((stop) => ({ at: stop.location, value: stop.opacity }));
  const between = <T extends { at: number }>(list: T[], at: number, of: (stop: T) => number): number => {
    const next = list.findIndex((stop) => stop.at >= at);
    if (next <= 0) return of(next === 0 ? list[0] : list[list.length - 1]);
    const a = list[next - 1], b = list[next];
    return of(a) + ((of(b) - of(a)) * (at - a.at)) / Math.max(1e-6, b.at - a.at);
  };
  const channel = (hex: string | null, c: number) => parseInt(hex!.slice(1 + c * 2, 3 + c * 2), 16);
  // Colours and strengths have stops of their own there; here every stop has both
  let offsets = [...new Set([...colors, ...alphas].map(({ at }) => at))].sort((a, b) => a - b);
  if (offsets.length === 1) offsets = [0, 1];
  const exactStops = offsets.length <= 16;
  const stops = offsets.slice(0, 16).map((at) => ({
    offset: source.reverse ? 1 - at : at,
    color: `#${[0, 1, 2].map((c) => Math.round(between(colors, at, ({ hex }) => channel(hex, c))).toString(16).padStart(2, '0')).join('')}`,
    opacity: alphas.length ? between(alphas, at, ({ value }) => value) : 1,
  })).sort((a, b) => a.offset - b.offset);
  const angle = ((source.angle ?? 90) * Math.PI) / 180, half = (source.scale ?? 100) / 200, cos = Math.cos(angle), sin = Math.sin(angle);
  const x = 0.5 + (source.offset?.x ?? 0) / 100, y = 0.5 + (source.offset?.y ?? 0) / 100;
  const radial = source.type === 'radial', reach = radial ? 0 : half;
  const straight = Math.min(Math.abs(cos), Math.abs(sin)) < 1e-3;
  return {
    effect: {
      enabled: true, opacity: source.opacity ?? 1, blendMode: 'normal', shape: radial ? 'radial' : 'linear', edgeMode: source.type === 'reflected' ? 'mirror' : 'clamp', stops,
      start: { x: x - cos * reach, y: y + sin * reach }, end: { x: x + cos * half, y: y - sin * half },
    },
    exact: exactStops && straight && source.type === 'linear' && source.align === false && !(gradient.smoothness ?? 0),
  };
}

const OVERLAY_BLENDS = new Set<string>(['normal', 'multiply', 'screen', 'overlay']);

/**
 * The effects of a PSD layer as this app has them. `partial`: something on the layer has no
 * counterpart here (satin, patterns, a line inside the shape …) or looks a little different.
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
  let partial = [info.satin, info.patternOverlay]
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
      out.dropShadow = {
        enabled: true, color, opacity: shadow.opacity ?? 1, offsetX: at(-Math.cos(angle) * distance), offsetY: at(Math.sin(angle) * distance), ...soft(shadow),
        ...(shadow.useGlobalLight ? { useLight: true, distance: Math.min(128, distance) } : {}),
      };
    }
  }
  const blendOf = (mode: string | undefined, fallback: LayerEffectOverlayBlendMode): LayerEffectOverlayBlendMode => {
    if (!mode || OVERLAY_BLENDS.has(mode)) return (mode as LayerEffectOverlayBlendMode | undefined) ?? fallback;
    partial = true;
    // The nearest of the four: something darker, something lighter, or plain
    return /burn|dark/.test(mode) ? 'multiply' : /dodge|light/.test(mode) ? (mode.includes('soft') || mode.includes('hard') ? 'overlay' : 'screen') : 'normal';
  };
  const lightOf = (effect: { angle?: number; useGlobalLight?: boolean }) =>
    ({ angle: (effect.useGlobalLight ? globalAngle ?? effect.angle : effect.angle) ?? 120, useLight: effect.useGlobalLight === true });
  const inners = shown(info.innerShadow), [inner] = inners, [innerGlow] = shown(info.innerGlow), [bevel] = shown(info.bevel);
  const gradients = shown(info.gradientOverlay), [gradient] = gradients;
  if (inners.length > 1 || gradients.length > 1) partial = true;
  if (inner) {
    const color = hexOf(inner.color), { blur, spread } = soft(inner);
    if (!color) partial = true;
    else {
      out.innerShadow = {
        enabled: true, color, opacity: inner.opacity ?? 1, blendMode: blendOf(inner.blendMode, 'multiply'), ...lightOf(inner),
        distance: cap(size(inner.distance), 128), blur, choke: spread,
      };
    }
  }
  if (innerGlow) {
    const color = hexOf(innerGlow.color), { blur, spread } = soft(innerGlow);
    if (!color || innerGlow.gradient) partial = true;
    if (color) {
      out.innerGlow = {
        enabled: true, color, opacity: innerGlow.opacity ?? 1, blendMode: blendOf(innerGlow.blendMode, 'screen'),
        radius: blur, choke: spread, source: innerGlow.source === 'center' ? 'center' : 'edge',
      };
    }
  }
  if (bevel) {
    const highlightColor = hexOf(bevel.highlightColor) ?? '#ffffff', shadowColor = hexOf(bevel.shadowColor) ?? '#000000', style = bevel.style ?? 'inner bevel';
    if (style === 'pillow emboss' || style === 'stroke emboss' || bevel.useTexture || bevel.useShape) partial = true;
    out.bevel = {
      enabled: true, style: style === 'inner bevel' ? 'inner' : style === 'outer bevel' ? 'outer' : 'emboss', direction: bevel.direction === 'down' ? 'down' : 'up',
      depth: cap((bevel.strength ?? 100) / 100, 5), size: cap(Math.max(1, size(bevel.size)), 64), soften: cap(size(bevel.soften), 32), ...lightOf(bevel),
      highlightColor, highlightOpacity: bevel.highlightOpacity ?? 0.75, highlightBlend: blendOf(bevel.highlightBlendMode, 'screen'),
      shadowColor, shadowOpacity: bevel.shadowOpacity ?? 0.75, shadowBlend: blendOf(bevel.shadowBlendMode, 'multiply'),
    };
  }
  if (gradient) {
    const read = readGradient(gradient);
    if (!read || !read.exact) partial = true;
    if (read) out.gradientOverlay = { ...read.effect, blendMode: blendOf(gradient.blendMode, 'normal') };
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
  const any = Object.keys(out).length > 1;
  return { effects: any ? normalizeLayerEffectsMeta(out) : null, partial: partial && !info.disabled };
}
