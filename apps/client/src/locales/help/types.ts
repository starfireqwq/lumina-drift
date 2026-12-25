/** Help topics whose text is translated; the rest of the help list lives in components/help/helpContent.ts */
export const LOCALIZED_HELP_IDS = [
  'undo', 'canvas-snapshots',
  'brush-tip', 'foil-brush', 'foil-motion', 'camera-3d',
  'selection', 'quick-mask',
  'layer-props', 'file-objects',
  'anim-timeline-view', 'anim-tracks', 'anim-hold', 'anim-spacing', 'anim-multi-edit', 'anim-inbetween', 'anim-cel-color',
  'theme', 'swatches', 'popup-palette', 'gamepad', 'pen-buttons',
  'export', 'autosave', 'resize', 'performance', 'webApp',
] as const;

export type LocalizedHelpId = (typeof LOCALIZED_HELP_IDS)[number];

export interface HelpText {
  title: string;
  summary: string;
  steps: string[];
  /** Words people may search for, separated by spaces */
  keywords: string;
}

export type HelpTexts = Record<LocalizedHelpId, HelpText>;

export type HelpCategoryNames = Record<
  'start' | 'draw' | 'fill' | 'select' | 'layers' | 'vector' | 'text' |
  'anim' | 'collab' | 'touch' | 'ui' | 'files' | 'keys',
  string
>;

/** Words of the help window itself */
export interface HelpWindowText {
  title: string;
  search: string;
  searchPlaceholder: string;
  close: string;
  categories: string;
  /** {key} is the shortcut that opens help */
  openHint: string;
  notFound: string;
  shortcuts: string;
  customize: string;
  unset: string;
  groups: Record<'toolbox' | 'actions' | 'layers' | 'filters' | 'studio' | 'navigation' | 'voice', string>;
  suggestions: string[];
}
