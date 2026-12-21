import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical, Pin } from 'lucide-react';
import { MAX_BRUSH_SIZE } from './toolCatalog';
import { NumberBox } from './ToolOptionsBar';
import { startDrag } from './DockSystem';
import { dockActions, SLIDERS_WIDTH_MAX, SLIDERS_WIDTH_MIN, type SlidersDock } from './dockStore';
import { SLIDERS_DOCK_OPTIONS, slidersDockKey, useBrushSlidersDock } from './useBrushSlidersDock';
import { useWorkspaceModeState, workspaceModeActions } from './workspaceModeStore';
import { clampFloatingToolbarPosition } from '../../utils/floatingToolbar';
import { useWheelStep } from '../../hooks/useWheelStep';
import { useUiScale } from '../../theme/uiScale';
import { useI18n } from '../../context/I18nContext';
import {
  getSliderBookmarks,
  isSliderBookmarked,
  sortedBookmarks,
  subscribeSliderBookmarks,
  toggleSliderBookmark,
  type SliderBookmarkKind,
  sizeToSliderPos as sizeToPos,
  sliderPosToSize as posToSize,
} from './touchCanvasPrefs';

interface SliderBookmarkMark {
  position: number;
  valueText: string;
  onJump: () => void;
}

type SliderOrientation = 'vertical' | 'horizontal';

interface BrushSliderProps {
  label: string;
  orientation: SliderOrientation;
  /** 0 (bottom or left) … 1 (top or right) */
  position: number;
  valueText: string;
  /** The number by the track: tap it to type an exact value */
  exact: { value: number; min: number; max: number; onCommit: (n: number) => void; wheelStep?: (value: number) => number };
  onChange: (position: number) => void;
  onDragChange?: (dragging: boolean) => void;
  fill?: string;
  /** An opacity slider: the whole track shows this colour from clear to solid */
  trackColor?: string;
  wide?: boolean;
  children?: React.ReactNode;
  /** Slider bookmarks (v1.6.0 Phase 2.3): notches beside the track and a pin toggle */
  bookmark?: { kind: SliderBookmarkKind; marks: SliderBookmarkMark[]; pinned: boolean; onToggle: () => void };
}

/** Pinned values of one slider, as notches / chips, plus whether the current value is pinned. */
function useSliderBookmarks(kind: SliderBookmarkKind, value: number, toPosition: (value: number) => number,
  format: (value: number) => string, onJump: (value: number) => void) {
  const list = useSyncExternalStore(subscribeSliderBookmarks, getSliderBookmarks, getSliderBookmarks);
  return {
    kind,
    pinned: isSliderBookmarked(kind, value, list),
    marks: sortedBookmarks(kind, list).map((v) => ({ position: toPosition(v), valueText: format(v), onJump: () => onJump(v) })),
    onToggle: () => { toggleSliderBookmark(kind, value); },
  };
}

