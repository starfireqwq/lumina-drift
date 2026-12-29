import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Box, Brush, Circle, Contrast, Droplets, Eraser, FlipHorizontal2, Grid2x2, GripHorizontal,
  Hand, ImagePlus, Lasso, Layers, Maximize2, PaintBucket, Paintbrush, PenTool, Pencil, Pipette, Redo2,
  Ruler, Settings, Shapes, Sparkles, Type, Undo2, X, Film, SlidersHorizontal, Ellipsis,
} from 'lucide-react';
import type { ToolType } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { popoverTargetForButton, useToolPopoverButtons, type ToolPopoverTriggers } from './AnchoredToolPopover';
import { startColorDrop } from './ColorDropController';
import { TouchToolStripSection } from './TouchToolStripSection';
import {
  edges, isHorizontalEdge, layoutTouchFloatingBars, snapFloatingBarEdgeFromPoint, updateTouchFloatingBar,
  type BarRect, type TouchFloatingBarConfig, type TouchFloatingBarItemId, type TouchFloatingEdge,
} from './touchFloatingBars';

const icons = {
  brush: Brush, smudge: Droplets, eraser: Eraser, color: Circle, bucket: PaintBucket,
  eyedropper: Pipette, lasso: Lasso, transform: Maximize2, vector: PenTool, shape: Shapes,
  text: Type, ruler: Ruler, hand: Hand, brushes: Paintbrush, toolPicker: Grid2x2, layers: Layers,
  undo: Undo2, redo: Redo2, mirrorX: FlipHorizontal2, grayscale: Contrast, timeline: Film,
  importMedia: ImagePlus, reference3d: Box, settings: Settings, simpleMode: Sparkles,
};
type Props = ToolPopoverTriggers & {
  header: HTMLDivElement | null;
  bars: TouchFloatingBarConfig[];
  simpleModeActive: boolean;
  currentTool: ToolType;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  keepTop: number;
  onClose: () => void;
  onSelectTool: (tool: ToolType) => void;
  onPickBrush: (anchor: HTMLElement) => void;
  actions: Record<'color' | 'brushes' | 'toolPicker' | 'layers' | 'undo' | 'redo' | 'mirrorX' |
    'grayscale' | 'timeline' | 'importMedia' | 'reference3d' | 'settings' | 'simpleMode', () => void>;
  onOpenOptions: () => void;
  barsShown?: boolean;
  onToggleBars?: () => void;
};
const glass = 'atelier-popover pointer-events-auto flex items-center rounded-2xl border border-white/10 shadow-xl backdrop-blur-xl';
const button = 'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-neutral-100 hover:bg-white/10 active:bg-white/15 disabled:opacity-35 aria-pressed:text-sky-400';

