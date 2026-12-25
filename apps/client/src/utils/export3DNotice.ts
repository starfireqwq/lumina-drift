/**
 * Files other than .lumina cannot hold a 3D layer: it becomes a picture, or is left out. This says so
 * before the file is written. Files with layers get a 檔案物件 as the pixels it shows now.
 */
import { normalizeLiveLayerMeta, type LayerModel } from '@atelier/shared';
import type { Translations } from '../locales/types';
import { atelierConfirm, type AtelierDialogOptions } from '../components/atelierDialogStore';
import { isReferenceOnly3DLayer } from '../engine/layerComposite';

/** layered: keeps layers; flat: one picture (or film); vector: has no room for pictures */
export type Export3DKind = 'layered' | 'flat' | 'vector';

export const export3DKind = (format: string): Export3DKind | null => {
  if (format === 'lumina' || format === 'luminaproj') return null;
  if (format === 'svg') return 'vector';
  return ['psd', 'ora', 'kra', 'cmyk_psd', 'layers_zip'].includes(format) ? 'layered' : 'flat';
};

export function layersIn3DExport(layers: readonly LayerModel[], kind: Export3DKind): { flattened: string[]; hidden: string[]; leftOut: string[] } {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const shown = (layer: LayerModel): boolean => {
    for (let l: LayerModel | undefined = layer, n = 0; l && n < 100; l = l.parentId ? byId.get(l.parentId) : undefined, n += 1) if (!l.isVisible) return false;
    return true;
  };
  const found = layers.filter((l) => l.layerType === 'scene3d' && (kind === 'layered' || shown(l)));
  const names = (list: LayerModel[]) => list.map(({ name }) => name);
  if (kind === 'vector') return { flattened: [], hidden: [], leftOut: names(found) };
  const reference = found.filter((l) => isReferenceOnly3DLayer(l) && shown(l));
  if (kind === 'layered') return { flattened: names(found), hidden: names(reference), leftOut: [] };
  return { flattened: names(found.filter((l) => !reference.includes(l))), hidden: [], leftOut: names(reference) };
}

export function filesInExport(layers: readonly LayerModel[], kind: Export3DKind): string[] {
  if (kind !== 'layered') return [];
  return layers.filter((l) => {
    const live = l.layerType === 'raster' ? normalizeLiveLayerMeta(l.meta?.live) : null;
    return live?.kind === 'file' && !live.detached;
  }).map(({ name }) => name);
}

/** False when the painter would rather not write the file */
export async function confirm3DExport(
  layers: readonly LayerModel[], kind: Export3DKind | null, t: Translations, options?: Pick<AtelierDialogOptions, 'targetWindow'>,
): Promise<boolean> {
  if (!kind) return true;
  const { flattened, hidden, leftOut } = layersIn3DExport(layers, kind);
  const files = filesInExport(layers, kind);
  const has3D = flattened.length > 0 || leftOut.length > 0;
  if (!has3D && !files.length) return true;
  const s = t.export.scene3d;
  const list = (names: string[]) => (names.length > 5 ? `${names.slice(0, 5).join(', ')} … (${names.length})` : names.join(', '));
  const line = (text: string, names: string[]) => (names.length ? [text.replace('{names}', () => list(names))] : []);
  return atelierConfirm([
    ...line(s.flattened, flattened),
    ...line(s.hidden, hidden),
    ...line(kind === 'vector' ? s.noRoom : s.leftOut, leftOut),
    ...(has3D ? [s.keep] : []),
    ...line(t.liveLayers.exportFiles, files),
  ].join('\n\n'), { ...options, title: flattened.length ? s.title : has3D ? s.titleLeftOut : t.liveLayers.kindFile, confirmLabel: s.proceed });
}
