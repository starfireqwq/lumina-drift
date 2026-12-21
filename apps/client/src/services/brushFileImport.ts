import { BrushPackageManager, type AtelierBrushPreset } from '@atelier/shared';
import { brushGroup, getBrushLibrary, newBrushId, updateBrushLibrary } from './brushLibrary';

/**
 * Adds the brushes in a file to the library and returns them.
 * A single brush joins the group in view instead of opening a group of its own; with no group in
 * view it joins the selected brush's group, else the custom brushes group.
 * Throws when the file holds no usable brush or the library cannot be saved.
 */
export async function importBrushFile(
  file: File, viewGroup: string | null, selectedId: string | null,
): Promise<AtelierBrushPreset[]> {
  // Read from the file in chunks where the format allows, so a large pack fits on a tablet.
  const parsed = await BrushPackageManager.parseBrushBlob(file, file.name);
  const valid = parsed.filter((brush) => typeof brush?.name === 'string' && brush.name.trim() && brush.properties);
  const abrGroup = /\.abr$/i.test(file.name) ? file.name.slice(0, -4).trim() : '';
  const bundleGroup = /\.bundle$/i.test(file.name)
    ? (valid[0]?.category?.trim() || file.name.slice(0, -7).trim())
    : '';
  const brushsetGroup = /\.brushset$/i.test(file.name)
    ? (valid[0]?.category?.trim() || file.name.slice(0, -9).trim())
    : '';
  const single = valid.length === 1;
  const selected = single && !viewGroup ? getBrushLibrary().brushes.find((brush) => brush.id === selectedId) : undefined;
  const singleGroup = viewGroup ?? (selected ? brushGroup(selected) : brushGroup({ ...valid[0], category: '' }));
  const brushes = valid.map((brush) => ({
    ...brush,
    id: newBrushId(),
    category: single ? singleGroup : abrGroup || bundleGroup || brushsetGroup || (viewGroup ?? brushGroup(brush)),
  }));
  if (!brushes.length) throw new Error('No brush tips');
  await updateBrushLibrary((state) => ({
    brushes: [...state.brushes, ...brushes],
    groups: Array.from(new Set([...state.groups, ...brushes.map(brushGroup)])),
  }));
  return brushes;
}

/** What the file pickers for brushes accept */
export const BRUSH_FILE_ACCEPT = '.abr,.sut,.sutg,.brush,.brushset,.kpp,.bundle,.gbr,.gih,.asbrush,.asbrushpack,.json,image/*';
