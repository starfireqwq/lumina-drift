import '../utils/enginePolyfills';
import type { LayerTileSnapshot } from '@atelier/shared';
import { detachOfflineTile, resizeLayer, type LayerResizeJob } from '../engine/resizeTiles';

/** One layer at a time for a change of canvas size (engine/resizeTilesClient.ts) */
self.onmessage = ({ data }: MessageEvent<LayerResizeJob>) => {
  try {
    const made = resizeLayer(data);
    const layer: LayerTileSnapshot = { ...made, tiles: (made.tiles ?? []).map(detachOfflineTile) };
    self.postMessage({ layer }, { transfer: [...new Set(layer.tiles!.map((tile) => (tile.data as Uint8Array).buffer))] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
