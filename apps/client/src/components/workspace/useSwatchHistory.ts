import type { ScopedUndoOp } from '@atelier/shared';
import { useSocket } from '../../context/SocketContext';
import { colorHistoryStore, type SwatchChange } from '../../services/colorHistoryStore';

/** Undo steps for the palettes, the colour history and the room's shared swatches */
export function useSwatchHistory(push: (op: ScopedUndoOp) => void, userId: () => string) {
  const { roomSwatches, addRoomSwatch, removeRoomSwatch } = useSocket();

  const recordSwatchChange = (swatches: SwatchChange, desc: string) => push({
    opId: `op_swatches_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    userId: userId(), layerId: '', opType: 'SWATCHES', beforeTiles: [], afterTiles: [], swatches, timestamp: Date.now(), desc,
  });

  const applySwatchChange = (change: SwatchChange, dir: 'undo' | 'redo') => {
    if (change.kind === 'palettes') {
      if (dir === 'undo') colorHistoryStore.applyPaletteChange(change.after, change.before);
      else colorHistoryStore.applyPaletteChange(change.before, change.after);
    } else if (change.kind === 'history') {
      if (dir === 'undo') colorHistoryStore.restoreHistory(change.colors);
      else colorHistoryStore.clearHistory();
    } else if (change.added === (dir === 'redo')) {
      addRoomSwatch(change.hex, change.name);
    } else {
      // It has a new id when it was put back since
      const swatch = roomSwatches.find((s) => s.hex === change.hex);
      if (swatch) removeRoomSwatch(swatch.id);
    }
  };

  return { recordSwatchChange, applySwatchChange };
}