/** A slider made for pens and fingers: drag anywhere on the track, arrow keys or mouse wheel step it */
const BrushSlider: React.FC<BrushSliderProps> = ({ label, orientation, position, valueText, exact, onChange, onDragChange, fill, trackColor, wide, children, bookmark }) => {
  const { t } = useI18n();
  const horizontal = orientation === 'horizontal';
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  useWheelStep(wrapRef, (steps) => {
    const unit = exact.wheelStep ? exact.wheelStep(exact.value) : 1;
    const next = Math.max(exact.min, Math.min(exact.max, exact.value + steps * unit));
    if (next !== exact.value) exact.onCommit(next);
  });
  const fromEvent = (e: React.PointerEvent) => {
    const r = trackRef.current!.getBoundingClientRect();
    if (horizontal && r.width <= 0) return;
    onChange(clamp(horizontal ? (e.clientX - r.left) / r.width : 1 - (e.clientY - r.top) / r.height));
  };
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return (
    <div ref={wrapRef} className={`flex min-h-0 flex-1 items-center gap-1 px-1 ${horizontal
      ? 'min-w-0 [&>label]:h-full [&>label>input]:max-h-full'
      : 'flex-col py-1'}`}>
      <NumberBox label={`${label}（輸入數值）`} value={exact.value} min={exact.min} max={exact.max} onCommit={exact.onCommit}
        width={`!h-5 !px-0.5 text-[10px] ${horizontal ? 'w-9' : 'w-full max-w-[60px]'}`} />
      {children}
      {bookmark && (
        <button
          type="button"
          data-bookmark-toggle={bookmark.kind}
          aria-pressed={bookmark.pinned}
          aria-label={`${bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin} ${label} ${valueText}`}
          title={bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin}
          onClick={bookmark.onToggle}
          className={`flex h-5 w-6 items-center justify-center rounded-md transition ${horizontal ? 'max-h-full shrink-0' : ''} ${
            bookmark.pinned ? 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/60' : 'text-neutral-500 hover:bg-white/10 hover:text-neutral-200'
          }`}
        >
          <Pin className="h-3 w-3" />
        </button>
      )}
      <div className={`relative flex flex-1 ${horizontal
        ? 'h-full max-h-8 min-w-0 items-end pb-1'
        : 'min-h-[60px] w-full flex-col items-center'}`}>
      {bookmark?.marks.map((mark) => (
        <button
          key={mark.valueText}
          type="button"
          data-slider-bookmark={mark.valueText}
          aria-label={`${t.sliderBookmarks.jump} ${mark.valueText}`}
          title={`${t.sliderBookmarks.jump} ${mark.valueText}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={mark.onJump}
          className={`absolute z-10 flex -translate-x-1/2 items-center justify-center ${horizontal
            ? 'top-0 h-2.5 max-h-[40%] w-3'
            : 'left-1/2 h-3.5 w-[calc(100%-4px)] max-w-9 translate-y-1/2'}`}
          style={{ [horizontal ? 'left' : 'bottom']: `${Math.max(3, Math.min(97, mark.position * 100))}%` }}
        >
          <span className={`rounded-full bg-amber-300 shadow ring-1 ring-black/40 ${horizontal ? 'h-1.5 w-1' : 'h-1 w-full'}`} />
        </button>
      ))}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation={orientation}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position * 100)}
        aria-valuetext={valueText}
        title={label}
        style={{ touchAction: 'none' }}
        className={`relative rounded-full border border-neutral-700 bg-neutral-900 outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${horizontal
          ? 'h-[45%] w-full cursor-ew-resize'
          : `min-h-[60px] flex-1 cursor-ns-resize ${wide ? 'w-7' : 'w-6'}`}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
          onDragChange?.(true);
          fromEvent(e);
        }}
        onPointerMove={(e) => { if (e.buttons & 1 || e.currentTarget.hasPointerCapture?.(e.pointerId)) fromEvent(e); }}
        onPointerUp={(e) => { try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* not captured */ } onDragChange?.(false); }}
        onPointerCancel={() => onDragChange?.(false)}
        onKeyDown={(e) => {
          const increase = e.key === 'ArrowUp' || (horizontal && e.key === 'ArrowRight');
          const decrease = e.key === 'ArrowDown' || (horizontal && e.key === 'ArrowLeft');
          const step = increase ? 0.02 : decrease ? -0.02 : e.key === 'PageUp' ? 0.1 : e.key === 'PageDown' ? -0.1 : 0;
          if (step) {
            e.preventDefault();
            onChange(clamp(position + step));
          } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            onChange(e.key === 'End' ? 1 : 0);
          }
        }}
      >
        <div className={`absolute rounded-full ${horizontal ? 'inset-y-0 left-0' : 'inset-x-0 bottom-0'} ${trackColor ? 'atelier-opacity-track' : ''}`}
          {...(trackColor && { 'data-opacity-track': trackColor })}
          style={trackColor
            ? { [horizontal ? 'width' : 'height']: '100%', ['--op-color' as string]: trackColor, ['--op-dir' as string]: horizontal ? 'right' : 'top' }
            : { [horizontal ? 'width' : 'height']: `${position * 100}%`, background: fill }} />
        <div className={`absolute -translate-x-1/2 rounded-full border border-white bg-neutral-200 shadow ${horizontal
          ? 'top-1/2 h-[calc(100%+4px)] w-3 -translate-y-1/2'
          : 'left-1/2 h-3 w-[calc(100%+4px)] translate-y-1/2'}`}
          style={{ [horizontal ? 'left' : 'bottom']: `${position * 100}%` }} />
      </div>
      </div>
    </div>
  );
};

