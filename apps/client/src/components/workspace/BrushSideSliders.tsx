import React, { useRef, useSyncExternalStore } from 'react';
import { Pin } from 'lucide-react';
import { MAX_BRUSH_SIZE } from './toolCatalog';
import { NumberBox } from './ToolOptionsBar';
import { startDrag } from './DockSystem';
import { SLIDERS_WIDTH_MAX, SLIDERS_WIDTH_MIN } from './dockStore';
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
} from './touchCanvasPrefs';

interface SliderBookmarkMark {
  position: number;
  valueText: string;
  onJump: () => void;
}

interface VerticalSliderProps {
  label: string;
  /** 0 (bottom) … 1 (top) */
  position: number;
  valueText: string;
  /** The number above the track: tap it to type an exact value */
  exact: { value: number; min: number; max: number; onCommit: (n: number) => void; wheelStep?: (value: number) => number };
  onChange: (position: number) => void;
  onDragChange?: (dragging: boolean) => void;
  fill: string;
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

/** A tall slider made for pens and fingers: drag anywhere on the track, arrow keys or mouse wheel step it */
const VerticalSlider: React.FC<VerticalSliderProps> = ({ label, position, valueText, exact, onChange, onDragChange, fill, wide, children, bookmark }) => {
  const { t } = useI18n();
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  useWheelStep(wrapRef, (steps) => {
    const unit = exact.wheelStep ? exact.wheelStep(exact.value) : 1;
    const next = Math.max(exact.min, Math.min(exact.max, exact.value + steps * unit));
    if (next !== exact.value) exact.onCommit(next);
  });
  const fromEvent = (e: React.PointerEvent) => {
    const r = trackRef.current!.getBoundingClientRect();
    onChange(Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)));
  };
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return (
    <div ref={wrapRef} className="flex min-h-0 flex-1 flex-col items-center gap-1 px-1 py-1">
      <NumberBox label={`${label}（輸入數值）`} value={exact.value} min={exact.min} max={exact.max} onCommit={exact.onCommit} width="!h-5 w-full max-w-[60px] !px-0.5 text-[10px]" />
      {children}
      {bookmark && (
        <button
          type="button"
          data-bookmark-toggle={bookmark.kind}
          aria-pressed={bookmark.pinned}
          aria-label={`${bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin} ${label} ${valueText}`}
          title={bookmark.pinned ? t.sliderBookmarks.unpin : t.sliderBookmarks.pin}
          onClick={bookmark.onToggle}
          className={`flex h-5 w-6 items-center justify-center rounded-md transition ${
            bookmark.pinned ? 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/60' : 'text-neutral-500 hover:bg-white/10 hover:text-neutral-200'
          }`}
        >
          <Pin className="h-3 w-3" />
        </button>
      )}
      <div className="relative flex min-h-[60px] w-full flex-1 flex-col items-center">
      {bookmark?.marks.map((mark) => (
        <button
          key={mark.valueText}
          type="button"
          data-slider-bookmark={mark.valueText}
          aria-label={`${t.sliderBookmarks.jump} ${mark.valueText}`}
          title={`${t.sliderBookmarks.jump} ${mark.valueText}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={mark.onJump}
          className="absolute left-1/2 z-10 flex h-3.5 w-[calc(100%-4px)] max-w-9 -translate-x-1/2 translate-y-1/2 items-center justify-center"
          style={{ bottom: `${Math.max(3, Math.min(97, mark.position * 100))}%` }}
        >
          <span className="h-1 w-full rounded-full bg-amber-300 shadow ring-1 ring-black/40" />
        </button>
      ))}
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
        title={label}
        style={{ touchAction: 'none' }}
        className={`relative min-h-[60px] flex-1 cursor-ns-resize rounded-full border border-neutral-700 bg-neutral-900 outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${wide ? 'w-7' : 'w-6'}`}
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
          const step = e.key === 'ArrowUp' ? 0.02 : e.key === 'ArrowDown' ? -0.02 : e.key === 'PageUp' ? 0.1 : e.key === 'PageDown' ? -0.1 : 0;
          if (step) {
            e.preventDefault();
            onChange(clamp(position + step));
          } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            onChange(e.key === 'End' ? 1 : 0);
          }
        }}
      >
        <div className="absolute inset-x-0 bottom-0 rounded-full" style={{ height: `${position * 100}%`, background: fill }} />
        <div className="absolute left-1/2 h-3 w-[calc(100%+4px)] -translate-x-1/2 translate-y-1/2 rounded-full border border-white bg-neutral-200 shadow" style={{ bottom: `${position * 100}%` }} />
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
  width?: number;
  side?: 'left' | 'right';
  onResizeWidth?: (width: number) => void;
}

const LOG_MAX = Math.log(MAX_BRUSH_SIZE);
const sizeToPos = (size: number) => Math.log(Math.max(1, size)) / LOG_MAX;
const posToSize = (pos: number) => Math.max(1, Math.min(MAX_BRUSH_SIZE, Math.round(Math.exp(pos * LOG_MAX))));

export function MobileBrushSliders({ size, onSize, opacity, onOpacity, onSizeDrag }: Pick<
  BrushSideSlidersProps, 'size' | 'onSize' | 'opacity' | 'onOpacity' | 'onSizeDrag'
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
        <input type="range" aria-label={t.studio.opacity} min={1} max={100} value={percent}
          className="col-span-2 h-9 w-full min-w-0 touch-none accent-indigo-400"
          onChange={(e) => onOpacity(e.currentTarget.valueAsNumber / 100)} />
        <BookmarkChips bookmark={opacityBookmarks} label={t.studio.opacity} valueText={`${percent}%`} />
      </label>
    </div>
  );
}

/** CSP-style strip at the far left: brush size on the top half, opacity on the bottom half */
export const BrushSideSliders: React.FC<BrushSideSlidersProps> = ({ size, onSize, opacity, onOpacity, color, onSizeDrag, width, side = 'left', onResizeWidth }) => {
  const ui = useUiScale();
  const actualWidth = width ?? Math.round(44 * ui);
  const wide = actualWidth >= 68 * ui;
  const dot = Math.max(2, Math.min(wide ? 26 : 22, Math.sqrt(size) * 2.2));
  const sizeBookmarks = useSliderBookmarks('size', size, sizeToPos, (v) => `${v}`, onSize);
  const opacityBookmarks = useSliderBookmarks('opacity', opacity, (v) => v, (v) => `${Math.round(v * 100)}%`, onOpacity);
  return (
    <div
      className="atelier-chrome relative flex shrink-0 select-none flex-col border-r py-1"
      style={{ width: actualWidth }}
      role="group"
      aria-label="筆刷大小與不透明度"
    >
      <VerticalSlider label="筆刷大小" position={sizeToPos(size)} valueText={`${size}`} onChange={(p) => onSize(posToSize(p))} onDragChange={onSizeDrag}
        wide={wide} bookmark={sizeBookmarks}
        exact={{ value: size, min: 1, max: MAX_BRUSH_SIZE, onCommit: onSize, wheelStep: (v) => (v >= 100 ? Math.max(5, Math.round(v * 0.08)) : v >= 20 ? 2 : 1) }}
        fill="linear-gradient(to top, #4f46e5, #818cf8)">
        <span className="flex h-6 w-6 items-center justify-center" aria-hidden="true">
          <span className="rounded-full bg-neutral-100" style={{ width: dot, height: dot }} />
        </span>
      </VerticalSlider>
      <div className="mx-1.5 my-1 h-px bg-neutral-700" />
      <VerticalSlider label="筆刷不透明度" position={opacity} valueText={`${Math.round(opacity * 100)}%`} onChange={(p) => onOpacity(Math.max(0.01, Math.round(p * 100) / 100))}
        wide={wide} bookmark={opacityBookmarks}
        exact={{ value: Math.round(opacity * 100), min: 1, max: 100, onCommit: (n) => onOpacity(n / 100), wheelStep: () => 2 }}
        fill={`linear-gradient(to top, transparent, ${color})`}>
        <span className="h-5 w-5 rounded-full border border-neutral-600" aria-hidden="true"
          style={{ background: `linear-gradient(${color}, ${color}), repeating-conic-gradient(#555 0% 25%, #888 0% 50%) 0 0/6px 6px`, opacity: Math.max(0.15, opacity) }} />
      </VerticalSlider>
      {onResizeWidth && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="調整筆刷滑桿寬度"
          style={{ touchAction: 'none' }}
          className={`group absolute inset-y-0 z-10 w-2 cursor-col-resize ${side === 'right' ? '-left-1' : '-right-1'}`}
          onDoubleClick={() => onResizeWidth(Math.round(44 * ui))}
          onPointerDown={(e) => {
            const start = actualWidth;
            startDrag(e, (dx) => {
              const raw = start + (side === 'right' ? -dx : dx);
              onResizeWidth(Math.max(SLIDERS_WIDTH_MIN * ui, Math.min(SLIDERS_WIDTH_MAX * ui, raw)));
            });
          }}
        >
          <div className="mx-auto h-full w-0.5 bg-indigo-500/0 transition group-hover:bg-indigo-500/60" />
        </div>
      )}
    </div>
  );
};
