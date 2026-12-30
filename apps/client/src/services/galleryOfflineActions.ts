import type { CanvasModel } from '@atelier/shared';
import { canvasPinRefStore } from '../engine/canvasPinRefs';
import { canvasSnapshotStore } from '../engine/canvasSnapshots';
import { savedSelections } from '../engine/savedSelections';
import { backupReminder } from './backupReminder';
import { OfflineSessionStore } from './offlineStore';
import { removeCanvasFromStack } from './projectStacksStore';

export type GalleryExportFormat = 'lumina' | 'png';

export async function duplicateGalleryCanvas(source: CanvasModel, title: string, thumbnail?: string): Promise<CanvasModel> {
  const { canvas, idMap } = await OfflineSessionStore.duplicateCanvas(source.id, title);
  if (thumbnail && !OfflineSessionStore.keptThumbnail(canvas.id)) OfflineSessionStore.saveThumbnail(canvas.id, thumbnail);
  const results = await Promise.allSettled([
    canvasPinRefStore.copyCanvas(source.id, canvas.id),
    savedSelections.copyCanvas(source.id, canvas.id),
    canvasSnapshotStore.copyCanvas(source.id, canvas.id, idMap),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') console.warn('[Gallery] Could not copy attached canvas data:', result.reason);
  }
  return canvas;
}

export async function deleteGalleryCanvas(id: string): Promise<void> {
  await OfflineSessionStore.deleteCanvas(id);
  removeCanvasFromStack(id);
  backupReminder.forget(id);
  const results = await Promise.allSettled([
    canvasPinRefStore.deleteCanvas(id), savedSelections.deleteCanvas(id), canvasSnapshotStore.deleteCanvas(id),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') console.warn('[Gallery] Could not remove attached canvas data:', result.reason);
  }
}

export async function exportGalleryCanvases(
  ids: readonly string[],
  format: GalleryExportFormat,
  archiveName: string,
  onProgress: (done: number) => void,
): Promise<boolean> {
  const [{ ExportEngine }, { LuminaProjectEngine, projectFilename }] = await Promise.all([
    import('../engine/ExportEngine'), import('../engine/LuminaProjectEngine'),
  ]);

  async function makeFile(id: string) {
    const { canvas, layers } = await OfflineSessionStore.getCanvas(id);
    if (format === 'lumina') {
      const { bundle } = await OfflineSessionStore.getSnapshot(id);
      const snapshots = new Map(bundle.layers.map((layer) => [layer.layerId, layer]));
      return LuminaProjectEngine.packProject(canvas, layers, async () => [], undefined, {
        readLayerTiles: async (layerId) => snapshots.get(layerId)?.tiles ?? [],
        readVectorStrokes: (layerId) => snapshots.get(layerId)?.vectorStrokes,
        renderPreviewDataUrl: async () => OfflineSessionStore.keptThumbnail(id) ?? null,
      });
    }

    const url = await OfflineSessionStore.getThumbnail(id);
    if (!url) throw new Error('Offline canvas preview is unavailable.');
    const image = new Image();
    image.src = url;
    await image.decode();
    const png = document.createElement('canvas');
    png.width = image.naturalWidth;
    png.height = image.naturalHeight;
    png.getContext('2d')!.drawImage(image, 0, 0);
    const blob = await ExportEngine.canvasToBlob(png);
    const filename = projectFilename(canvas).replace(/(?:\.png)?\.lumina$/i, '.png');
    return { blob, filename };
  }

  if (ids.length === 1) {
    const { blob, filename } = await makeFile(ids[0]);
    onProgress(1);
    return (await ExportEngine.saveExportBlob(blob, filename, { extension: format })).saved;
  }

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const [index, id] of ids.entries()) {
    const { blob, filename } = await makeFile(id);
    const prefix = String(index + 1).padStart(String(ids.length).length, '0');
    zip.file(`${prefix}-${filename}`, await blob.arrayBuffer());
    onProgress(index + 1);
  }
  const archive = await zip.generateAsync({ type: 'blob', streamFiles: true });
  return (await ExportEngine.saveExportBlob(archive, `${archiveName}.zip`, { extension: 'zip' })).saved;
}