/** Mobile sheet: pinned values as chips under a slider, plus the pin toggle for the current value. */
function BookmarkChips({ bookmark, label, valueText }: {
  bookmark: ReturnType<typeof useSliderBookmarks>;
  label: string;
  valueText: string;
}) {
  const { t } = useI18n();
  return (
    <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-1 pb-2" data-bookmark-chips={bookmark.kind}>
      <button
        type="button"
        data-bookmark-toggle={bookmark.kind}
        aria-pressed={bookmark.pinned}
        aria-label={`${bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin} ${label} ${valueText}`}
        onClick={bookmark.onToggle}
        className={`flex h-7 items-center gap-1 rounded-full px-2 text-[11px] transition ${
          bookmark.pinned ? 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/60' : 'border border-neutral-700 text-neutral-300 hover:bg-white/10'
        }`}
      >
        <Pin className="h-3 w-3 shrink-0" />
        <span className="min-w-0 break-words">{bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin}</span>
      </button>
      {bookmark.marks.map((mark) => (
        <button
          key={mark.valueText}
          type="button"
          data-slider-bookmark={mark.valueText}
          aria-label={`${t.sliderBookmarks.jump} ${mark.valueText}`}
          onClick={mark.onJump}
          className="h-7 rounded-full bg-amber-300/15 px-2.5 text-[11px] font-medium tabular-nums text-amber-100 ring-1 ring-amber-300/40 transition hover:bg-amber-300/25"
        >
          {mark.valueText}
        </button>
      ))}
    </div>
  );
}

interface BrushSideSlidersProps {
  size: number;
  onSize: (size: number) => void;
  opacity: number;
  onOpacity: (opacity: number) => void;
  color: string;
  /** While the size is dragged the canvas shows the real on-screen size */
  onSizeDrag: (dragging: boolean) => void;
  /** While opacity is dragged the canvas shows the central preview ring HUD */
  onOpacityDrag?: (dragging: boolean) => void;
  orientation: SliderOrientation;
  dock: SlidersDock;
  width?: number;
  onResizeWidth?: (width: number) => void;
}

export function MobileBrushSliders({ size, onSize, opacity, onOpacity, color, onSizeDrag, onOpacityDrag }: Pick<
  BrushSideSlidersProps, 'size' | 'onSize' | 'opacity' | 'onOpacity' | 'color' | 'onSizeDrag' | 'onOpacityDrag'
>) {
  const { t } = useI18n();
  const percent = Math.round(opacity * 100);
  const sizeBookmarks = useSliderBookmarks('size', size, sizeToPos, (v) => `${v} px`, onSize);
  const opacityBookmarks = useSliderBookmarks('opacity', opacity, (v) => v, (v) => `${Math.round(v * 100)}%`, onOpacity);
  return (
    <div data-mobile-brush-sliders="" className="grid min-w-0 gap-2 pb-2 landscape:grid-cols-2">
      <label className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-2 rounded-lg border border-neutral-700 px-3 pt-2 text-xs">
        <span className="min-w-0 break-words">{t.studio.brushSize}</span>
        <output className="tabular-nums">{size} px</output>
        <input type="range" aria-label={t.studio.brushSize} min={0} max={1000}
          value={Math.round(sizeToPos(size) * 1000)} aria-valuetext={`${size} px`}
          className="col-span-2 h-9 w-full min-w-0 touch-none accent-indigo-400"
          onChange={(e) => onSize(posToSize(e.currentTarget.valueAsNumber / 1000))}
          onKeyDown={(e) => {
            const change = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1
              : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
            if (!change) return;
            e.preventDefault();
            e.stopPropagation();
            onSize(Math.max(1, Math.min(MAX_BRUSH_SIZE, size + change)));
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            onSizeDrag(true);
          }}
          onPointerUp={() => onSizeDrag(false)} onPointerCancel={() => onSizeDrag(false)}
          onLostPointerCapture={() => onSizeDrag(false)}
          onBlur={() => onSizeDrag(false)} />
        <BookmarkChips bookmark={sizeBookmarks} label={t.studio.brushSize} valueText={`${size} px`} />
      </label>
      <label className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-2 rounded-lg border border-neutral-700 px-3 pt-2 text-xs">
        <span className="min-w-0 break-words">{t.studio.opacity}</span>
        <output className="tabular-nums">{percent}%</output>
        <input type="range" aria-label={t.studio.opacity} min={1} max={100} value={percent} data-opacity-track={color}
          className="atelier-opacity-range col-span-2 h-9 w-full min-w-0 touch-none" style={{ ['--op-color' as string]: color }}
          onChange={(e) => onOpacity(e.currentTarget.valueAsNumber / 100)}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            onOpacityDrag?.(true);
          }}
          onPointerUp={() => onOpacityDrag?.(false)}
          onPointerCancel={() => onOpacityDrag?.(false)}
          onLostPointerCapture={() => onOpacityDrag?.(false)}
          onBlur={() => onOpacityDrag?.(false)} />
        <BookmarkChips bookmark={opacityBookmarks} label={t.studio.opacity} valueText={`${percent}%`} />
      </label>
    </div>
  );
}

