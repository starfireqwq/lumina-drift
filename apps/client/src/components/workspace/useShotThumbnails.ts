import { timelineFps } from '../../engine/video/videoLayer';
import { useEffect, useRef, useState } from 'react';
import { layersInShot, type LayerModel } from '@atelier/shared';
import { animationDisplay } from '../../engine/AnimationEngine';

/** Where the shot strip gets its pictures from: the layer panel's own small layer thumbnails */
export interface ShotThumbSource {
  getLayers(): LayerModel[];
  /** The layer panel's thumbnail of one layer (whole canvas, small), or null while it is being made */
  getLayerThumb(layerId: string): string | null;
  subscribe(cb: () => void): () => void;
  width: number;
  height: number;
  bgColor: string;
}

const BLEND_OPS: Record<string, GlobalCompositeOperation> = {
  multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
  'color-dodge': 'color-dodge', color_dodge: 'color-dodge', 'color-burn': 'color-burn', color_burn: 'color-burn',
  'hard-light': 'hard-light', hard_light: 'hard-light', 'soft-light': 'soft-light', soft_light: 'soft-light',
  difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
  add: 'lighter', linear_dodge: 'lighter',
};

export interface ShotThumbLayer { id: string; opacity: number; blend: GlobalCompositeOperation }

/**
 * A shot's first frame as a list of layers to stack, bottom first: what is visible at frame 0 (cels
 * and keyframed visibility applied), with the folders' opacity carried down. Masks, clipping, group
 * blend modes and transforms are left out: it is a thumbnail.
 */
export function shotThumbLayers(layers: readonly LayerModel[], shotId: string, width = 0, height = 0): ShotThumbLayer[] {
  const sub = layersInShot(layers, shotId);
  const shown = animationDisplay(sub, { time: 0, activeFolderId: null, onion: null, only: null, light: null, fps: timelineFps(sub, shotId) }, width, height);
  return thumbStack(childrenByParent(shown), null);
}

export function childrenByParent(layers: readonly LayerModel[]): Map<string | null, LayerModel[]> {
  const children = new Map<string | null, LayerModel[]>();
  for (const l of layers) {
    if (l.layerType === 'mask') continue;
    const key = l.parentId ?? null;
    const list = children.get(key);
    if (list) list.push(l);
    else children.set(key, [l]);
  }
  return children;
}

/** What a folder (null: the top level) shows, bottom first */
export function thumbStack(children: ReadonlyMap<string | null, readonly LayerModel[]>, folderId: string | null): ShotThumbLayer[] {
  const out: ShotThumbLayer[] = [];
  const walk = (parentId: string | null, opacity: number) => {
    const list = [...(children.get(parentId) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const l of list) {
      if (!l.isVisible) continue;
      const o = opacity * (typeof l.opacity === 'number' ? l.opacity : 1);
      if (o <= 0) continue;
      if (l.layerType === 'group') walk(l.id, o);
      else if (l.layerType !== 'adjustment') out.push({ id: l.id, opacity: o, blend: BLEND_OPS[String(l.blendMode)] ?? 'source-over' });
    }
  };
  walk(folderId, 1);
  return out;
}

const loadImage = (src: string) => new Promise<HTMLImageElement | null>((resolve) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});

/** One picture per shot (its first frame), rebuilt a moment after its layers or their thumbnails change */
export function useShotThumbnails(source: ShotThumbSource | null, shotIds: readonly string[]): Record<string, string> {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;
  const sigRef = useRef(new Map<string, string>());
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const idsKey = shotIds.join('|');
  const [tick, setTick] = useState(0);

  useEffect(() => source?.subscribe(() => setTick((n) => n + 1)), [source]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const src = sourceRef.current;
      if (!src) return;
      const layers = src.getLayers();
      const scale = Math.min(1, 96 / Math.max(1, src.width, src.height));
      const w = Math.max(1, Math.round(src.width * scale));
      const h = Math.max(1, Math.round(src.height * scale));
      const next: Record<string, string> = {};
      for (const shotId of idsKey ? idsKey.split('|') : []) {
        const stack = shotThumbLayers(layers, shotId, src.width, src.height).map((l) => ({ ...l, url: src.getLayerThumb(l.id) }));
        const sig = `${w}x${h}|${src.bgColor}|${stack.map((l) => `${l.id}:${l.url ?? ''}:${l.opacity.toFixed(3)}:${l.blend}`).join(',')}`;
        const prev = thumbsRef.current[shotId];
        if (prev && sigRef.current.get(shotId) === sig) {
          next[shotId] = prev;
          continue;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        ctx.fillStyle = src.bgColor || '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        for (const l of stack) {
          if (!l.url) continue;
          const img = await loadImage(l.url);
          if (cancelled) return;
          if (!img) continue;
          ctx.globalAlpha = l.opacity;
          ctx.globalCompositeOperation = l.blend;
          ctx.drawImage(img, 0, 0, w, h);
        }
        next[shotId] = canvas.toDataURL('image/png');
        sigRef.current.set(shotId, sig);
      }
      if (!cancelled) setThumbs(next);
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, idsKey, tick]);

  return thumbs;
}
