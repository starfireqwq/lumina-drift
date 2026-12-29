import React, { useEffect, useRef, useState } from 'react';
import {
  Blend,
  Waves,
  Box,
  ImagePlus,
  ChevronDown,
  ChevronUp,
  Eraser,
  FlipHorizontal,
  GripHorizontal,
  Hand,
  Lasso,
  Layers,
  Maximize2,
  Minimize2,
  Monitor,
  Move,
  PenTool,
  Ruler,
  Film,
  PaintBucket,
  Paintbrush,
  Palette,
  Pipette,
  Plug,
  Redo2,
  Scan,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Type,
  Undo2,
} from 'lucide-react';
import type { ToolType } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { clampFloatingToolbarPosition } from '../../utils/floatingToolbar';
import { popoverTargetForButton, useToolPopoverButtons, type ToolPopoverTriggers } from './AnchoredToolPopover';
import { startColorDrop } from './ColorDropController';
import {
  visibleCapsuleItems,
  useWorkspaceModeState,
  workspaceModeActions,
  type QuickCapsuleActionId,
} from './workspaceModeStore';
import { DesktopMinimalCustomizer } from './WorkspaceModeSwitcher';

export interface QuickCapsuleHandlers {
  currentTool: ToolType;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  mirrorX?: boolean;
  onSelectTool: (tool: ToolType) => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenColor: () => void;
  onOpenLayers: () => void;
  onOpenBrushes: () => void;
  /** The brush button, pressed while a brush is already in hand */
  onPickBrush: (anchor: HTMLElement) => void;
  onToggleTimeline?: () => void;
  isTransformActive?: boolean;
  onToggle3D: () => void;
  onImportMedia?: () => void;
  onOpenMixPad: () => void;
  onOpenFilters: () => void;
  onToggleMirrorX: () => void;
  onFitView: () => void;
  onClearLayer: () => void;
  hasSelection?: boolean;
  onOpenPlugins: () => void;
  onToggleFullscreen: () => void;
}

export interface QuickCapsuleBarProps extends QuickCapsuleHandlers, ToolPopoverTriggers {
  variant: 'tablet' | 'desktop';
  isPhone?: boolean;
  onOpenSettings?: () => void;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}

const ACTION_ICONS: Record<QuickCapsuleActionId, React.ComponentType<{ className?: string }>> = {
  transform: Move,
  vector: PenTool,
  ruler: Ruler,
  timeline: Film,
  brush: Paintbrush,
  eraser: Eraser,
  lasso: Lasso,
  bucket: PaintBucket,
  eyedropper: Pipette,
  smudge: Blend,
  liquify: Waves,
  shape: Shapes,
  text: Type,
  hand: Hand,
  undo: Undo2,
  redo: Redo2,
  color: Palette,
  layers: Layers,
  brushes: Sparkles,
  reference3d: Box,
  importMedia: ImagePlus,
  mixPad: Palette,
  filters: SlidersHorizontal,
  mirrorX: FlipHorizontal,
  fitView: Scan,
  clearLayer: Eraser,
  edgeToEdge: Maximize2,
  plugins: Plug,
  fullscreen: Minimize2,
};

