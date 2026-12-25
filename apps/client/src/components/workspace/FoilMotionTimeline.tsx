import React, { useLayoutEffect, useRef, useState } from 'react';
import type { FoilMotion } from '@atelier/shared';

/** The short timeline under the tilt preview: drag on it to look at another moment, drag a diamond to move that key */
export const FoilMotionTimeline: React.FC<{
  motion: FoilMotion;
  /** The playhead, moved by the window while it plays */
  headRef: React.RefObject<HTMLDivElement | null>;
  selected: number | null;
  disabled: boolean;
  label: string;
  keyLabel: string;
  onSeek: (frame: number) => void;
  onSelect: (frame: number | null) => void;
  onMove: (from: number, to: number, copy: boolean) => void;
  onRemove: (frame: number) => void;
}> = ({ motion, headRef, selected, disabled, label, keyLabel, onSeek, onSelect, onMove, onRemove }) => {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number | null; x: number; moved: boolean; to: number } | null>(null);
  const [shift, setShift] = useState<{ from: number; to: number; copy: boolean } | null>(null);
  const { length, fps } = motion;
  const share = (frame: number) => `${(frame / length) * 100}%`;
  const frameAt = (clientX: number) => {
    const box = strip.current!.getBoundingClientRect();
    return Math.max(0, Math.min(length, Math.round(((clientX - box.left) / Math.max(1, box.width)) * length)));
  };
  const press = (from: number | null) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = from ?? frameAt(e.clientX);
    drag.current = { from, x: e.clientX, moved: false, to: at };
    onSelect(from);
    onSeek(at);
  };
  const go = (e: React.PointerEvent) => {
    const at = drag.current;
    if (!at) return;
    if (at.from !== null && !at.moved && Math.abs(e.clientX - at.x) < 4) return;
    at.moved = true;
    at.to = frameAt(e.clientX);
    if (at.from === null) onSeek(at.to);
    else if (!disabled) setShift({ from: at.from, to: at.to, copy: e.altKey });
  };
  const drop = (e: React.PointerEvent) => {
    const at = drag.current;
    drag.current = null;
    setShift(null);
    if (at && at.from !== null && at.moved && !disabled && e.type === 'pointerup') onMove(at.from, at.to, e.altKey);
  };
  const seconds = Array.from({ length: Math.floor(length / fps) + 1 }, (_, i) => i * fps), wide = Math.ceil(seconds.length / 8);
  // The dragged diamond stays the same element, or the pointer would let go of it
  const shown = motion.keys.filter((key) => !shift || key.frame !== shift.to || key.frame === shift.from)
    .map(({ frame }) => ({ id: frame, frame: shift && !shift.copy && frame === shift.from ? shift.to : frame }));
  const refocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (refocus.current === null) return;
    strip.current?.querySelector<HTMLElement>(`[data-key="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [motion]);

  return (
    <div data-testid="foil-motion-timeline" role="group" aria-label={label} className="relative h-12 cursor-ew-resize touch-none select-none rounded-lg border border-neutral-800 bg-neutral-950 px-3"
      onPointerDown={press(null)} onPointerMove={go} onPointerUp={drop} onPointerCancel={drop}>
      <div ref={strip} className="relative h-full">
        {seconds.map((frame, i) => (
          <div key={frame} className="pointer-events-none absolute inset-y-0 border-l border-neutral-800" style={{ left: share(frame) }}>
            {i % wide === 0 && frame < length * 0.96 && <span className="absolute left-1 top-0.5 font-mono text-[9px] text-neutral-400">{i}s</span>}
          </div>
        ))}
        <div className="pointer-events-none absolute inset-x-0 bottom-[15px] h-px bg-neutral-700" />
        <div ref={headRef} data-testid="foil-motion-head" className="pointer-events-none absolute inset-y-0 z-20 -ml-px w-0.5 bg-red-500"><span className="absolute -left-1 top-0 h-2 w-2.5 rounded-b-sm bg-red-500" /></div>
        {shift?.copy && <span className="pointer-events-none absolute bottom-[10px] z-20 -ml-1.5 h-3 w-3 rotate-45 rounded-[2px] border border-white bg-amber-300" style={{ left: share(shift.to) }} />}
        {shown.map((key) => {
          const lit = shift ? key.frame === shift.to : key.frame === selected;
          return (
            <button key={key.id} type="button" data-key={key.id} data-testid={`foil-motion-key-${key.frame}`} aria-pressed={lit} aria-label={keyLabel.replace('{frame}', String(key.frame))} title={keyLabel.replace('{frame}', String(key.frame))}
              className="group absolute bottom-0 z-10 -ml-3.5 flex h-8 w-7 cursor-grab touch-none items-center justify-center outline-none active:cursor-grabbing" style={{ left: share(key.frame) }}
              onPointerDown={press(key.frame)} onPointerMove={go} onPointerUp={drop} onPointerCancel={drop}
              onKeyDown={(e) => {
                const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, gone = e.key === 'Delete' || e.key === 'Backspace';
                if ((!by && !gone) || disabled) return;
                e.preventDefault();
                e.stopPropagation();
                if (gone) onRemove(key.frame);
                else {
                  refocus.current = Math.max(0, Math.min(length, key.frame + by));
                  onMove(key.frame, key.frame + by, false);
                }
              }}>
              <span className={`h-3 w-3 rotate-45 rounded-[2px] border transition-colors group-focus-visible:ring-2 group-focus-visible:ring-indigo-400 ${lit ? 'border-white bg-amber-300' : 'border-amber-200/70 bg-amber-500 group-hover:bg-amber-300'}`} />
            </button>
          );
        })}
      </div>
    </div>
  );
};
