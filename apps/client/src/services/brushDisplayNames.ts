import { DEFAULT_COMMUNITY_PRESETS, type AtelierBrushPreset } from '@atelier/shared';
import type { Translations } from '../locales';
import { previousBuiltInNames } from './brushLibrary';

export function brushDisplayName(brush: Pick<AtelierBrushPreset, 'id' | 'name'>, t: Translations): string {
  const builtin = DEFAULT_COMMUNITY_PRESETS.find(({ id }) => id === brush.id);
  if (builtin && (brush.name === builtin.name || brush.name === previousBuiltInNames.get(brush.id))) {
    return t.brushPreset.builtinNames[brush.id] ?? brush.name;
  }
  return brush.name;
}

export function brushDisplayDescription(brush: Pick<AtelierBrushPreset, 'id' | 'description'>, t: Translations): string {
  const builtin = DEFAULT_COMMUNITY_PRESETS.find(b => b.id === brush.id);
  return brush.id === 'preset_pixel_art_1px' && brush.description === builtin?.description
    ? t.brushPreset.pixelBrushDescription : brush.description ?? '';
}

export function brushGroupLabel(group: string, t: Translations): string {
  const groups = t.brushPreset.builtinGroups;
  return Object.prototype.hasOwnProperty.call(groups, group) ? groups[group] : group;
}
