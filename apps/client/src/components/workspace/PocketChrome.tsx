import React, { useRef, useState } from 'react';
import {
  Blend,
  Box,
  ImagePlus,
  ChevronDown,
  ChevronUp,
  Eraser,
  Hand,
  Lasso,
  Layers,
  MoreHorizontal,
  PaintBucket,
  Paintbrush,
  Palette,
  Pipette,
  Redo2,
  GripHorizontal,
  Sliders,
  Sparkles,
  Tablet,
  Undo2,
  Move,
  Settings,
  Shapes,
  Type,
  Waves,
  X,
} from 'lucide-react';
import type { ToolType } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { popoverTargetForButton, useToolPopoverButtons, type ToolPopoverTriggers } from './AnchoredToolPopover';
import { startColorDrop } from './ColorDropController';
import { useSidePosition } from './touchSidePosition';
import { sizeToSliderPos, sliderPosToSize } from './touchCanvasPrefs';
import { workspaceModeActions } from './workspaceModeStore';
import type { MobilePanelDef } from './DockSystem';

export interface PocketChromeProps extends ToolPopoverTriggers {
  currentTool: ToolType;
  color: string;
  size: number;
  opacity: number;
  layerCount: number;
  canUndo: boolean;
  canRedo: boolean;
  sliderSide: 'left' | 'right';
  onSelectTool: (tool: ToolType) => void;
  /** The brush button, pressed while a brush is already in hand */
  onPickBrush: (anchor: HTMLElement) => void;
  onSize: (size: number) => void;
  onOpacity: (opacity: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenSheet: (id: MobilePanelDef['id']) => void;
  onClearLayer?: () => void;
  hasSelection?: boolean;
  onImportMedia?: () => void;
  onOpenMixPad: () => void;
  /** This layout hides the top bar, which is where settings are otherwise opened */
  onOpenSettings?: () => void;
}

const POCKET_EXTRA_TOOLS: ReadonlyArray<{ id: ToolType; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'lasso', icon: Lasso },
  { id: 'bucket', icon: PaintBucket },
  { id: 'eyedropper', icon: Pipette },
  { id: 'smudge', icon: Blend },
  { id: 'liquify', icon: Waves },
  { id: 'transform', icon: Move },
  { id: 'shape', icon: Shapes },
  { id: 'text', icon: Type },
  { id: 'hand', icon: Hand },
];

