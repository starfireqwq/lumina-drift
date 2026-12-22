import JSZip from 'jszip';
import { layerCompPatches, type LayerComp, type LayerModel } from '@atelier/shared';
import { compositeLayers, type LayerCanvasItem } from './layerComposite';
import { readyFilterMaskItems } from './filterMaskBake';
import { sanitizeFileNameSegment } from './animationExport';

/** Layers as a comp would show them (only visibility, opacity, blend mode and effects on/off change) */
export function layersForComp(comp: LayerComp, layers: readonly LayerModel[]): LayerModel[] {
  const patches = new Map(layerCompPatches(comp, layers).map((p) => [p.layerId, p.props]));
  return layers.map((layer) => {
    const props = patches.get(layer.id);
    return props ? ({ ...layer, ...props } as LayerModel) : layer;
  });
}

/** Unique PNG names inside the ZIP, in comp order */
export function compFileNames(comps: readonly LayerComp[], stem: string): string[] {
  const used = new Set<string>();
  return comps.map((comp, index) => {
    const base = `${stem}_${sanitizeFileNameSegment(comp.name.trim()) || `comp${index + 1}`}`;
    let name = `${base}.png`;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base}_${n}.png`;
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * One full-size PNG per comp, zipped. Layers are read fresh for every comp because
 * compositing gives tiled layers' pixels back as it goes.
 */
export async function exportLayerCompsZip(opts: {
  comps: readonly LayerComp[];
  readLayers: () => Promise<LayerCanvasItem[]>;
  width: number;
  height: number;
  bgColor: string | null;
  stem: string;
}): Promise<Blob> {
  const zip = new JSZip();
  const names = compFileNames(opts.comps, sanitizeFileNameSegment(opts.stem) || 'lumina');
  for (let i = 0; i < opts.comps.length; i += 1) {
    const items = await opts.readLayers();
    const shown = layersForComp(opts.comps[i], items.map((item) => item.layer));
    const ready = await readyFilterMaskItems(items.map((item, k) => ({ ...item, layer: shown[k] })), opts.width, opts.height);
    const merged = compositeLayers(ready, opts.width, opts.height, opts.bgColor);
    try {
      const blob = await new Promise<Blob | null>((resolve) => merged.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG encode failed');
      zip.file(names[i], blob);
    } finally {
      merged.width = merged.height = 0;
    }
  }
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}
