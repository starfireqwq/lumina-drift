import { createElement, type ReactNode } from 'react';
import {
  AlignCenter, Blend, Box, Clapperboard, ClockArrowUp, Compass, Film, FolderKanban, Grid3x3, Lamp, History, Image, Info, Keyboard, Layers, ListVideo, Paintbrush, Palette, PictureInPicture2,
  SlidersHorizontal, Sparkles, SwatchBook, Terminal, Users, type LucideIcon,
} from 'lucide-react';
import type { Translations as Translation } from '../../locales/types';
import type { PanelId } from './dockStore';

export const PANEL_ICON_COMPONENTS: Record<PanelId, LucideIcon> = {
  navigator: Compass,
  info: Info,
  color: Palette,
  subView: Image,
  mirrorView: PictureInPicture2,
  history: History,
  autoActions: ListVideo,
  brushToolset: Paintbrush,
  toolProps: SlidersHorizontal,
  layers: Layers,
  layerProps: SwatchBook,
  members: Users,
  oplog: Terminal,
  quickKeys: Keyboard,
  valuePicker: Blend,
  swatches: Grid3x3,
  colorHistory: ClockArrowUp,
  reference3d: Box,
  materials: FolderKanban,
  filters: Sparkles,
  align: AlignCenter,
  celStudio: Film,
  onion: Lamp,
  shots: Clapperboard,
};

export function renderPanelIcon(id: PanelId, className?: string): ReactNode {
  return createElement(PANEL_ICON_COMPONENTS[id], { className, 'aria-hidden': true, focusable: false });
}

export function getPanelDisplayTitle(id: PanelId, t: Translation): string {
  return t.dock.panelNames[id];
}