export function TouchFloatingBarsOverlay({
  header, bars, simpleModeActive, currentTool, color, canUndo, canRedo, keepTop, onClose, onSelectTool,
  onPickBrush, actions, onOpenOptions, onToggleBars, barsShown,
  ...popoverTriggers
}: Props) {
  const { bindPopover, hint } = useToolPopoverButtons(popoverTriggers, onPickBrush);
  const { t } = useI18n();
  const s = t.touchUi.floatingBars;
  const root = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const showMenus = barsShown ?? expanded;
  const [editor, edit] = useState<string>();
  const [guide, setGuide] = useState<TouchFloatingEdge>();
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  const [area, measure] = useState<{ width: number; height: number; slider?: BarRect }>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const host = root.current!;
    const slider = host.parentElement?.querySelector<HTMLElement>('[data-touch-island^="side"]');
    const read = () => {
      const box = host.getBoundingClientRect();
      const r = slider?.getBoundingClientRect();
      measure({ width: box.width, height: box.height, slider: r && {
        left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height,
      } });
    };
    read();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    resize?.observe(host);
    if (slider) resize?.observe(slider);
    const changes = new MutationObserver(read);
    if (slider) changes.observe(slider, { attributes: true, attributeFilter: ['style', 'class'] });
    window.addEventListener('resize', read);
    return () => {
      resize?.disconnect();
      changes.disconnect();
      window.removeEventListener('resize', read);
    };
  }, []);

  // The app shell already applies all four safe-area insets. Measure inside it.
  const insets = { top: keepTop + 8, left: 8, right: 8, bottom: 8 };
  const sizes = Object.fromEntries(bars.map(b => {
    const length = 70 + b.items.length * 36;
    return [b.id, isHorizontalEdge(b.edge) ? { width: length, height: 46 } : { width: 46, height: length }];
  }));
  const positions = layoutTouchFloatingBars(bars, area, insets, sizes, area.slider);
  const point = (e: React.PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    return snapFloatingBarEdgeFromPoint(e.clientX - r.left - 8, e.clientY - r.top - insets.top,
      { width: r.width - 16, height: r.height - insets.top - 8 });
  };
  const cancel = () => { drag.current = null; setGuide(undefined); };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 8) return;
    d.moved = true;
    setGuide(point(e).edge);
  };
  function invoke(item: TouchFloatingBarItemId) {
    switch (item) {
      case 'brush': return onSelectTool('brush');
      case 'vector': return onSelectTool('vector_pen');
      case 'smudge': case 'eraser': case 'bucket': case 'eyedropper': case 'lasso':
      case 'transform': case 'shape': case 'text': case 'ruler': case 'hand': return onSelectTool(item);
      default: return actions[item]();
    }
  }
  function control(item: TouchFloatingBarItemId) {
    const target = popoverTargetForButton(item);
    const active = currentTool === target || (target === 'brush' && currentTool === 'pencil');
    const Icon = item === 'simpleMode' && simpleModeActive ? X : icons[item];
    const label = item === 'simpleMode' ? (simpleModeActive ? t.simpleMode.exit : t.simpleMode.enter) : s[item];
    return <button type="button" key={item} title={label} aria-label={label} className={button}
      aria-pressed={active || undefined}
      disabled={(item === 'undo' && !canUndo) || (item === 'redo' && !canRedo)}
      style={item === 'color' ? { touchAction: 'none' } : undefined}
      {...bindPopover(target, active, () => invoke(item), item === 'color' ? e => {
        e.stopPropagation();
        startColorDrop(e.nativeEvent, color, { source: e.currentTarget });
      } : undefined)}>
      {item === 'color' ? <span className="h-6 w-6 rounded-full border-2 border-white/80 shadow" style={{ backgroundColor: color }} />
        : <Icon size={20} />}
      {hint(target)}
    </button>;
  }
  return <div ref={root} className="pointer-events-none absolute inset-0 z-30 text-neutral-100"
    onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
    {/* The canvas switcher is a sibling of the workspace in the app shell.
        Keep its close/save handlers and stored desktop placement intact. */}
    <style>{`
      ${!simpleModeActive && !showMenus ? `
        .atelier-app > header.atelier-chrome,
        .atelier-app > nav[data-canvas-tabs-placement] { display: none; }
      ` : ''}
      .atelier-app > nav[data-canvas-tabs-placement="bottom"] { order: -1; }
      .atelier-app [data-mobile-panel][data-drawer-mode="drawer"] > .atelier-popover {
        margin: 10px;
        border-radius: 18px;
        border: 1px solid rgb(255 255 255 / 12%);
        max-height: calc(100% - 20px);
        max-width: calc(100% - 20px);
      }
      .atelier-app [data-drawer-placement="bottom"][data-drawer-mode="drawer"] > .atelier-popover {
        max-height: min(78dvh, calc(100% - 20px));
      }
    `}</style>
    {header && createPortal(<div data-testid={simpleModeActive ? 'simple-mode-top-bar' : 'touch-mode-top-bar'}
      className="flex items-center justify-between gap-1 px-2 py-1">
      <button type="button" className={glass + ' h-10 w-10 justify-center'} onClick={onClose}
        aria-label={simpleModeActive ? t.simpleMode.exit : t.canvas.closeCanvas}><X size={21} /></button>
      <div className={glass + ' px-1 py-0.5'}>
        {control('undo')}{control('redo')}{control('layers')}
        {!simpleModeActive && showMenus && <button type="button" className={button} aria-label={t.toolOptions.title}
          onClick={onOpenOptions}><SlidersHorizontal size={18} /></button>}
        {simpleModeActive ? <button type="button" className={button} aria-label={s.edit} onClick={() => edit('simple')}>
          <Settings size={19} /></button> : control('settings')}
        {!simpleModeActive && <button type="button" className={button} aria-label={s.more} aria-expanded={showMenus}
          onClick={onToggleBars ?? (() => setExpanded(!expanded))}><Ellipsis size={19} /></button>}
      </div>
    </div>, header)}
    {bars.map(bar => {
      const rect = positions[bar.id];
      if (!rect) return null;
      const horizontal = isHorizontalEdge(bar.edge);
      const direction = horizontal ? ' flex-row' : ' flex-col';
      const { orientation, ...style } = rect;
      return <div key={bar.id} data-touch-floating-bar={bar.id} data-bar-edge={bar.edge}
        data-bar-orientation={orientation} className={glass + direction + ' absolute overflow-auto p-1 no-scrollbar'}
        style={{ ...style, overscrollBehavior: 'contain', touchAction: horizontal ? 'pan-x' : 'pan-y' }}>
        <button type="button" data-floating-bar-grip={bar.id} aria-label={s.move}
          className={button + ' cursor-grab touch-none ' + (horizontal ? '!w-6 rotate-90' : '!h-6')}
          onPointerDown={e => {
            if (drag.current || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: bar.id, pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
          }} onPointerMove={move} onPointerCancel={cancel} onLostPointerCapture={cancel}
          onPointerUp={e => {
            if (drag.current?.pointer !== e.pointerId) return;
            move(e);
            if (drag.current.moved) updateTouchFloatingBar(bar.id, { ...point(e), customEdge: true });
            cancel();
          }}><GripHorizontal size={16} /></button>
        {bar.items.map(control)}
        <button type="button" data-floating-bar-edit={bar.id} className={button} aria-label={s.edit}
          onClick={() => edit(bar.id)}><Pencil size={15} /></button>
      </div>;
    })}
    {guide && edges.map(edge => <div key={edge} data-floating-bar-snap-guide={edge}
      className={'pointer-events-none absolute rounded-2xl border ' + (guide === edge
        ? 'border-sky-200 bg-sky-400/30 shadow-lg' : 'border-sky-200/40 bg-sky-300/10')}
      style={isHorizontalEdge(edge) ? { left: 8, right: 8, height: 42, [edge]: insets[edge] }
        : { top: insets.top, bottom: 8, width: 42, [edge]: 8 }} />)}
    {editor && createPortal(
      <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/25"
        style={{ padding: 'max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left))' }}
        onPointerDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) edit(undefined); }}
        onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') edit(undefined); }}>
        <div role="dialog" aria-modal="true" aria-label={s.edit} data-testid="touch-floating-bar-editor"
          className="atelier-popover max-h-full w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl border border-white/15 px-3 pb-3 shadow-2xl">
          <div className="sticky top-0 z-10 flex items-center justify-between bg-neutral-900/90 px-2 text-sm text-white backdrop-blur">
            {s.edit}<button type="button" autoFocus className={button} aria-label={t.common.close}
              onClick={() => edit(undefined)}><X size={18} /></button>
          </div>
          <TouchToolStripSection initialId={editor} />
        </div>
      </div>, document.body)}
  </div>;
}
