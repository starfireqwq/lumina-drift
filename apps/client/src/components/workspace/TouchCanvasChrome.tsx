import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eraser,
  FlipHorizontal2,
  Focus,
  Grid2x2,
  GripHorizontal,
  Keyboard,
  Move,
  Layers,
  Paintbrush,
  PanelsTopLeft,
  PenTool,
  Pipette,
  Redo2,
  SlidersHorizontal,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type { ToolType } from '@atelier/shared';
import { MAX_BRUSH_SIZE, findCategory, findSubTool, findSubToolForTool, getLocalizedCategoryLabel, getLocalizedSubTool } from './toolCatalog';
import type { SubToolDef, SubToolId, ToolCategoryId } from './toolCatalog';
import type { MobilePanelDef } from './DockSystem';
import { useI18n } from '../../context/I18nContext';
import { OverlayPresence } from '../OverlayPresence';
import { useAnchoredPopover } from '../../utils/popoverPosition';
import { popoverTargetForButton, useToolPopoverButtons, type ToolPopoverTriggers } from './AnchoredToolPopover';
import { startColorDrop, type ColorDropController, type ColorDropState } from './ColorDropController';
import { useColorDropSettings } from './colorDropSettings';
import { jellyTransform, startJelly, stepJelly } from './jellyDrop';
import { getSideCollapsed, getSidePosition, isAtEdge, SIDE_DOCK_INSET, setSideCollapsed, sideEdge, subscribeSidePosition, useShortLandscape, useSidePosition, type SideEdge } from './touchSidePosition';
import { shownTouchTools, useTouchToolOrder } from './touchToolOrder';
import { getSliderBookmarks, isSliderBookmarked, sizeToSliderPos as sizeToPos, sliderPosToSize as posToSize, sortedBookmarks, subscribeSliderBookmarks, toggleSliderBookmark } from './touchCanvasPrefs';

const DOCK_COLLAPSED_KEY = 'atelier_touch_dock_collapsed';

function readBool(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeBool(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // ignore
  }
}

interface FloatingTrackProps {
  label: string;
  side: 'left' | 'right';
  position: number;
  valueText: string;
  fill?: string;
  /** An opacity slider: the whole track shows this colour from clear to solid */
  trackColor?: string;
  /** Track length in px */
  length?: number;
  previewDiameter?: number;
  previewColor?: string;
  onChange: (pos: number) => void;
  onDragChange?: (dragging: boolean) => void;
  /** Pinned values (slider bookmarks): a tap on a notch jumps there */
  bookmarks?: Array<{ position: number; valueText: string; onJump: () => void }>;
  jumpLabel?: string;
}

