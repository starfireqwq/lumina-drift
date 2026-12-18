import { useRef } from 'react';
import { BufferImageSource, Container, Sprite, Texture } from 'pixi.js';
import type { LayerModel } from '@atelier/shared';
import type { LayerManager } from '../../../engine/LayerManager';
import { LayerHierarchy } from '../../../engine/layerHierarchy';
import { planRasterIntersectEraseAsync } from '../../../engine/rasterIntersectClient';
import { useI18n } from '../../../context/I18nContext';
import type { Point, ToolContext } from './toolContext';
import { commitInOrder, diffTilesAsync } from './asyncTiles';

/** First window read around a tap; doubled while the tapped line runs out of it */
const FIRST_WINDOW = 768;
const MAX_WINDOW = 4096;
/** Preview tint (premultiplied RGBA): the green of a line about to go */
const PREVIEW = [40, 200, 90, 170] as const;

interface Plan {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 255 where the pixel goes, w × h */
  mask: Uint8Array;
  sprite: Sprite;
  texture: Texture;
}

interface Session {
  layerId: string;
  lm: LayerManager;
  radius: number;
  otherLayers: boolean;
  plans: Plan[];
  /** Planning runs one tap at a time */
  queue: Promise<void>;
  container: Container;
  lastPlanned: Point | null;
  closed: boolean;
}

/** Layers whose pixels count as crossings: visible, with pixels of their own, not the target */
function cutterLayers(layers: readonly LayerModel[], targetId: string): LayerModel[] {
  const hierarchy = new LayerHierarchy(layers);
  return layers.filter((l) => l.id !== targetId && hierarchy.visible(l)
    && (l.layerType === 'raster' || l.layerType === 'vector' || l.layerType === 'text'));
}

/**
 * 擦到交點 on a raster layer: pressing shows (in green) the run of line under the pen up to the
 * nearest crossings, dragging over more lines adds them, and releasing erases them as one step.
 */
