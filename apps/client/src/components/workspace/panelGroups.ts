import type { PanelId } from './dockStore';

export const PANEL_GROUPS = [
  { id: 'drawing', panels: ['layers', 'layerProps', 'brushToolset', 'toolProps', 'history', 'autoActions'] },
  { id: 'color', panels: ['color', 'valuePicker', 'swatches', 'colorHistory', 'subView', 'mirrorView', 'navigator'] },
  { id: 'animation', panels: ['shots', 'onion', 'celStudio'] },
  { id: 'advanced', panels: ['reference3d', 'materials', 'filters', 'align', 'members', 'oplog', 'quickKeys', 'info'] },
] as const satisfies readonly { id: string; panels: readonly PanelId[] }[];

export function groupedPanelIds(): PanelId[] {
  return PANEL_GROUPS.flatMap<PanelId>(group => group.panels);
}