const FloatingVerticalTrack: React.FC<FloatingTrackProps> = ({
  label,
  side,
  position,
  valueText,
  fill,
  trackColor,
  length = 96,
  previewDiameter,
  previewColor,
  onChange,
  onDragChange,
  bookmarks,
  jumpLabel,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromEvent = (e: React.PointerEvent) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    onChange(Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height)));
  };

  const bubbleSideClass = side === 'right' ? 'right-full mr-2.5' : 'left-full ml-2.5';
  const clampedDot = previewDiameter !== undefined ? Math.max(4, Math.min(44, Math.round(previewDiameter * 0.45))) : 0;

  return (
    <div className="relative flex flex-col items-center">
      {dragging && (
        <div
          aria-hidden="true"
          className={`atelier-popover pointer-events-none absolute top-1/2 -translate-y-1/2 flex flex-col items-center gap-1.5 whitespace-nowrap rounded-2xl px-2.5 py-2 text-[11px] font-semibold tabular-nums text-white shadow-2xl ${bubbleSideClass}`}
        >
          {previewDiameter !== undefined && (
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-black/25">
              <span
                className="rounded-full border border-white/75 shadow"
                style={{
                  width: `${clampedDot}px`,
                  height: `${clampedDot}px`,
                  backgroundColor: previewColor ?? '#ffffff',
                }}
              />
            </div>
          )}
          <span>{valueText}</span>
        </div>
      )}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position * 100)}
        aria-valuetext={valueText}
        title={`${label}: ${valueText}`}
        style={{ touchAction: 'none', height: length }}
        className="relative w-7 cursor-ns-resize overflow-hidden rounded-full border border-white/20 bg-neutral-950/60 shadow-inner outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        onPointerDown={(e) => {
          e.stopPropagation();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
          setDragging(true);
          onDragChange?.(true);
          updateFromEvent(e);
        }}
        onPointerMove={(e) => {
          if (dragging || (e.buttons & 1) !== 0 || e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            updateFromEvent(e);
          }
        }}
        onPointerUp={(e) => {
          try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
          setDragging(false);
          onDragChange?.(false);
        }}
        onPointerCancel={() => {
          setDragging(false);
          onDragChange?.(false);
        }}
      >
        <div
          className={`absolute inset-x-0 bottom-0 rounded-full ${trackColor ? 'atelier-opacity-track' : 'transition-[height] duration-75'}`}
          style={trackColor ? { height: '100%', ['--op-color' as string]: trackColor } : { height: `${position * 100}%`, background: fill }}
          {...(trackColor && { 'data-opacity-track': trackColor })}
        />
        <div
          data-slider-badge={trackColor ? 'O' : 'S'}
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 grid h-6 w-6 -translate-x-1/2 translate-y-1/2 place-items-center rounded-full border-2 border-white/80 bg-neutral-800/90 text-xs font-semibold text-white shadow"
          style={{ bottom: `clamp(12px, ${position * 100}%, 100% - 12px)` }}
        >{trackColor ? 'O' : 'S'}</div>
      </div>
      {bookmarks?.map((mark) => (
        // Siblings above the track (not children): a tap on a notch never starts a drag
        <button
          key={mark.valueText}
          type="button"
          data-slider-bookmark={mark.valueText}
          aria-label={`${jumpLabel ?? label} ${mark.valueText}`}
          title={`${jumpLabel ?? label} ${mark.valueText}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={mark.onJump}
          className="absolute left-1/2 z-10 flex h-3.5 w-8 -translate-x-1/2 translate-y-1/2 items-center justify-center"
          style={{ bottom: `${Math.max(4, Math.min(96, mark.position * 100))}%` }}
        >
          <span className="h-1 w-full rounded-full bg-amber-300 shadow ring-1 ring-black/40" />
        </button>
      ))}
    </div>
  );
};

export interface TouchSideIslandProps {
  side?: 'left' | 'right';
  /** Room other bars take at the top / bottom of the canvas */
  keepTop?: number;
  keepBottom?: number;
  compact?: boolean;
  size: number;
  opacity: number;
  color: string;
  currentTool: ToolType;
  canUndo: boolean;
  canRedo: boolean;
  stylusOnlyActive?: boolean;
  onSize: (size: number) => void;
  onOpacity: (opacity: number) => void;
  onSizeDrag: (dragging: boolean) => void;
  onToggleEyedropper: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

/**
 * Procraft-inspired floating side brush island for mobile/tablet non-desktop mode:
 * vertical brush size (with live preview dot), quick eyedropper, vertical opacity,
 * undo/redo, a grip that moves it anywhere on the canvas, and edge collapse toggle.
 * A canvas too low for one column shows the two tracks side by side.
 */
export const TouchSideIsland: React.FC<TouchSideIslandProps> = ({
  side = 'left',
  keepTop = 0,
  keepBottom = 0,
  compact = false,
  size,
  opacity,
  color,
  currentTool,
  canUndo,
  canRedo,
  stylusOnlyActive = false,
  onSize,
  onOpacity,
  onSizeDrag,
  onToggleEyedropper,
  onUndo,
  onRedo,
}) => {
  const { t } = useI18n();
  const collapsed = useSyncExternalStore(subscribeSidePosition, getSideCollapsed, getSideCollapsed);
  const bookmarkList = useSyncExternalStore(subscribeSliderBookmarks, getSliderBookmarks, getSliderBookmarks);
  const sizePinned = isSliderBookmarked('size', size, bookmarkList);
  const opacityPinned = isSliderBookmarked('opacity', opacity, bookmarkList);
  const sizeMarks = sortedBookmarks('size', bookmarkList).map((value) => ({
    position: sizeToPos(value), valueText: `${value} px`, onJump: () => onSize(value),
  }));
  const opacityMarks = sortedBookmarks('opacity', bookmarkList).map((value) => ({
    position: value, valueText: `${Math.round(value * 100)}%`, onJump: () => onOpacity(value),
  }));
  const pinClass = (pinned: boolean) =>
    `rounded-md px-1 text-[10px] font-mono tabular-nums transition ${
      pinned ? 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/60' : 'text-neutral-300 hover:bg-white/10'
    }`;

  const toggleCollapsed = () => setSideCollapsed(!collapsed);

  const { hostRef, place, edge, layout, grip, measured } = useSidePosition(side, { top: keepTop, bottom: keepBottom }, stylusOnlyActive ? 26 : 0, compact);
  const isRight = edge === 'right';
  const twoColumns = layout.columns === 2;
  const CollapseIcon = isRight
    ? (collapsed ? ChevronLeft : ChevronRight)
    : (collapsed ? ChevronRight : ChevronLeft);

  if (collapsed) {
    return (
      <div
        ref={hostRef}
        data-touch-island="side-collapsed"
        className={`pointer-events-auto absolute z-30 ${isRight ? 'right-0' : 'left-0'}`}
        style={{ top: place.top }}
      >
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={t.touchUi.expandSideControls}
          title={t.touchUi.expandSideControls}
          className={`atelier-popover flex h-14 w-6 items-center justify-center text-neutral-200 shadow-xl transition hover:text-white ${
            isRight ? 'rounded-l-xl border-r-0' : 'rounded-r-xl border-l-0'
          }`}
        >
          <CollapseIcon className="h-4 w-4" />
        </button>
      </div>
    );
  }

  const collapseButton = (
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-label={t.touchUi.collapseSideControls}
        title={t.touchUi.collapseSideControls}
        className="flex h-6 w-8 items-center justify-center rounded-lg text-neutral-400 transition hover:bg-white/10 hover:text-white"
      >
        <CollapseIcon className="h-3.5 w-3.5" />
      </button>
  );
  const stylusMark = stylusOnlyActive && (
        <span
          data-stylus-only-indicator="1"
          title={t.touchGestures.stylusOnlyActiveHint}
          className="flex h-5 w-7 items-center justify-center rounded-md bg-indigo-500/25 text-indigo-300 ring-1 ring-indigo-400/50"
        >
          <PenTool className="h-3 w-3" />
        </span>
  );
  // Tap the value to pin / unpin it as a bookmark notch on the track
  const sizeValue = (
      <button
        type="button"
        data-bookmark-toggle="size"
        aria-pressed={sizePinned}
        aria-label={`${sizePinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin} ${t.studio.brushSize} ${size} px`}
        title={sizePinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin}
        onClick={() => toggleSliderBookmark('size', size)}
        className={pinClass(sizePinned)}
      >
        {size}
      </button>
  );
  const sizeTrack = (
      <FloatingVerticalTrack
        label={t.studio.brushSize}
        side={edge}
        length={layout.track}
        position={sizeToPos(size)}
        valueText={`${size} px`}
        fill="linear-gradient(to top, rgba(99,102,241,0.5), rgba(129,140,248,0.95))"
        previewDiameter={size}
        previewColor={color}
        onChange={(pos) => onSize(posToSize(pos))}
        onDragChange={onSizeDrag}
        bookmarks={sizeMarks}
        jumpLabel={t.sliderBookmarks.jump}
      />
  );
  const eyedropperButton = (
      <button
        type="button"
        onClick={onToggleEyedropper}
        aria-label={t.tools.eyedropper}
        title={t.tools.eyedropper}
        aria-pressed={currentTool === 'eyedropper'}
        className={`flex h-8 w-8 items-center justify-center rounded-xl border transition ${
          currentTool === 'eyedropper'
            ? 'border-indigo-400 bg-indigo-500/30 text-white shadow-inner'
            : 'border-white/15 bg-white/10 text-neutral-200 hover:bg-white/15'
        }`}
      >
        <Pipette className="h-4 w-4" />
      </button>
  );
  const opacityTrack = (
      <FloatingVerticalTrack
        label={t.studio.opacity}
        side={edge}
        length={layout.track}
        position={opacity}
        valueText={`${Math.round(opacity * 100)}%`}
        trackColor={color}
        onChange={(pos) => onOpacity(Math.max(0.01, Math.min(1, Math.round(pos * 100) / 100)))}
        bookmarks={opacityMarks}
        jumpLabel={t.sliderBookmarks.jump}
      />
  );
  const opacityValue = (
      <button
        type="button"
        data-bookmark-toggle="opacity"
        aria-pressed={opacityPinned}
        aria-label={`${opacityPinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin} ${t.studio.opacity} ${Math.round(opacity * 100)}%`}
        title={opacityPinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin}
        onClick={() => toggleSliderBookmark('opacity', opacity)}
        className={pinClass(opacityPinned)}
      >
        {Math.round(opacity * 100)}%
      </button>
  );
  const undoButton = (
      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        aria-label={t.common.undo}
        title={t.common.undo}
        className="flex h-8 w-8 items-center justify-center rounded-xl text-neutral-200 transition hover:bg-white/10 disabled:opacity-35"
      >
        <Undo2 className="h-4 w-4" />
      </button>
  );
  const redoButton = (
      <button
        type="button"
        onClick={onRedo}
        disabled={!canRedo}
        aria-label={t.common.redo}
        title={t.common.redo}
        className="flex h-8 w-8 items-center justify-center rounded-xl text-neutral-200 transition hover:bg-white/10 disabled:opacity-35"
      >
        <Redo2 className="h-4 w-4" />
      </button>
  );

  return (
    <div
      ref={hostRef}
      data-touch-island="side"
      data-columns={layout.columns}
      className="atelier-popover pointer-events-auto absolute z-30 flex flex-col items-center gap-1.5 rounded-2xl px-1.5 py-2 shadow-2xl"
      style={{ left: place.left, top: place.top, touchAction: 'none', visibility: measured ? undefined : 'hidden' }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-side-grip=""
          aria-label={t.touchUi.moveSideIsland}
          title={t.touchUi.moveSideIsland}
          className="flex h-6 w-8 cursor-grab touch-none items-center justify-center rounded-md text-neutral-400 transition hover:bg-white/10 hover:text-white active:cursor-grabbing"
          {...grip}
        >
          <GripHorizontal className="h-3.5 w-3.5" />
        </button>
        {twoColumns && stylusMark}
      </div>
      {twoColumns ? (
        <>
          <div className="flex items-center gap-1.5">{collapseButton}{eyedropperButton}</div>
          <div className="flex gap-1.5">
            <div className="flex w-8 flex-col items-center gap-1">{sizeValue}{sizeTrack}</div>
            <div className="flex w-8 flex-col items-center gap-1">{opacityValue}{opacityTrack}</div>
          </div>
          {!compact && <div className="flex gap-1.5">{undoButton}{redoButton}</div>}
        </>
      ) : (
        <>
          {collapseButton}
          {stylusMark}
          {sizeValue}
          {sizeTrack}
          {eyedropperButton}
          {opacityTrack}
          {opacityValue}
          {!compact && <>
            <div className="my-0.5 h-px w-6 bg-white/15" />
            {undoButton}
            {redoButton}
          </>}
        </>
      )}
    </div>
  );
};

export interface TouchToolIslandProps extends ToolPopoverTriggers {
  /** 'top': a row of buttons for the bar above the canvas; 'bottom': the dock floating over the canvas */
  placement?: 'bottom' | 'top';
  /** The edge the size / opacity strip starts at */
  sliderSide?: SideEdge;
  /** A phone held sideways: shows or hides the bars above and below the canvas */
  barsShown?: boolean;
  onToggleBars?: () => void;
  isTablet: boolean;
  currentTool: ToolType;
  activeCategoryId?: ToolCategoryId;
  activeSubToolId?: SubToolId;
  onSelectCategory?: (categoryId: ToolCategoryId) => void;
  /** The brush button, pressed while a brush is already in hand */
  onPickBrush?: (anchor: HTMLElement) => void;
  /** The library brush in hand, shown in place of the plain tool name */
  brushName?: string;
  onSelectSubTool?: (subToolId: SubToolId) => void;
  color: string;
  activeSheet: MobilePanelDef['id'] | null;
  showMembers: boolean;
  onSelectTool: (tool: ToolType) => void;
  onOpenSheet: (id: MobilePanelDef['id']) => void;
  onOpenBrushToolset: () => void;
  onToggleMembers: () => void;
  /** Professional ↔ Simple Mode (v1.6.0 Phase 2.3) */
  onToggleSimpleMode?: () => void;
}

/** Which ends of a sideways-scrolling row hide more buttons ('', 'left', 'right' or 'both') */
function useCutEdges(ref: React.RefObject<HTMLElement | null>, enabled: boolean, buttons: number): string {
  const [cut, setCut] = useState('');
  useEffect(() => {
    const row = ref.current;
    if (!enabled || !row) return;
    const update = () => {
      const left = row.scrollLeft > 2;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 2;
      setCut(left && right ? 'both' : left ? 'left' : right ? 'right' : '');
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    for (const child of row.children) observer.observe(child); // the tool in hand shows its name and gets wider
    row.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      row.removeEventListener('scroll', update);
    };
  }, [ref, enabled, buttons]);
  return cut;
}

/** The sub tools of a category in the top row: opens under its button, closes on a choice or a touch elsewhere. */
const TouchSubToolMenu: React.FC<{
  rowRef: React.RefObject<HTMLElement | null>;
  categoryId: ToolCategoryId;
  activeId?: SubToolId;
  onSelect: (subTool: SubToolDef) => void;
  onClose: () => void;
}> = ({ rowRef, categoryId, activeId, onSelect, onClose }) => {
  const { t } = useI18n();
  const anchorRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    anchorRef.current = rowRef.current?.querySelector<HTMLElement>(`[data-touch-category="${categoryId}"]`) ?? null;
  }, [rowRef, categoryId]);
  const pos = useAnchoredPopover(true, anchorRef, menuRef, { align: 'left', gap: 8, margin: 8, fallbackWidth: 200 });
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      // The button itself closes the menu with its own tap
      if (!menuRef.current?.contains(target) && !anchorRef.current?.contains(target)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);
  return createPortal(
    <div ref={menuRef} data-touch-subtools role="group" aria-label={getLocalizedCategoryLabel(categoryId, t)}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
      className="atelier-popover atelier-menu-in fixed z-[70] flex flex-col gap-0.5 overflow-y-auto rounded-2xl p-1 shadow-2xl">
      {findCategory(categoryId)?.subTools.map((sub) => (
        <button key={sub.id} type="button" data-subtool-id={sub.id} aria-pressed={activeId === sub.id} onClick={() => onSelect(sub)}
          className="atelier-icon-btn min-h-10 shrink-0 !justify-start gap-2 !rounded-xl px-3 text-xs">
          <sub.icon className="h-4 w-4 shrink-0" />
          {getLocalizedSubTool(sub.id, t).label}
        </button>
      ))}
    </div>,
    document.body,
  );
};

/** The color ball: tap opens the color sheet, drag onto the canvas is ColorDrop. */
const colorBallPointerDown = (color: string) => (e: React.PointerEvent<HTMLElement>) => {
  e.stopPropagation(); // the dock's swipe-to-collapse must not see a ColorDrop drag
  startColorDrop(e.nativeEvent, color, { source: e.currentTarget });
};

/**
 * Procraft-inspired floating bottom tool island for phones & non-desktop touch tablets.
 * Keeps the canvas full-bleed while offering 1-tap primary tools, slide-out drawers,
 * swipe-down/up collapse-to-pill, safe-area inset support, and Lumina Drift glass styling.
 */
export const TouchToolIsland: React.FC<TouchToolIslandProps> = ({
  placement = 'bottom',
  sliderSide = 'left',
  barsShown = false,
  onToggleBars,
  isTablet,
  currentTool,
  activeCategoryId,
  activeSubToolId,
  onSelectCategory,
  onPickBrush,
  brushName,
  onSelectSubTool,
  color,
  activeSheet,
  showMembers,
  onSelectTool,
  onOpenSheet,
  onOpenBrushToolset,
  onToggleMembers,
  onToggleSimpleMode,
  ...popoverTriggers
}) => {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(() => readBool(DOCK_COLLAPSED_KEY));
  const { bindPopover, hint } = useToolPopoverButtons(popoverTriggers, onPickBrush);
  const [subToolDisclosure, setSubToolDisclosure] = useState<{ categoryId: ToolCategoryId; expanded: boolean }>();
  const swipeStartYRef = useRef<number | null>(null);
  const currentSubTool = (activeSubToolId ? findSubTool(activeSubToolId) : undefined) ?? findSubToolForTool(currentTool);
  const categoryId = activeCategoryId ?? currentSubTool?.categoryId;
  const category = categoryId ? findCategory(categoryId) : undefined;
  const currentName = currentSubTool && ((categoryId === 'paint' && brushName) || getLocalizedSubTool(currentSubTool.id, t).label);
  const onTop = placement === 'top';
  // In the top row the sub tools are a menu that opens on a tap, so nothing stays over the canvas
  const showSubTools = Boolean(category && category.subTools.length > 1 && (
    subToolDisclosure?.categoryId === category.id ? subToolDisclosure.expanded : !onTop && category.id !== 'paint'
  ));
  const closeSubTools = useCallback(() => setSubToolDisclosure(undefined), []);
  const toolOrder = useTouchToolOrder();
  const shownCategories = shownTouchTools(toolOrder, categoryId).flatMap((id) => findCategory(id) ?? []);
  const categoryRowRef = useRef<HTMLDivElement>(null);
  const cut = useCutEdges(categoryRowRef, onTop, shownCategories.length);
  useEffect(() => {
    if (onTop) categoryRowRef.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [onTop, categoryId, currentName]);

  const setCollapsedState = (next: boolean) => {
    setCollapsed(next);
    writeBool(DOCK_COLLAPSED_KEY, next);
  };
  const toggleCollapsed = () => setCollapsedState(!collapsed);

  const toolBtnClass = (active: boolean) =>
    `atelier-icon-btn ${onTop && isTablet ? 'h-9 w-9' : isTablet ? 'h-10 w-10' : 'h-9 w-8'} shrink-0 rounded-xl transition ${
      active
        ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/80'
        : 'text-neutral-200 hover:bg-white/10'
    }`;

  const toolPickerButton = (
    <button
      type="button"
      {...bindPopover('toolPicker', false, () => onOpenSheet('toolPicker'))}
      aria-label={t.navbar.tools}
      aria-haspopup="dialog"
      className={toolBtnClass(activeSheet === 'toolPicker')}
    >
      <Grid2x2 className={isTablet ? 'h-5 w-5' : 'h-4 w-4'} />
    </button>
  );
  const categoryButtons = shownCategories.map(({ id, icon, defaultSubToolId, subTools }) => {
    const active = id === categoryId;
    const hasSubTools = subTools.length > 1;
    const activeSubTool = active && currentSubTool?.categoryId === id ? currentSubTool : undefined;
    // Categories without a dedicated target use the current category's sub-tool panel.
    const target = popoverTargetForButton(activeSubTool?.tool ?? id) ?? 'brushes';
    const selectCategory = () => {
      if (onSelectCategory) onSelectCategory(id);
      else onSelectTool((activeSubTool ?? subTools.find(sub => sub.id === defaultSubToolId) ?? subTools[0]).tool);
    };
    const Icon = activeSubTool?.icon ?? icon;
    const categoryLabel = getLocalizedCategoryLabel(id, t);
    const subToolLabel = hasSubTools && activeSubTool
      ? (id === 'paint' && brushName) || getLocalizedSubTool(activeSubTool.id, t).label : undefined;
    const label = subToolLabel ? `${categoryLabel} · ${subToolLabel}` : categoryLabel;
    return (
      <button key={id} type="button" data-touch-category={id}
        aria-label={label} title={label} aria-pressed={active}
        aria-expanded={hasSubTools ? active && showSubTools : undefined}
        {...bindPopover(target, active, () => {
          if (hasSubTools) {
            setSubToolDisclosure({ categoryId: id, expanded: !active || !showSubTools });
            if (active) return;
          }
          if (id === 'eyedropper' && active) onSelectTool('brush');
          else selectCategory();
        }, undefined, selectCategory)}
        className={`relative ${toolBtnClass(active)} ${subToolLabel ? '!w-auto gap-1 px-2' : ''}`}>
        <Icon className="h-4 w-4 shrink-0" />
        {hint(target, true)}
        {subToolLabel && <span className="max-w-24 truncate text-xs">{subToolLabel}</span>}
      </button>
    );
  });
  const panelButtons = (
    <>
      <button
        type="button"
        data-color-drop-source="dock"
        {...bindPopover('color', false, () => onOpenSheet('color'), colorBallPointerDown(color))}
        aria-label="色彩"
        title={t.colorDrop.hint}
        style={{ touchAction: 'none' }}
        className={toolBtnClass(activeSheet === 'color')}
      >
        <span className={`${isTablet ? 'h-6 w-6' : 'h-5 w-5'} rounded-full border-2 border-white/85 shadow`} style={{ backgroundColor: color }} />
      </button>
      <button
        type="button"
        {...bindPopover('brushes', false, onOpenBrushToolset)}
        aria-label={t.brushPreset.toolset}
        className={toolBtnClass(activeSheet === 'brushToolset')}
      >
        <Paintbrush className={isTablet ? 'h-5 w-5' : 'h-4 w-4'} />
      </button>
      <button
        type="button"
        {...bindPopover('layers', false, () => onOpenSheet('layers'))}
        aria-label="圖層"
        className={toolBtnClass(activeSheet === 'layers')}
      >
        <Layers className={isTablet ? 'h-5 w-5' : 'h-4 w-4'} />
      </button>
    </>
  );
  const moreButtons = (
    <>
      {showMembers && (
        <button
          type="button"
          onClick={onToggleMembers}
          aria-label="成員"
          className={toolBtnClass(activeSheet === 'members')}
        >
          <Users className={isTablet ? 'h-5 w-5' : 'h-4 w-4'} />
        </button>
      )}
      <button
        type="button"
        onClick={() => onOpenSheet('quickKeys')}
        aria-label="快捷鍵面板"
        className={toolBtnClass(activeSheet === 'quickKeys')}
      >
        <Keyboard className={isTablet ? 'h-5 w-5' : 'h-4 w-4'} />
      </button>
    </>
  );
  const simpleButton = onToggleSimpleMode && (
    <button
      type="button"
      data-simple-mode-toggle="enter"
      onClick={onToggleSimpleMode}
      aria-label={t.simpleMode.enter}
      title={t.simpleMode.enter}
      className={toolBtnClass(false)}
    >
      <Focus className="h-4 w-4" />
    </button>
  );

  // On a low screen the strip fills the height at its edge, so the dock stands beside it
  const short = useShortLandscape();
  const sideX = useSyncExternalStore(subscribeSidePosition, () => getSidePosition().x, () => getSidePosition().x);
  const sideFolded = useSyncExternalStore(subscribeSidePosition, getSideCollapsed, getSideCollapsed);
  const inset = short && isAtEdge(sideX) ? (sideFolded ? 32 : SIDE_DOCK_INSET) : undefined;
  const dockBottomStyle: React.CSSProperties = {
    bottom: 'max(0.5rem, env(safe-area-inset-bottom, 0px))',
    [sideEdge(sideX, sliderSide) === 'right' ? 'paddingRight' : 'paddingLeft']: inset,
  };

  if (onTop) {
    return (
      <div data-workspace-entry="mobile-tools" data-touch-island="top" className="contents">
        {toolPickerButton}
        <div ref={categoryRowRef} data-cut={cut || undefined} className="touch-tool-row no-scrollbar flex min-w-0 touch-pan-x items-center gap-1 overflow-x-auto p-0.5">
          {categoryButtons}
        </div>
        <div className="touch-tool-sep mx-0.5 h-6 w-px shrink-0 bg-white/15" />
        {panelButtons}
        {moreButtons}
        {simpleButton}
        {showSubTools && category && (
          <TouchSubToolMenu key={category.id} rowRef={categoryRowRef} categoryId={category.id} activeId={currentSubTool?.id}
            onClose={closeSubTools}
            onSelect={(sub) => {
              closeSubTools();
              if (onSelectSubTool) onSelectSubTool(sub.id);
              else onSelectTool(sub.tool);
            }} />
        )}
      </div>
    );
  }

  if (collapsed) {
    return (
      <div
        data-workspace-entry="mobile-tools"
        data-touch-island="dock-collapsed"
        className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3"
        style={dockBottomStyle}
      >
        <div
          className="atelier-popover pointer-events-auto flex items-center gap-1.5 rounded-full px-2.5 py-1 shadow-2xl"
          onPointerDown={(e) => {
            e.stopPropagation();
            swipeStartYRef.current = e.clientY;
          }}
          onPointerUp={(e) => {
            if (swipeStartYRef.current !== null && swipeStartYRef.current - e.clientY > 28) {
              setCollapsedState(false);
            }
            swipeStartYRef.current = null;
          }}
          onPointerCancel={() => { swipeStartYRef.current = null; }}
        >
          <button
            type="button"
            {...bindPopover('toolPicker', false, () => onOpenSheet('toolPicker'))}
            aria-label={t.navbar.tools}
            aria-haspopup="dialog"
            className="atelier-icon-btn h-8 w-8 rounded-full"
          >
            <Grid2x2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            data-color-drop-source="dock-collapsed"
            {...bindPopover('color', false, () => onOpenSheet('color'), colorBallPointerDown(color))}
            aria-label="色彩"
            title={t.colorDrop.hint}
            style={{ touchAction: 'none' }}
            className="atelier-icon-btn h-8 w-8 rounded-full"
          >
            <span className="h-5 w-5 rounded-full border-2 border-white/85 shadow" style={{ backgroundColor: color }} />
          </button>
          {currentSubTool && (
            <button type="button" data-testid="dock-current-tool" onClick={toggleCollapsed} aria-label={`${currentName} · ${t.touchUi.expandToolIsland}`}
              className="atelier-icon-btn h-8 gap-1.5 !rounded-full bg-indigo-500/30 px-2.5 text-xs text-white ring-1 ring-indigo-400/80">
              <currentSubTool.icon className="h-4 w-4 shrink-0" />
              <span className="max-w-32 truncate">{currentName}</span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={t.touchUi.expandToolIsland}
            title={t.touchUi.expandToolIsland}
            className="atelier-icon-btn h-8 w-8 rounded-full text-neutral-300 hover:text-white"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-workspace-entry="mobile-tools"
      data-touch-island="dock"
      className="pointer-events-none absolute inset-x-0 z-30 flex flex-col items-center gap-1.5 px-2"
      style={dockBottomStyle}
    >
      {showSubTools && category && (
        <div key={category.id} data-touch-subtools role="group" aria-label={getLocalizedCategoryLabel(category.id, t)}
          onPointerDown={(e) => e.stopPropagation()}
          className="atelier-popover no-scrollbar pointer-events-auto flex max-w-full touch-pan-x gap-1 overflow-x-auto rounded-full p-1 shadow-2xl">
          {category.subTools.map((sub) => {
            const Icon = sub.icon;
            const { label } = getLocalizedSubTool(sub.id, t);
            return (
              <button key={sub.id} type="button" data-subtool-id={sub.id}
                aria-pressed={currentSubTool?.id === sub.id}
                onClick={() => {
                  if (onSelectSubTool) onSelectSubTool(sub.id);
                  else onSelectTool(sub.tool);
                }}
                className="atelier-icon-btn min-h-9 shrink-0 gap-1.5 !rounded-full px-2.5 text-xs">
                <Icon className="h-4 w-4" />
                {label}
              </button>
            );
          })}
        </div>
      )}
      <div
        className={`atelier-popover no-scrollbar pointer-events-auto flex max-w-full items-center overflow-x-auto rounded-2xl shadow-2xl ${
          isTablet ? 'gap-1 px-2 py-1.5' : 'gap-0.5 px-1.5 py-1.5'
        }`}
        onPointerDown={(e) => {
          e.stopPropagation();
          swipeStartYRef.current = e.clientY;
        }}
        onPointerUp={(e) => {
          if (swipeStartYRef.current !== null && e.clientY - swipeStartYRef.current > 36) {
            setCollapsedState(true);
          }
          swipeStartYRef.current = null;
        }}
        onPointerCancel={() => { swipeStartYRef.current = null; }}
      >
        {toolPickerButton}
        {onToggleBars && (
          <button
            type="button"
            data-landscape-bars={barsShown ? '1' : '0'}
            onClick={onToggleBars}
            aria-label={t.touchUi.landscapeBars}
            title={t.touchUi.landscapeBars}
            aria-pressed={barsShown}
            className={toolBtnClass(barsShown)}
          >
            <PanelsTopLeft className="h-4 w-4" />
          </button>
        )}

        {categoryButtons}

        <div className="mx-0.5 h-6 w-px shrink-0 bg-white/15" />

        {panelButtons}
        <button
          type="button"
          onClick={() => onOpenSheet('toolProps')}
          aria-label={t.toolOptions.title}
          className={toolBtnClass(activeSheet === 'toolProps')}
        >
          <SlidersHorizontal className="h-4 w-4" />
        </button>
        {moreButtons}

        <div className="mx-0.5 h-6 w-px shrink-0 bg-white/15" />

        {simpleButton}
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={t.touchUi.collapseToolIsland}
          title={t.touchUi.collapseToolIsland}
          className={`atelier-icon-btn h-9 ${isTablet ? 'w-8' : 'w-7'} shrink-0 rounded-xl text-neutral-400 hover:bg-white/10 hover:text-white`}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

/**
 * ColorDrop feedback: a color drop follows the finger; in threshold mode a bar at the top shows
 * the tolerance (0–100%) that sliding left / right changes. Purely visual (pointer-events: none).
 */
export const ColorDropOverlay: React.FC<{ controller: ColorDropController }> = ({ controller }) => {
  const { t } = useI18n();
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const fills = useSyncExternalStore(controller.subscribe, controller.getPendingFills, controller.getPendingFills);
  // The bar keeps its last values while it fades out after release.
  const lastThreshold = useRef<ColorDropState | null>(null);
  if (state.phase === 'threshold') lastThreshold.current = state;
  const shown = lastThreshold.current;
  const dragging = state.phase === 'dragging' || state.phase === 'threshold';
  const blobX = state.phase === 'threshold' ? state.dropX : state.x;
  const blobY = state.phase === 'threshold' ? state.dropY : state.y;
  return (
    <div className="pointer-events-none fixed inset-0 z-[90]" data-color-drop-overlay={state.phase} aria-hidden={!dragging}>
      <div className="absolute inset-x-0 flex justify-center px-3" style={{ top: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}>
      <OverlayPresence open={state.phase === 'threshold'} kind="popover">
        <div
          data-color-drop-threshold={shown?.thresholdPercent ?? 0}
          role="status"
          aria-live="polite"
          className="atelier-popover atelier-colordrop-bar w-[min(22rem,100%)] rounded-2xl px-3 py-2 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-white">
            <span className="min-w-0 break-words">{t.colorDrop.threshold}</span>
            <span className="shrink-0 tabular-nums">{shown?.thresholdPercent ?? 0}%</span>
          </div>
          <div className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-neutral-800">
            <div
              className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-75"
              style={{ width: `${shown?.thresholdPercent ?? 0}%`, background: `linear-gradient(90deg, rgba(255,255,255,0.35), ${shown?.color ?? '#fff'})` }}
            />
          </div>
          <p className="mt-1 text-[10px] leading-snug text-neutral-400">{t.colorDrop.slideHint}</p>
        </div>
      </OverlayPresence>
      </div>
      {dragging && (
        <JellyDropBlob controller={controller} phase={state.phase} color={state.color} x={blobX} y={blobY}
          dim={!(state.overCanvas || state.phase === 'threshold')} />
      )}
      {fills.map((f) => (
        <span key={f.id} data-color-drop-pending={f.id} className="atelier-colordrop-ripple absolute rounded-full"
          style={{ left: f.x, top: f.y, color: f.color }} />
      ))}
    </div>
  );
};

/**
 * The drop under the finger, moved and wobbled every frame without re-rendering React: it pops up
 * like jelly when the drag starts and stretches along the drag direction with the speed.
 */
const JellyDropBlob: React.FC<{ controller: ColorDropController; phase: ColorDropState['phase']; color: string; x: number; y: number; dim: boolean }> = ({
  controller, phase, color, x, y, dim,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const { jelly } = useColorDropSettings();
  const live = useRef({ x, y, threshold: phase === 'threshold' });
  live.current = { x, y, threshold: phase === 'threshold' };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const motion = () => jelly && document.documentElement.dataset.motion !== 'off';
    let s = motion() ? startJelly() : { ...startJelly(), scale: 1 };
    let last = performance.now();
    let lastX = live.current.x;
    let lastY = live.current.y;
    let raf = 0;
    const draw = () => {
      const st = controller.getState();
      const p = st.phase === 'idle' ? live.current : { x: st.phase === 'threshold' ? st.dropX : st.x, y: st.phase === 'threshold' ? st.dropY : st.y, threshold: st.phase === 'threshold' };
      live.current = p;
      if (!motion()) {
        el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${p.threshold ? 1.25 : 1})`;
        el.dataset.jellyStretch = '0';
        return;
      }
      el.style.transform = jellyTransform(p.x, p.y, s);
      el.dataset.jellyStretch = s.stretch.toFixed(3);
      el.dataset.jellyAngle = s.angle.toFixed(3);
      el.dataset.jellyScale = s.scale.toFixed(3);
    };
    let stableFrames = 0;
    const frame = (now: number) => {
      raf = 0;
      if (!motion()) {
        draw();
        return;
      }
      const p = live.current;
      const dt = (now - last) / 1000;
      last = now;
      const dx = p.x - lastX, dy = p.y - lastY;
      const targetScale = p.threshold ? 1.25 : 1;
      s = stepJelly(s, { dx, dy }, dt, targetScale);
      lastX = p.x;
      lastY = p.y;
      const settled = dx === 0 && dy === 0 && Math.abs(s.stretch) < 0.002 &&
        Math.abs(s.scale - targetScale) < 0.002 && Math.abs(s.scaleVel) < 0.01 && Math.abs(s.stretchVel) < 0.01;
      stableFrames = settled ? stableFrames + 1 : 0;
      if (stableFrames >= 2) {
        s = { ...startJelly(), angle: s.angle, scale: targetScale };
        draw();
        return;
      }
      draw();
      raf = requestAnimationFrame(frame);
    };
    const startLoop = () => {
      draw();
      if (!motion()) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        lastX = live.current.x;
        lastY = live.current.y;
        return;
      }
      if (raf) return;
      stableFrames = 0;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    startLoop();
    // Position changes arrive between frames too: keep the drop right under the finger
    const off = controller.subscribe(startLoop);
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [controller, jelly]);
  return (
    <div
      ref={ref}
      data-color-drop-blob={phase}
      className="atelier-colordrop-blob absolute left-0 top-0 h-9 w-9 rounded-full border-2 border-white shadow-xl"
      style={{ backgroundColor: color, opacity: dim ? 0.7 : 1 }}
    />
  );
};

