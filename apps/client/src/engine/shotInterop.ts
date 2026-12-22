import type { CanvasModel, LayerModel, ShotMeta, TileData, VectorStroke } from '@atelier/shared';
import type { CopiedLayer, LayerClipboard } from '../services/clipboardStore';
import type { LayerCanvasItem } from './layerComposite';
import type { UnpackedLuminaProject } from './LuminaProjectEngine';
import { shotSubLayers } from './shotProjectFile';

/**
 * 多鏡頭 ↔ 一般 .lumina:
 * - one shot (plus the shared layers) packs as an ordinary .lumina, its folder's content at the top
 * - an ordinary .lumina comes in as a new shot folder holding its layers (a different canvas size is
 *   centred or scaled to fit)
 */
export async function packShotAsLumina(opts: {
  canvas: CanvasModel;
  layers: LayerModel[];
  shotId: string;
  readLayers: () => Promise<LayerCanvasItem[]>;
}): Promise<Blob> {
  const { canvas, layers, shotId } = opts;
  const sub = [...shotSubLayers(layers, shotId), ...shotSubLayers(layers, null)];
  const byId = new Map(sub.map((l) => [l.id, l]));
  const items = (await opts.readLayers()).filter((item) => byId.has(item.layer.id)).map((item) => ({ ...item, layer: byId.get(item.layer.id)! }));
  const { LuminaProjectEngine } = await import('./LuminaProjectEngine');
  const packed = await LuminaProjectEngine.packProject(canvas, sub, async () => items, undefined, undefined, undefined, undefined, { snapshots: false });
  return packed.blob;
}

export type ShotFitMode = 'center' | 'fit';

/** Where a picture of `src` size goes on a canvas of `dst` size */
export function shotFitTransform(srcW: number, srcH: number, dstW: number, dstH: number, mode: ShotFitMode) {
  const scale = mode === 'fit' ? Math.min(dstW / Math.max(1, srcW), dstH / Math.max(1, srcH)) : 1;
  const w = srcW * scale;
  const h = srcH * scale;
  return { scale, x: Math.round((dstW - w) / 2), y: Math.round((dstH - h) / 2) };
}

async function tilesToCanvas(tiles: TileData[], width: number, height: number): Promise<HTMLCanvasElement> {
  const { decodeTiles } = await import('./commitWorkers');
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d')!;
  const rgba = await decodeTiles(tiles.map((t) => ({ data: t.data as Uint8Array, compression: t.compression as never, w: t.width, h: t.height })));
  tiles.forEach((t, i) => {
    const px = rgba[i];
    if (!px) return;
    const img = new ImageData(t.width, t.height);
    // Tiles are premultiplied; ImageData is straight alpha
    for (let k = 0; k < px.length; k += 4) {
      const a = px[k + 3];
      if (!a) continue;
      img.data[k] = Math.min(255, Math.round((px[k] * 255) / a));
      img.data[k + 1] = Math.min(255, Math.round((px[k + 1] * 255) / a));
      img.data[k + 2] = Math.min(255, Math.round((px[k + 2] * 255) / a));
      img.data[k + 3] = a;
    }
    ctx.putImageData(img, t.col * 256, t.row * 256);
  });
  return out;
}

/**
 * The unpacked file as one clipboard item: a shot folder with the file's layers inside, pixels moved
 * onto this canvas's size. Vector strokes come along only when the sizes match (else the raster stays).
 */
export async function luminaAsShotClipboard(opts: {
  project: UnpackedLuminaProject;
  width: number;
  height: number;
  mode: ShotFitMode;
  name: string;
  shot: ShotMeta;
  shotModel: LayerModel;
}): Promise<LayerClipboard> {
  const { project, width, height, mode } = opts;
  const srcW = project.meta.canvas.width;
  const srcH = project.meta.canvas.height;
  const same = srcW === width && srcH === height;
  const { pngDataUrlToTiles, drawableToTiles } = await import('./LuminaProjectEngine');
  const place = shotFitTransform(srcW, srcH, width, height, mode);

  const tilesOf = async (layer: LayerModel): Promise<TileData[]> => {
    if (layer.layerType === 'group' || layer.layerType === 'adjustment') return [];
    let tiles: TileData[] = [];
    const provider = project.layerTileProviders?.[layer.id];
    const png = project.layerPngDataUrls[layer.id];
    if (provider) tiles = await provider();
    else if (png) tiles = await pngDataUrlToTiles(png, srcW, srcH);
    if (same || !tiles.length) return tiles;
    const src = await tilesToCanvas(tiles, srcW, srcH);
    const dst = document.createElement('canvas');
    dst.width = width;
    dst.height = height;
    const ctx = dst.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, place.x, place.y, srcW * place.scale, srcH * place.scale);
    src.width = 0;
    return drawableToTiles(dst, width, height);
  };

  const children = new Map<string | null, LayerModel[]>();
  for (const l of project.layers) {
    const key = l.parentId ?? null;
    const list = children.get(key);
    if (list) list.push(l);
    else children.set(key, [l]);
  }
  const strokesOf = (id: string): VectorStroke[] | undefined => (same ? project.vectorStrokes[id] : undefined);
  const build = async (layer: LayerModel): Promise<CopiedLayer> => {
    const kids = (children.get(layer.id) ?? []).filter((l) => l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder);
    const maskModel = (children.get(layer.id) ?? []).find((l) => l.layerType === 'mask');
    const item: CopiedLayer = {
      model: layer,
      tiles: await tilesOf(layer),
      children: [],
      ...(strokesOf(layer.id)?.length ? { strokes: strokesOf(layer.id) } : {}),
    };
    if (maskModel) item.mask = { model: maskModel, tiles: await tilesOf({ ...maskModel, layerType: 'raster' }) };
    for (const kid of kids) item.children.push(await build(kid));
    return item;
  };
  const top = (children.get(null) ?? []).filter((l) => l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder);
  const shotItem: CopiedLayer = {
    model: { ...opts.shotModel, name: opts.name, layerType: 'group', meta: { ...(opts.shotModel.meta ?? {}), shot: opts.shot } },
    tiles: [],
    children: [],
  };
  for (const l of top) shotItem.children.push(await build(l));
  return { items: [shotItem], width, height };
}