export const PocketChrome: React.FC<PocketChromeProps> = ({
  currentTool,
  color,
  size,
  opacity,
  layerCount,
  onPickBrush,
  canUndo,
  canRedo,
  sliderSide,
  onSelectTool,
  onSize,
  onOpacity,
  onUndo,
  onRedo,
  onOpenSheet,
  onClearLayer, hasSelection,
  onImportMedia,
  onOpenMixPad,
  onOpenSettings,
  ...popoverTriggers
}) => {
  const { t } = useI18n();
  const { bindPopover, hint } = useToolPopoverButtons(popoverTriggers, onPickBrush);
  const wm = t.workspaceModes;
  const [collapsed, setCollapsed] = useState(false);
  const strip = useSidePosition(sliderSide, { bottom: 56 });
  const [moreOpen, setMoreOpen] = useState(false);

  const moreButton = useRef<HTMLButtonElement>(null);
  // The menu unmounts when a tool is chosen. Keep the anchor on the capsule.
  const { bindPopover: bindMore } = useToolPopoverButtons({
    ...popoverTriggers,
    onOpenToolPopover: popoverTriggers.onOpenToolPopover && ((target, anchor) => {
      setMoreOpen(false);
      popoverTriggers.onOpenToolPopover?.(target, moreButton.current ?? anchor);
    }),
  });
  const inBrush = currentTool === 'brush' || currentTool === 'pencil';
  const btn = (active: boolean) =>
    `relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
      active
        ? 'bg-indigo-500/30 text-indigo-100 ring-1 ring-indigo-400/80'
        : 'text-neutral-200 hover:bg-neutral-800/70 active:scale-95'
    }`;

  return (
    <>
      {/* Slim thumb-reachable side sliders on the preferred edge */}
      {!collapsed && (
        <div
          ref={strip.hostRef}
          data-testid="pocket-side-sliders"
          onPointerDown={(e) => e.stopPropagation()}
          style={{ left: strip.place.left, top: strip.place.top, visibility: strip.measured ? undefined : 'hidden' }}
          className="atelier-popover pointer-events-auto absolute z-30 flex flex-col items-center gap-2 rounded-full border px-1.5 py-1.5 shadow-xl"
        >
          <button type="button" data-side-grip="" aria-label={t.touchUi.moveSideIsland} title={t.touchUi.moveSideIsland}
            className="flex h-6 w-6 cursor-grab touch-none items-center justify-center rounded-full text-neutral-400 hover:bg-white/10 hover:text-white active:cursor-grabbing"
            {...strip.grip}>
            <GripHorizontal className="h-3.5 w-3.5" aria-hidden />
          </button>
          <div className="flex flex-col items-center gap-1">
            <span className="text-[9px] font-mono tabular-nums text-neutral-300">{Math.round(size)}</span>
            <input
              type="range"
              aria-label={t.studio.popupBrushSize}
              data-testid="pocket-size-slider"
              min={0}
              max={1}
              step={0.005}
              value={sizeToSliderPos(size)}
              aria-valuetext={`${Math.round(size)} px`}
              onChange={(e) => onSize(sliderPosToSize(Number(e.target.value)))}
              className="h-24 w-4 cursor-pointer accent-indigo-400"
              style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
            />
          </div>
          <div className="h-px w-4 bg-white/15" />
          <div className="flex flex-col items-center gap-1">
            <span className="text-[9px] font-mono tabular-nums text-neutral-300">{Math.round(opacity * 100)}</span>
            <input
              type="range"
              aria-label={t.toolOptions.opacity}
              data-testid="pocket-opacity-slider"
              min={1}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(e) => onOpacity(Number(e.target.value) / 100)}
              data-opacity-track={color}
              className="atelier-opacity-range h-20 w-5 cursor-pointer"
              style={{ writingMode: 'vertical-lr', direction: 'rtl', ['--op-color' as string]: color, ['--op-dir' as string]: 'top' }}
            />
          </div>
        </div>
      )}

      {/* Expandable quick popover above the bottom thumb dock */}
      {moreOpen && !collapsed && (
        <div
          data-testid="pocket-more-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{ bottom: 'calc(max(0.65rem, env(safe-area-inset-bottom, 0px)) + 3.8rem)' }}
          className="atelier-popover pointer-events-auto absolute left-1/2 z-30 flex max-h-[calc(100dvh-6rem)] overflow-y-auto w-[min(352px,calc(100vw-20px))] -translate-x-1/2 flex-col gap-2.5 rounded-2xl border p-3 text-xs text-neutral-100 shadow-2xl"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-neutral-300">{wm.pocketTools}</span>
            <span className="flex items-center gap-1">
              {onOpenSettings && (
                <button type="button" data-testid="pocket-open-settings" onClick={() => { onOpenSettings(); setMoreOpen(false); }}
                  className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-neutral-200 hover:bg-white/10">
                  <Settings className="h-3.5 w-3.5" aria-hidden />
                  {t.navbar.settings}
                </button>
              )}
              <button type="button" onClick={() => setMoreOpen(false)} aria-label={t.common.close} className="rounded-lg p-1 text-neutral-400 hover:bg-white/10">
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {POCKET_EXTRA_TOOLS.map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-testid={`pocket-tool-${id}`}
                aria-pressed={currentTool === id}
                {...bindMore(popoverTargetForButton(id), currentTool === id, () => {
                  onSelectTool(id);
                  setMoreOpen(false);
                })}
                className={`relative flex flex-col items-center gap-1 rounded-xl border py-2 text-[11px] ${
                  currentTool === id ? 'border-indigo-400/70 bg-indigo-500/25 text-white' : 'border-white/10 bg-white/[0.03] text-neutral-300'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {hint(popoverTargetForButton(id))}
                <span>{wm.actions[id as keyof typeof wm.actions] ?? (t.tools as Record<string, string>)[id]}</span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1.5 border-t border-white/10 pt-2">
            <button
              type="button"
              data-testid="pocket-open-brushes"
              {...bindMore('brushes', false, () => { onOpenSheet('brushToolset'); setMoreOpen(false); })}
              className="flex flex-col items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] py-2 text-[11px] text-neutral-200"
            >
              <Sparkles className="h-4 w-4 text-indigo-300" aria-hidden />
              <span>{wm.actions.brushes}</span>
            </button>
            <button
              type="button"
              data-testid="pocket-open-props"
              onClick={() => { onOpenSheet('toolProps'); setMoreOpen(false); }}
              className="flex flex-col items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] py-2 text-[11px] text-neutral-200"
            >
              <Sliders className="h-4 w-4 text-sky-300" aria-hidden />
              <span>{t.toolOptions.title}</span>
            </button>
            <button
              type="button"
              data-testid="pocket-open-3d"
              {...bindMore('reference3d', false, () => { onOpenSheet('reference3d'); setMoreOpen(false); })}
              className="flex flex-col items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] py-2 text-[11px] text-neutral-200"
            >
              <Box className="h-4 w-4 text-emerald-300" aria-hidden />
              <span>{wm.actions.reference3d}</span>
            </button>
            <button
              type="button"
              data-testid="pocket-open-mixpad"
              {...bindMore('color', false, () => { onOpenMixPad(); setMoreOpen(false); })}
              className="flex flex-col items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] py-2 text-[11px] text-neutral-200"
            >
              <Palette className="h-4 w-4 text-amber-300" aria-hidden />
              <span>{wm.actions.mixPad}</span>
            </button>
            {onClearLayer && (
              <button type="button" data-testid="pocket-clear-layer" onClick={() => { setMoreOpen(false); onClearLayer(); }}
                className="col-span-2 flex min-h-11 items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] text-xs text-neutral-200">
                <Eraser className="h-4 w-4 text-sky-300" aria-hidden />
                {hasSelection ? t.layers.clearSelectionContent : wm.actions.clearLayer}
              </button>
            )}
            {onImportMedia && (
              <button
                type="button"
                data-testid="pocket-import-media"
                onClick={() => { setMoreOpen(false); onImportMedia(); }}
                className="col-span-2 flex items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] py-2 text-[11px] text-neutral-200"
              >
                <ImagePlus className="h-4 w-4 text-sky-300" aria-hidden />
                <span>{wm.actions.importMedia}</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 border-t border-white/10 pt-2">
            <button
              type="button"
              data-testid="pocket-switch-tablet"
              onClick={() => { workspaceModeActions.setMode('tablet-minimal'); setMoreOpen(false); }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 py-1.5 text-[11px] font-medium text-neutral-200 hover:bg-white/10"
            >
              <Tablet className="h-3.5 w-3.5" aria-hidden />
              {wm.modes.tabletMinimal.short}
            </button>
            <button
              type="button"
              data-testid="pocket-switch-classic"
              onClick={() => { workspaceModeActions.setMode('professional'); setMoreOpen(false); }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600/80 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500"
            >
              {wm.backToClassicMobile}
            </button>
          </div>
        </div>
      )}

      {/* Thumb-zone bottom collapsible capsule */}
      <div
        data-testid="pocket-chrome-bar"
        className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-2"
        style={{ bottom: 'max(0.65rem, env(safe-area-inset-bottom, 0px))' }}
      >
        <div
          role="toolbar"
          aria-label={wm.modes.pocket.name}
          onPointerDown={(e) => e.stopPropagation()}
          className="atelier-popover atelier-frosted-capsule pointer-events-auto flex max-w-full items-center gap-1 !rounded-full border p-1 shadow-2xl"
        >
          {collapsed ? (
            <button
              type="button"
              data-testid="pocket-collapse-toggle"
              onClick={() => setCollapsed(false)}
              aria-label={wm.capsuleExpand}
              className="flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-neutral-100 hover:bg-white/10"
            >
              <span className="h-4 w-4 rounded-full border border-white/80" style={{ backgroundColor: color }} />
              <span>{wm.modes.pocket.short}</span>
              <ChevronUp className="h-3.5 w-3.5 text-indigo-300" />
            </button>
          ) : (
            <>
              <button
                type="button"
                data-testid="pocket-color-ball"
                data-color-drop-source="pocket"
                {...bindPopover('color', false, () => onOpenSheet('color'), e => {
                  e.stopPropagation();
                  startColorDrop(e.nativeEvent, color, { source: e.currentTarget });
                })}
                aria-label={wm.actions.color}
                style={{ touchAction: 'none' }}
                className={btn(false)}
              >
                <span className="h-6 w-6 rounded-full border-2 border-white/85 shadow" style={{ backgroundColor: color }} />
              </button>
              <button type="button" data-testid="pocket-brush" {...bindPopover('brush', inBrush, () => onSelectTool('brush'))} aria-pressed={inBrush} aria-haspopup="dialog" aria-label={wm.actions.brush} className={btn(inBrush)}>
                <Paintbrush className="h-4 w-4" />
                {hint('brush')}
              </button>
              <button type="button" data-testid="pocket-eraser" {...bindPopover('eraser', currentTool === 'eraser', () => onSelectTool('eraser'))} aria-pressed={currentTool === 'eraser'} aria-label={wm.actions.eraser} className={btn(currentTool === 'eraser')}>
                <Eraser className="h-4 w-4" />
                {hint('eraser')}
              </button>
              <button type="button" data-testid="pocket-undo" disabled={!canUndo} onClick={onUndo} aria-label={wm.actions.undo} className={`${btn(false)} disabled:opacity-35`}>
                <Undo2 className="h-4 w-4" />
              </button>
              <button type="button" data-testid="pocket-redo" disabled={!canRedo} onClick={onRedo} aria-label={wm.actions.redo} className={`${btn(false)} disabled:opacity-35`}>
                <Redo2 className="h-4 w-4" />
              </button>
              <button type="button" data-testid="pocket-layers" {...bindPopover('layers', false, () => onOpenSheet('layers'))} aria-label={wm.actions.layers} className={btn(false)}>
                <Layers className="h-4 w-4" />
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-indigo-500 px-1 text-[9px] font-bold text-white">
                  {layerCount}
                </span>
              </button>
              <button type="button" ref={moreButton} data-testid="pocket-more-btn" aria-pressed={moreOpen} onClick={() => {
                popoverTriggers.onCloseToolPopover?.();
                setMoreOpen(v => !v);
              }} aria-label={wm.pocketMore} className={btn(moreOpen)}>
                <MoreHorizontal className="h-4 w-4" />
              </button>
              <button type="button" data-testid="pocket-collapse-toggle" onClick={() => { setMoreOpen(false); setCollapsed(true); }} aria-label={wm.capsuleCollapse} className="flex h-9 w-8 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-white/10 hover:text-white">
                <ChevronDown className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
};