export interface SimpleModePillProps {
  color: string;
  currentTool: ToolType;
  onSelectTool: (tool: ToolType) => void;
  onOpenColor: () => void;
  onExit: () => void;
}

/**
 * Simple Mode: everything but the side sliders folds away and this small pill keeps the color ball
 * (ColorDrop source), brush / eraser and the way back to the professional layout.
 */
export const SimpleModePill: React.FC<SimpleModePillProps> = ({ color, currentTool, onSelectTool, onOpenColor, onExit }) => {
  const { t } = useI18n();
  const btn = (active: boolean) =>
    `atelier-icon-btn h-9 w-9 shrink-0 rounded-full transition ${active ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/80' : 'text-neutral-200 hover:bg-white/10'}`;
  return (
    <div
      data-workspace-entry="simple-mode"
      data-touch-island="simple-pill"
      className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3"
      style={{ bottom: 'max(0.5rem, env(safe-area-inset-bottom, 0px))' }}
    >
      <div
        role="toolbar"
        aria-label={t.simpleMode.title}
        className="atelier-popover atelier-simple-pill pointer-events-auto flex items-center gap-1 rounded-full px-1.5 py-1 shadow-2xl"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          data-color-drop-source="simple"
          onClick={onOpenColor}
          onPointerDown={colorBallPointerDown(color)}
          aria-label="色彩"
          title={t.colorDrop.hint}
          style={{ touchAction: 'none' }}
          className={btn(false)}
        >
          <span className="h-6 w-6 rounded-full border-2 border-white/85 shadow" style={{ backgroundColor: color }} />
        </button>
        <button type="button" onClick={() => onSelectTool('brush')} aria-label={t.tools.brush} title={t.tools.brush}
          aria-pressed={currentTool === 'brush'} className={btn(currentTool === 'brush')}>
          <Paintbrush className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => onSelectTool('eraser')} aria-label={t.tools.eraser} title={t.tools.eraser}
          aria-pressed={currentTool === 'eraser'} className={btn(currentTool === 'eraser')}>
          <Eraser className="h-4 w-4" />
        </button>
        <div className="mx-0.5 h-5 w-px bg-white/15" />
        <button type="button" data-simple-mode-toggle="exit" onClick={onExit} aria-label={t.simpleMode.exit} title={t.simpleMode.exit}
          className={btn(false)}>
          <Focus className="h-4 w-4 text-indigo-300" />
        </button>
      </div>
    </div>
  );
};