export function useRasterIntersectEraser(ctx: ToolContext) {
  const { t } = useI18n();
  const sessionRef = useRef<Session | null>(null);

  const dropPreview = (s: Session) => {
    s.container.destroy({ children: true });
    for (const p of s.plans) p.texture.destroy(true);
    ctx.requestRender();
  };

  const covered = (s: Session, pt: Point) => s.plans.some((p) => {
    const x = Math.floor(pt.x) - p.x;
    const y = Math.floor(pt.y) - p.y;
    return x >= 0 && y >= 0 && x < p.w && y < p.h && p.mask[y * p.w + x] > 0;
  });

  const near = (s: Session, pt: Point, r: number) => s.plans.some((p) => {
    const cx = Math.floor(pt.x) - p.x;
    const cy = Math.floor(pt.y) - p.y;
    const ri = Math.ceil(r);
    for (let y = Math.max(0, cy - ri); y <= Math.min(p.h - 1, cy + ri); y++) {
      for (let x = Math.max(0, cx - ri); x <= Math.min(p.w - 1, cx + ri); x++) {
        if (p.mask[y * p.w + x] && (x - cx) ** 2 + (y - cy) ** 2 <= r * r) return true;
      }
    }
    return false;
  });

  const planAt = async (s: Session, pt: Point) => {
    const canvas = ctx.canvas;
    if (!canvas || s.closed || covered(s, pt)) return;
    const layers = ctx.layersRef.current;
    const cutters = s.otherLayers ? cutterLayers(layers, s.layerId) : [];
    for (let size = FIRST_WINDOW; ; size *= 2) {
      const w = Math.min(canvas.width, size);
      const h = Math.min(canvas.height, size);
      const x = Math.max(0, Math.min(canvas.width - w, Math.round(pt.x - w / 2)));
      const y = Math.max(0, Math.min(canvas.height - h, Math.round(pt.y - h / 2)));
      const rect = { x, y, w, h };
      const [own, ...others] = await Promise.all([s.lm.readAsync(s.layerId, [rect]), ...cutters.map((l) => s.lm.readAsync(l.id, [rect]))]);
      if (s.closed || sessionRef.current !== s) return;
      const alpha = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) alpha[i] = own[0][i * 4 + 3];
      let cutter: Uint8Array | null = null;
      if (others.length) {
        cutter = new Uint8Array(w * h);
        for (const [px] of others) for (let i = 0; i < w * h; i++) if (px[i * 4 + 3] > cutter[i]) cutter[i] = px[i * 4 + 3];
      }
      const plan = await planRasterIntersectEraseAsync({ width: w, height: h, alpha, cutter, x: pt.x - x, y: pt.y - y, radius: s.radius });
      if (s.closed || sessionRef.current !== s) return;
      if (plan.kind === 'grow') {
        if (w >= canvas.width && h >= canvas.height) return;
        if (size >= MAX_WINDOW) {
          ctx.warn(t.toolOptions.rasterIntersectTooLong, 3000);
          return;
        }
        continue;
      }
      if (plan.kind !== 'erase') return;
      addPlan(s, x + plan.x0, y + plan.y0, plan.x1 - plan.x0, plan.y1 - plan.y0, (px, py) => plan.mask[(py + plan.y0) * w + px + plan.x0]);
      return;
    }
  };

  const addPlan = (s: Session, x: number, y: number, w: number, h: number, at: (px: number, py: number) => number) => {
    const mask = new Uint8Array(w * h);
    const rgba = new Uint8Array(w * h * 4);
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const i = py * w + px;
        if (!at(px, py)) continue;
        mask[i] = 255;
        rgba.set(PREVIEW, i * 4);
      }
    }
    const source = new BufferImageSource({ resource: rgba, width: w, height: h, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha' });
    const texture = new Texture({ source });
    const sprite = new Sprite(texture);
    sprite.position.set(x, y);
    s.container.addChild(sprite);
    s.plans.push({ x, y, w, h, mask, sprite, texture });
    ctx.requestRender();
  };

  const enqueue = (s: Session, pt: Point) => {
    s.lastPlanned = { ...pt };
    s.queue = s.queue.then(() => planAt(s, pt)).catch((err) => console.warn('[intersect-erase] plan failed:', err));
  };

  /** Pen down on a raster layer: false when this layer can't be erased (the press does nothing). */
  const start = (layer: LayerModel, local: Point, radius: number, otherLayers: boolean): boolean => {
    cancel();
    const lm = ctx.layerManagerRef.current;
    const vp = ctx.viewportRef.current;
    if (!lm || !vp || !ctx.canvas || layer.layerType !== 'raster') return false;
    if (ctx.rejectAdjustmentPixels(layer)) return false;
    if (!ctx.canEditPixels(layer) || layer.alphaLocked) return false;
    const container = new Container();
    container.label = 'rasterIntersectPreview';
    container.eventMode = 'none';
    vp.canvasContainer.addChild(container);
    const s: Session = {
      layerId: layer.id, lm, radius: Math.max(2, radius / 2), otherLayers, plans: [], queue: Promise.resolve(), container, lastPlanned: null, closed: false,
    };
    sessionRef.current = s;
    enqueue(s, local);
    return true;
  };

  const move = (local: Point) => {
    const s = sessionRef.current;
    if (!s || s.closed) return;
    const last = s.lastPlanned;
    // A new tap every half eraser width along the drag
    if (last && Math.hypot(local.x - last.x, local.y - last.y) < Math.max(2, s.radius)) return;
    // Dragging along a picked run crosses other lines where it meets them: those stay unless
    // the pen goes on to them away from the run
    if (near(s, local, s.radius + 2)) return;
    enqueue(s, local);
  };

  /** Pen up: erase everything shown, as one undo step. */
  const finish = () => {
    const s = sessionRef.current;
    if (!s) return;
    sessionRef.current = null;
    void s.queue.then(() => {
      s.closed = true;
      if (!s.plans.length) {
        dropPreview(s);
        return;
      }
      commit(s);
    });
  };

  const commit = (s: Session) => {
    const { lm, layerId, plans } = s;
    const canvas = ctx.canvas;
    const te = ctx.tileEngineRef.current;
    const item = lm.getLayerItem(layerId);
    if (!canvas || !te || !item || ctx.layerManagerRef.current !== lm) {
      dropPreview(s);
      return;
    }
    const x = Math.min(...plans.map((p) => p.x));
    const y = Math.min(...plans.map((p) => p.y));
    const w = Math.max(...plans.map((p) => p.x + p.w)) - x;
    const h = Math.max(...plans.map((p) => p.y + p.h)) - y;
    const sel = ctx.selectionEngineRef.current;
    const selMask = sel?.hasSelection() ? sel.getMaskArray() : null;
    const cw = canvas.width;
    const coords = te.getDirtyTilesForBounds(x, y, x + w, y + h);
    commitInOrder(
      () => lm.readAsync(layerId, [{ x, y, w, h }]).then(([px]) => {
        dropPreview(s);
        if (ctx.layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item || !ctx.canEditPixels(item.model) || item.model.alphaLocked) return null;
        let changed = false;
        for (const p of plans) {
          for (let py = 0; py < p.h; py++) {
            for (let qx = 0; qx < p.w; qx++) {
              if (!p.mask[py * p.w + qx]) continue;
              const cx = p.x + qx;
              const cy = p.y + py;
              const keep = selMask ? 1 - selMask[cy * cw + cx] / 255 : 0;
              const i = ((cy - y) * w + cx - x) * 4;
              if (px[i + 3] === 0) continue;
              for (let k = 0; k < 4; k++) px[i + k] = Math.round(px[i + k] * keep);
              changed = true;
            }
          }
        }
        if (!changed) return null;
        const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, x, y, w, h, px), 'before');
        lm.syncPingPong(layerId);
        return diff;
      }),
      (res) => {
        if (!res || ctx.layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
        ctx.scopedUndoRef.current.push({
          opId: `op_intersect_erase_${Date.now()}`,
          userId: ctx.userRef.current?.id || 'guest',
          layerId,
          opType: 'STROKE',
          beforeTiles: res.beforeTiles,
          afterTiles: res.afterTiles,
          timestamp: Date.now(),
          desc: '擦到交點',
        });
        ctx.updateUndoRedoState();
        ctx.commitOp(layerId, 'STROKE', { tool: 'intersect_erase', tiles: res.afterTiles }, true);
        ctx.requestRender();
      },
    );
  };

  /** Drops the press without erasing (multi-touch gesture, tool or canvas change). */
  const cancel = () => {
    const s = sessionRef.current;
    if (!s) return;
    sessionRef.current = null;
    s.closed = true;
    void s.queue.then(() => dropPreview(s));
  };

  const active = () => sessionRef.current !== null;

  return { start, move, finish, cancel, active };
}