export const QuickCapsuleBar: React.FC<QuickCapsuleBarProps> = ({
  variant,
  onOpenSettings,
  isPhone = false,
  containerRef,
  currentTool,
  color,
  canUndo,
  canRedo,
  mirrorX,
  onSelectTool,
  onUndo,
  onRedo,
  onOpenColor,
  onOpenLayers,
  onOpenBrushes,
  onPickBrush,
  onToggleTimeline,
  isTransformActive,
  onToggle3D,
  onImportMedia,
  onOpenMixPad,
  onOpenFilters,
  onToggleMirrorX,
  onFitView,
  onClearLayer, hasSelection,
  onOpenPlugins,
  onToggleFullscreen,
  ...popoverTriggers
}) => {
  const { t } = useI18n();
  const { bindPopover, hint } = useToolPopoverButtons(popoverTriggers, onPickBrush);
  const wm = t.workspaceModes;
  const state = useWorkspaceModeState();
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragTilt, setDragTilt] = useState(0);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number; lastX: number } | null>(null);

  const isDesktop = variant === 'desktop';
  const capsuleCfg = state.desktopMinimal.capsule;
  const items = visibleCapsuleItems(isDesktop ? capsuleCfg.items : state.tabletCapsuleItems, isDesktop);
  const isVertical = isDesktop && capsuleCfg.orientation === 'vertical';
  const collapsed = isDesktop && capsuleCfg.collapsed;
  const dockEdge = isDesktop ? capsuleCfg.dockEdge : 'top';
  const floatPos = isDesktop && dockEdge === 'float' ? capsuleCfg.pos : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && customizerOpen) setCustomizerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [customizerOpen]);

  const isActionActive = (id: QuickCapsuleActionId): boolean => {
    if (id === 'transform') return currentTool === 'transform' || Boolean(isTransformActive);
    if (id === 'vector') return currentTool === 'vector_pen';
    if (id === 'ruler') return currentTool === 'ruler';
    if (id === 'brush') return currentTool === 'brush' || currentTool === 'pencil';
    if (id === 'eraser' || id === 'lasso' || id === 'bucket' || id === 'eyedropper' || id === 'smudge' || id === 'liquify' || id === 'shape' || id === 'text' || id === 'hand') {
      return currentTool === id;
    }
    if (id === 'mirrorX') return Boolean(mirrorX);
    if (id === 'edgeToEdge') return state.edgeToEdgeCanvas;
    return false;
  };

  const runAction = (id: QuickCapsuleActionId) => {
    switch (id) {
      case 'transform': onSelectTool('transform'); break;
      case 'vector': onSelectTool('vector_pen'); break;
      case 'ruler': onSelectTool('ruler'); break;
      case 'timeline': onToggleTimeline?.(); break;
      case 'brush':
      case 'eraser':
      case 'lasso':
      case 'bucket':
      case 'eyedropper':
      case 'smudge':
      case 'liquify':
      case 'shape':
      case 'text':
      case 'hand':
        onSelectTool(id);
        break;
      case 'undo':
        onUndo();
        break;
      case 'redo':
        onRedo();
        break;
      case 'color':
        onOpenColor();
        break;
      case 'layers':
        onOpenLayers();
        break;
      case 'brushes':
        onOpenBrushes();
        break;
      case 'reference3d':
        onToggle3D();
        break;
      case 'importMedia':
        onImportMedia?.();
        break;
      case 'mixPad':
        onOpenMixPad();
        break;
      case 'filters':
        onOpenFilters();
        break;
      case 'mirrorX':
        onToggleMirrorX();
        break;
      case 'fitView':
        onFitView();
        break;
      case 'clearLayer':
        onClearLayer();
        break;
      case 'edgeToEdge':
        workspaceModeActions.setEdgeToEdgeCanvas(!state.edgeToEdgeCanvas);
        break;
      case 'plugins':
        onOpenPlugins();
        break;
      case 'fullscreen':
        onToggleFullscreen();
        break;
    }
  };

  const onDragStart = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!isDesktop || e.button !== 0) return;
    e.stopPropagation();
    const box = capsuleRef.current?.getBoundingClientRect();
    const host = containerRef?.current?.getBoundingClientRect();
    if (!box || !host) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    dragRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - box.left,
      offsetY: e.clientY - box.top,
      lastX: e.clientX,
    };
    setDragging(true);
    setDragTilt(0);
  };

  const onDragMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const box = capsuleRef.current?.getBoundingClientRect();
    const host = containerRef?.current?.getBoundingClientRect();
    if (!box || !host) return;
    const vx = e.clientX - drag.lastX;
    drag.lastX = e.clientX;
    if (state.springMotion) {
      setDragTilt(Math.max(-3.2, Math.min(3.2, vx * 0.22)));
    }
    const clamped = clampFloatingToolbarPosition(
      e.clientX - host.left - drag.offsetX,
      e.clientY - host.top - drag.offsetY,
      box.width,
      box.height,
      host.width,
      host.height,
      10,
    );
    workspaceModeActions.setDesktopCapsule({ dockEdge: 'float', pos: clamped });
  };

  const onDragEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    setDragTilt(0);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  let positionClass = 'left-1/2 top-2.5 -translate-x-1/2';
  let inlineStyle: React.CSSProperties | undefined;
  if (isDesktop) {
    if (dockEdge === 'float' && floatPos) {
      positionClass = '';
      inlineStyle = {
        left: `${Math.round(floatPos.x)}px`,
        top: `${Math.round(floatPos.y)}px`,
        transform: dragging && state.springMotion ? `scale(1.035) rotate(${dragTilt.toFixed(2)}deg)` : undefined,
      };
    } else if (dockEdge === 'bottom') {
      positionClass = 'bottom-3 left-1/2 -translate-x-1/2';
    } else if (dockEdge === 'left') {
      positionClass = 'left-3 top-1/2 -translate-y-1/2';
    } else if (dockEdge === 'right') {
      positionClass = 'right-3 top-1/2 -translate-y-1/2';
    } else {
      positionClass = 'left-1/2 top-2.5 -translate-x-1/2';
    }
  } else {
    inlineStyle = { top: 'max(0.6rem, env(safe-area-inset-top, 0px))' };
  }

  return (
    <>
      <div
        ref={capsuleRef}
        data-testid={isDesktop ? 'desktop-minimal-capsule' : 'tablet-minimal-capsule'}
        data-quick-capsule={variant}
        data-capsule-orientation={isVertical ? 'vertical' : 'horizontal'}
        data-capsule-edge={dockEdge}
        data-dragging={dragging ? 'true' : 'false'}
        onPointerDown={(e) => e.stopPropagation()}
        style={inlineStyle}
        className={`atelier-popover atelier-frosted-capsule pointer-events-auto absolute z-30 flex max-w-[calc(100vw-20px)] items-center gap-1 !rounded-full border p-1.5 text-neutral-100 shadow-2xl ${
          isVertical ? 'flex-col max-h-[calc(100%-24px)]' : 'flex-row'
        } ${positionClass}`}
      >
        {isDesktop && (
          <button
            type="button"
            data-testid="capsule-drag-handle"
            title={wm.capsuleDragHint}
            aria-label={wm.capsuleDragHint}
            onPointerDown={onDragStart}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            style={{ touchAction: 'none' }}
            className="flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-800/70 hover:text-neutral-100 active:cursor-grabbing"
          >
            <GripHorizontal className="h-4 w-4" />
          </button>
        )}

        {!collapsed && (
          <div className={`no-scrollbar flex items-center gap-1 ${isVertical ? 'flex-col overflow-y-auto' : 'flex-row overflow-x-auto'}`}>
            {items.map((id) => {
              const label = id === 'clearLayer' && hasSelection ? t.layers.clearSelectionContent : wm.actions[id];
              const target = popoverTargetForButton(id);
              const Icon = ACTION_ICONS[id];
              const active = isActionActive(id);
              const disabled = (id === 'undo' && !canUndo) || (id === 'redo' && !canRedo);
              if (id === 'color') {
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid="capsule-action-color"
                    data-color-drop-source={variant}
                    {...bindPopover('color', false, onOpenColor, e => {
                      e.stopPropagation();
                      startColorDrop(e.nativeEvent, color, { source: e.currentTarget });
                    })}
                    title={wm.actions.color}
                    aria-label={wm.actions.color}
                    style={{ touchAction: 'none' }}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-neutral-800/70"
                  >
                    <span className="h-5 w-5 rounded-full border-2 border-neutral-100/85 shadow" style={{ backgroundColor: color }} />
                  </button>
                );
              }
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`capsule-action-${id}`}
                  disabled={disabled}
                  aria-pressed={active}
                  title={label}
                  aria-label={label}
                  {...bindPopover(target, active, () => runAction(id))}
                  className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition disabled:opacity-35 ${
                    active
                      ? 'bg-indigo-500/30 text-indigo-100 ring-1 ring-indigo-400/80'
                      : 'text-neutral-200 hover:bg-neutral-800/70'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden />
                  {id === 'clearLayer' && <span aria-hidden className="absolute bottom-1 right-1 text-[10px] text-sky-300">✦</span>}
                  {hint(target)}
                </button>
              );
            })}
          </div>
        )}

        <div className={isVertical ? 'my-0.5 h-px w-5 bg-neutral-700/80' : 'mx-0.5 h-5 w-px bg-neutral-700/80'} />

        <button
          type="button"
          data-testid="capsule-open-customizer"
          aria-pressed={customizerOpen}
          title={wm.capsuleCustomize}
          aria-label={wm.capsuleCustomize}
          onClick={() => setCustomizerOpen((v) => !v)}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition ${
            customizerOpen ? 'bg-indigo-500/30 text-indigo-100 ring-1 ring-indigo-400/80' : 'text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
        </button>

        {isDesktop && (
          <button
            type="button"
            data-testid="capsule-collapse-toggle"
            title={collapsed ? wm.capsuleExpand : wm.capsuleCollapse}
            aria-label={collapsed ? wm.capsuleExpand : wm.capsuleCollapse}
            onClick={() => workspaceModeActions.setDesktopCapsule({ collapsed: !collapsed })}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-neutral-300 hover:bg-neutral-800/70 hover:text-neutral-100"
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
        )}

        <button
          type="button"
          data-testid="workspace-mode-exit-minimal"
          title={wm.backToProfessional}
          aria-label={wm.backToProfessional}
          onClick={() => workspaceModeActions.setMode('professional')}
          className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-indigo-500/25 px-2.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/40"
        >
          <Monitor className="h-3.5 w-3.5" aria-hidden />
          {!isVertical && !collapsed && <span className="hidden sm:inline">{wm.modes.professional.short}</span>}
        </button>
      </div>

      {customizerOpen && (
        <DesktopMinimalCustomizer
          target={isDesktop ? 'desktop' : 'tablet'}
          isPhone={isPhone}
          onOpenSettings={onOpenSettings}
          onClose={() => setCustomizerOpen(false)}
        />
      )}
    </>
  );
};