interface TouchSelectionBarProps {
  onTransform: () => void;
  onInvert: () => void;
  onDelete: () => void;
  onDeselect: () => void;
}

/**
 * Touch layouts hide the desktop tool bar, so a live selection gets its own small bar at the top of
 * the canvas: transform, invert, delete and (most needed) deselect, each one tap away.
 */
export const TouchSelectionBar: React.FC<TouchSelectionBarProps> = ({ onTransform, onInvert, onDelete, onDeselect }) => {
  const { t } = useI18n();
  const btn = 'flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-neutral-100 transition hover:bg-neutral-800 active:bg-neutral-700';
  return (
    <div
      role="toolbar"
      aria-label={t.toolOptions.selectionActions}
      data-testid="touch-selection-bar"
      onPointerDown={(e) => e.stopPropagation()}
      className="atelier-popover atelier-menu-in pointer-events-auto absolute left-1/2 top-2 z-30 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-full p-1"
    >
      <button type="button" className={btn} onClick={onTransform}><Move className="h-3.5 w-3.5" />{t.toolOptions.selectionTransform}</button>
      <button type="button" className={btn} onClick={onInvert}><FlipHorizontal2 className="h-3.5 w-3.5" />{t.toolOptions.selectionInvert}</button>
      <button type="button" className={`${btn} hover:!bg-rose-600/40`} onClick={onDelete}><Eraser className="h-3.5 w-3.5" />{t.toolOptions.selectionDelete}</button>
      <button type="button" data-testid="touch-selection-deselect" onClick={onDeselect}
        className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-indigo-600 px-3 text-[11px] font-semibold text-white transition hover:bg-indigo-500">
        <X className="h-3.5 w-3.5" />{t.toolOptions.selectionClear}
      </button>
    </div>
  );
};