function BrushSlidersGrip({ dock, floating = false, onFloatDragStart }: {
  dock: SlidersDock;
  floating?: boolean;
  onFloatDragStart?: (e: React.PointerEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useI18n();
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const gripRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { preview, suppressClick, gripDrag } = useBrushSlidersDock();

  useLayoutEffect(() => {
    if (menuOpen) menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [menuOpen]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!menuOpen || !wrap) return;
    const doc = wrap.ownerDocument;
    const closeOnOutsidePress = (e: PointerEvent) => {
      if (!wrap.contains(e.target as Node)) setMenuOpen(false);
    };
    doc.addEventListener('pointerdown', closeOnOutsidePress, true);
    return () => doc.removeEventListener('pointerdown', closeOnOutsidePress, true);
  }, [menuOpen]);

  const selectDock = (next: SlidersDock) => {
    const root = gripRef.current?.closest<HTMLElement>('[data-dock-root]');
    setMenuOpen(false);
    workspaceModeActions.setFloatingSliders({ enabled: false });
    dockActions.setSlidersDock(next);
    if (root) {
      root.ownerDocument.defaultView?.requestAnimationFrame(() =>
        root.querySelector<HTMLButtonElement>('[data-testid="brush-sliders-grip"]')?.focus({ preventScroll: true }),
      );
    }
  };
  const selectFloat = () => {
    setMenuOpen(false);
    workspaceModeActions.setFloatingSliders({ enabled: true });
  };

  return (
    <div ref={wrapRef}
      className={`relative z-20 shrink-0 ${dock.edge === 'top' || dock.edge === 'bottom' ? 'self-center' : 'mx-auto'}`}
      onBlur={(e) => {
        if (menuOpen && !e.currentTarget.contains(e.relatedTarget)) setMenuOpen(false);
      }}
      onKeyDown={(e) => {
        if (!menuOpen) {
          if (e.target === gripRef.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            e.stopPropagation();
            setMenuOpen(true);
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setMenuOpen(false);
          gripRef.current?.focus();
          return;
        }
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
        const index = items.findIndex((item) => item === e.target);
        if (index < 0) return;
        let next: number;
        switch (e.key) {
          case 'ArrowDown': next = (index + 1) % items.length; break;
          case 'ArrowUp': next = (index + items.length - 1) % items.length; break;
          case 'Home': next = 0; break;
          case 'End': next = items.length - 1; break;
          default: return;
        }
        e.preventDefault();
        e.stopPropagation();
        items[next]?.focus();
      }}
    >
      <button ref={gripRef} type="button" data-testid="brush-sliders-grip"
        aria-label={t.slidersDock.title} title={t.slidersDock.title}
        aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined}
        className="flex h-4 w-6 touch-none cursor-grab items-center justify-center rounded text-neutral-400 hover:bg-neutral-800/70 hover:text-neutral-100 focus-visible:outline focus-visible:outline-indigo-400 active:cursor-grabbing"
        {...(floating ? {} : gripDrag)}
        onPointerDown={menuOpen ? undefined : (floating ? onFloatDragStart : gripDrag.onPointerDown)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!preview) setMenuOpen(true);
        }}
        onClick={(e) => {
          const suppressed = e.detail !== 0 && suppressClick.current;
          suppressClick.current = false;
          if (!suppressed) setMenuOpen((open) => !open);
        }}
      >
        <GripVertical aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      {menuOpen && (
        <div ref={menuRef} id={menuId} role="menu" aria-label={t.slidersDock.title}
          className={`atelier-popover absolute z-40 w-max max-w-[calc(100vw-1rem)] max-h-[60vh] overflow-auto rounded-lg border p-1 text-xs shadow-lg
            ${dock.edge === 'right' && !floating ? 'right-0' : 'left-0'} ${dock.edge === 'bottom' && !floating ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
          <button type="button" role="menuitemradio" data-testid="sliders-dock-float" tabIndex={-1} aria-checked={floating}
            className={`block w-full rounded px-2 py-1 text-left outline-none hover:bg-indigo-500/20 focus:bg-indigo-500/20 ${floating ? 'font-semibold text-indigo-300' : ''}`}
            onClick={selectFloat}
          >
            {t.slidersDock.floatOnCanvas}
          </button>
          <div className="my-1 h-px bg-neutral-700/70" />
          {SLIDERS_DOCK_OPTIONS.map((option) => {
            const selected = !floating && option.edge === dock.edge && option.slot === dock.slot;
            return (
              <button key={option.label} type="button" role="menuitemradio" tabIndex={-1} aria-checked={selected}
                className={`block w-full rounded px-2 py-1 text-left outline-none hover:bg-indigo-500/20 focus:bg-indigo-500/20 ${selected ? 'font-semibold text-indigo-300' : ''}`}
                onClick={() => selectDock(option)}
              >
                {t.slidersDock[option.label]}
              </button>
            );
          })}
        </div>
      )}
      {preview && createPortal(
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[10000]">
          {preview.targets.map((target) => {
            const { left, top, right, bottom } = target.rect;
            return <div key={slidersDockKey(target.dock)} data-sliders-drop={slidersDockKey(target.dock)}
              className={`absolute rounded-full ${target === preview.nearest ? 'bg-blue-400' : 'bg-blue-400/50'}`}
              style={{ left, top, width: right - left, height: bottom - top }} />;
          })}
        </div>,
        preview.root.ownerDocument.body,
      )}
    </div>
  );
}

/** Brush size and opacity in a docked or free-floating strip. */
export const BrushSideSliders: React.FC<BrushSideSlidersProps & {
  floating?: boolean;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}> = ({ size, onSize, opacity, onOpacity, color, onSizeDrag, onOpacityDrag, orientation, dock, width, onResizeWidth, floating = false, containerRef }) => {
  const ui = useUiScale();
  const modeState = useWorkspaceModeState();
  const hostRef = useRef<HTMLDivElement>(null);
  const [floatDragging, setFloatDragging] = useState(false);
  const [floatTilt, setFloatTilt] = useState(0);
  const { t } = useI18n();
  const horizontal = !floating && orientation === 'horizontal';
  const actualThickness = width ?? Math.round(44 * ui);
  const wide = actualThickness >= 68 * ui;
  const dotLimit = Math.min(wide ? 26 : 22, horizontal ? actualThickness - 4 : Infinity);
  const dot = Math.max(2, Math.min(dotLimit, Math.sqrt(size) * 2.2));
  const sizeBookmarks = useSliderBookmarks('size', size, sizeToPos, (v) => `${v}`, onSize);
  const opacityBookmarks = useSliderBookmarks('opacity', opacity, (v) => v, (v) => `${Math.round(v * 100)}%`, onOpacity);

  const onFloatDragStart = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!floating || e.button !== 0) return;
    const box = hostRef.current?.getBoundingClientRect();
    const host = containerRef?.current?.getBoundingClientRect();
    if (!box || !host) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let lastX = startX;
    const originX = box.left - host.left;
    const originY = box.top - host.top;
    let moved = false;
    setFloatDragging(true);
    startDrag(e, (dx, dy) => {
      if (Math.hypot(dx, dy) > 4) moved = true;
      const curX = startX + dx;
      const vx = curX - lastX;
      lastX = curX;
      if (modeState.springMotion) setFloatTilt(Math.max(-3, Math.min(3, vx * 0.25)));
      if (!moved) return;
      const clamped = clampFloatingToolbarPosition(originX + dx, originY + dy, box.width, box.height, host.width, host.height, 8);
      workspaceModeActions.setFloatingSliders({ enabled: true, pos: clamped });
    }, () => {
      setFloatDragging(false);
      setFloatTilt(0);
    });
  };

  const floatPos = floating ? modeState.floatingSliders.pos : null;
  const containerStyle: React.CSSProperties = floating
    ? {
        width: Math.max(46, actualThickness),
        height: 296,
        left: floatPos ? `${Math.round(floatPos.x)}px` : '14px',
        top: floatPos ? `${Math.round(floatPos.y)}px` : '50%',
        transform: floatPos
          ? (floatDragging && modeState.springMotion ? `scale(1.03) rotate(${floatTilt.toFixed(2)}deg)` : undefined)
          : `translateY(-50%)${floatDragging && modeState.springMotion ? ` scale(1.03) rotate(${floatTilt.toFixed(2)}deg)` : ''}`,
      }
    : (horizontal ? { height: actualThickness } : { width: actualThickness });

  return (
    <div
      ref={hostRef}
      onPointerDown={floating ? (e) => e.stopPropagation() : undefined}
      className={floating
        ? 'atelier-popover atelier-frosted-capsule pointer-events-auto absolute z-30 flex flex-col rounded-2xl border py-1.5 select-none shadow-2xl'
        : `atelier-chrome relative flex shrink-0 select-none ${horizontal
          ? `w-full min-w-0 items-stretch px-1 ${dock.edge === 'bottom' ? 'border-t' : 'border-b'}`
          : `flex-col py-1 ${dock.edge === 'right' ? 'border-l' : 'border-r'}`}`}
      style={containerStyle}
      data-testid={floating ? 'floating-brush-sliders' : 'brush-side-sliders'}
      data-dragging={floatDragging ? 'true' : 'false'}
      data-orientation={horizontal ? 'horizontal' : 'vertical'}
      data-sliders-edge={floating ? 'float' : dock.edge}
      data-sliders-slot={floating ? 'float' : dock.slot}
      role="group"
      aria-label="筆刷大小與不透明度"
    >
      <BrushSlidersGrip dock={dock} floating={floating} onFloatDragStart={onFloatDragStart} />
      <BrushSlider orientation={orientation} label={t.studio.brushSize} position={sizeToPos(size)} valueText={`${size}`} onChange={(p) => onSize(posToSize(p))} onDragChange={onSizeDrag}
        wide={wide} bookmark={sizeBookmarks}
        exact={{ value: size, min: 1, max: MAX_BRUSH_SIZE, onCommit: onSize, wheelStep: (v) => (v >= 100 ? Math.max(5, Math.round(v * 0.08)) : v >= 20 ? 2 : 1) }}
        fill={`linear-gradient(to ${horizontal ? 'right' : 'top'}, #4f46e5, #818cf8)`}>
        <span className={`flex h-6 w-6 items-center justify-center ${horizontal ? 'max-h-full shrink-0' : ''}`} aria-hidden="true">
          <span className="rounded-full bg-neutral-100" style={{ width: dot, height: dot }} />
        </span>
      </BrushSlider>
      <div className={`bg-neutral-700 ${horizontal ? 'mx-1 my-1.5 w-px shrink-0' : 'mx-1.5 my-1 h-px'}`} />
      <BrushSlider orientation={orientation} label={t.studio.opacity} position={opacity} valueText={`${Math.round(opacity * 100)}%`} onChange={(p) => onOpacity(Math.max(0.01, Math.round(p * 100) / 100))}
        onDragChange={onOpacityDrag}
        wide={wide} bookmark={opacityBookmarks}
        exact={{ value: Math.round(opacity * 100), min: 1, max: 100, onCommit: (n) => onOpacity(n / 100), wheelStep: () => 2 }}
        trackColor={color}>
        <span className={`w-5 rounded-full border border-neutral-600 ${horizontal ? 'aspect-square shrink-0' : 'h-5'}`} aria-hidden="true"
          style={{
            width: horizontal ? Math.min(20, actualThickness - 4) : undefined,
            background: `linear-gradient(${color}, ${color}), repeating-conic-gradient(#555 0% 25%, #888 0% 50%) 0 0/6px 6px`,
            opacity: Math.max(0.15, opacity),
          }} />
      </BrushSlider>
      {onResizeWidth && (
        <div
          role="separator"
          aria-orientation={orientation}
          aria-label={horizontal ? '調整筆刷滑桿高度' : '調整筆刷滑桿寬度'}
          style={{ touchAction: 'none' }}
          className={`group absolute z-10 ${horizontal
            ? `inset-x-0 h-2 cursor-row-resize ${dock.edge === 'bottom' ? '-top-1' : '-bottom-1'}`
            : `inset-y-0 w-2 cursor-col-resize ${dock.edge === 'right' ? '-left-1' : '-right-1'}`}`}
          onDoubleClick={() => onResizeWidth(Math.round(44 * ui))}
          onPointerDown={(e) => {
            const start = actualThickness;
            startDrag(e, (dx, dy) => {
              const delta = horizontal ? dy : dx;
              const raw = start + (dock.edge === 'right' || dock.edge === 'bottom' ? -delta : delta);
              onResizeWidth(Math.max(SLIDERS_WIDTH_MIN * ui, Math.min(SLIDERS_WIDTH_MAX * ui, raw)));
            });
          }}
        >
          <div className={`bg-indigo-500/0 transition group-hover:bg-indigo-500/60 ${horizontal ? 'mt-[3px] h-0.5 w-full' : 'mx-auto h-full w-0.5'}`} />
        </div>
      )}
    </div>
  );
};
