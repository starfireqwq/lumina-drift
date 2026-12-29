import type { ToolPopoverMode } from './touchCanvasPrefs';

export type ToolPopoverToolTarget = 'brush' | 'eraser' | 'smudge' | 'bucket' | 'eyedropper' | 'lasso'
  | 'object_select' | 'transform' | 'vector_pen' | 'shape' | 'text' | 'ruler' | 'liquify' | 'hand';
export type ToolPopoverPanelTarget = 'layers' | 'color' | 'brushes' | 'reference3d' | 'toolPicker';
export type ToolPopoverTarget = ToolPopoverToolTarget | ToolPopoverPanelTarget;
export type ToolPopoverTabId = 'brushes' | 'subTools' | 'toolProps' | 'layers' | 'layerProps'
  | 'color' | 'swatches' | 'colorHistory' | 'reference3d' | 'toolPicker';

const panelTabs: Record<ToolPopoverPanelTarget, readonly ToolPopoverTabId[]> = {
  layers: ['layers', 'layerProps'],
  color: ['color', 'swatches', 'colorHistory'],
  brushes: ['subTools', 'brushes', 'toolProps'],
  reference3d: ['reference3d', 'layers'],
  toolPicker: ['toolPicker', 'toolProps'],
};

export function isToolPopoverPanelTarget(target: ToolPopoverTarget): target is ToolPopoverPanelTarget {
  return Object.prototype.hasOwnProperty.call(panelTabs, target);
}

export function getToolPopoverTabs(target: ToolPopoverTarget, hasMultipleSubTools: boolean): readonly ToolPopoverTabId[] {
  if (isToolPopoverPanelTarget(target)) return panelTabs[target];
  if (target === 'brush') return ['brushes', 'subTools', 'toolProps'];
  return hasMultipleSubTools ? ['subTools', 'toolProps'] : ['toolProps', 'subTools'];
}

export interface PopoverAnchorRect { left: number; right: number; top: number; bottom: number }
export interface PopoverBox {
  left: number; top: number; width: number; height: number;
  placement: 'above' | 'below' | 'left' | 'right';
  above: boolean;
}

export function placeAnchoredPopover(
  anchor: PopoverAnchorRect, vw: number, vh: number,
  { preferredWidth = 384, preferredHeight = 520, margin = 8, minTop }: {
    preferredWidth?: number; preferredHeight?: number; margin?: number; minTop?: number;
  } = {},
): PopoverBox {
  const m = Math.max(0, Math.min(margin, vw / 2, vh / 2));
  const topBound = Math.max(m, Math.min(vh - m, minTop ?? m));
  const maxWidth = Math.min(preferredWidth, vw - 2 * m);
  const maxHeight = Math.min(preferredHeight, Math.max(0, vh - topBound - m));
  const roomLeft = anchor.left - 2 * m;
  const roomRight = vw - anchor.right - 2 * m;
  const roomAbove = anchor.top - topBound - m;
  const roomBelow = vh - anchor.bottom - 2 * m;
  const horizontal = Math.max(roomLeft, roomRight);
  const vertical = Math.max(roomAbove, roomBelow);
  const edgeRow = anchor.top <= vh * 0.1 || anchor.bottom >= vh * 0.9;
  const sideBar = !edgeRow && (anchor.left <= vw * 0.22 || anchor.right >= vw * 0.78)
    && horizontal >= Math.min(280, vw - 2 * m);
  const centered = (center: number, size: number, limit: number, min = m) =>
    Math.max(min, Math.min(limit - m - size, center - size / 2));

  if (sideBar || (vertical < 220 && horizontal > 0)) {
    const leftSide = roomLeft > roomRight;
    const width = Math.min(maxWidth, horizontal);
    return {
      placement: leftSide ? 'left' : 'right', above: false, width, height: maxHeight,
      left: leftSide ? Math.min(vw - m, anchor.left - m) - width : Math.max(m, anchor.right + m),
      top: centered((anchor.top + anchor.bottom) / 2, maxHeight, vh, topBound),
    };
  }
  const above = roomAbove > roomBelow;
  const height = Math.min(maxHeight, Math.max(0, vertical));
  return {
    placement: above ? 'above' : 'below', above, width: maxWidth, height,
    left: centered((anchor.left + anchor.right) / 2, maxWidth, vw),
    top: vertical <= 0 ? topBound : above ? Math.min(vh - m, anchor.top - m) - height : Math.max(topBound, anchor.bottom + m),
  };
}

export type ToolTriggerDecision = 'select-tool' | 'open-popover' | 'close-popover' | 'open-fallback-panel' | 'noop';
interface Trigger { mode: ToolPopoverMode; kind: 'tool' | 'panel' }

export function resolveToolButtonClick({ mode, kind, isToolActive, isPopoverOpenForThis }: Trigger & {
  isToolActive?: boolean; isPopoverOpenForThis: boolean;
}): ToolTriggerDecision {
  if (mode !== 'click') return kind === 'tool' ? 'select-tool' : 'open-fallback-panel';
  if (isPopoverOpenForThis) return 'close-popover';
  return kind === 'panel' || isToolActive ? 'open-popover' : 'select-tool';
}

export function resolveToolButtonLongPress({ mode }: Trigger): 'open-popover' | 'noop' {
  return mode === 'off' ? 'noop' : 'open-popover';
}

export const LONG_PRESS_MOVE_TOLERANCE_PX = 8;
export function clampToolPopoverLongPressMs(ms = 380): number {
  return Number.isNaN(ms) ? 380 : Math.max(220, Math.min(800, ms));
}
