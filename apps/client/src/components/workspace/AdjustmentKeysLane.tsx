import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2 } from 'lucide-react';
import {
  moveAdjustmentKey, removeAdjustmentKey,
  type AdjustmentKey, type KeyframeEasing, type LayerModel,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';

interface Props {
  layer: LayerModel;
  keys: readonly AdjustmentKey[];
  cell: number;
  height: number;
  labelWidth: number;
  /** Last frame a key can be dragged to */
  maxFrame: number;
  time: number;
  visStart: number;
  visEnd: number;
  width: number;
  onGoTo(frame: number): void;
  /** Absent = read only (another painter's layer) */
  onChange?(keys: AdjustmentKey[]): void;
}

const EASINGS: KeyframeEasing[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];

/** 調整圖層 keyframes on the timeline: diamonds like the transform lane, drag to move, right-click menu */
export const AdjustmentKeysLane: React.FC<Props> = ({
  layer, keys, cell, height, labelWidth, maxFrame, time, visStart, visEnd, width, onGoTo, onChange,
}) => {
  const { t } = useI18n();
  const tr = t.layers.adjustment;
  const easingLabel: Record<KeyframeEasing, string> = {
    linear: t.animation.easingLinear, easeIn: t.animation.easingEaseIn, easeOut: t.animation.easingEaseOut,
    easeInOut: t.animation.easingEaseInOut, step: t.animation.easingStep, cubicBezier: t.animation.easingBezier,
  };
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [menu, setMenu] = useState<{ frame: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', esc); };
  }, [menu]);

  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, from: number) => {
    if (e.button !== 0 || !onChange) return;
    e.stopPropagation();
    const startX = e.clientX;
    let started = false;
    let target = from;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!started && Math.abs(dx) < 4) return;
      started = true;
      target = Math.max(0, Math.min(maxFrame, from + Math.round(dx / cell)));
      setDrag({ from, to: target });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    const onUp = () => {
      cleanup();
      setDrag(null);
      if (!started) return;
      suppressClick.current = true;
      if (target !== from) {
        onChange(moveAdjustmentKey(keys, from, target));
        onGoTo(target);
      }
    };
    const onCancel = () => { cleanup(); setDrag(null); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const menuKey = menu ? keys.find((k) => k.frame === menu.frame) : undefined;
  const itemClass = 'flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-neutral-200 hover:bg-neutral-800';

  return (
    <div className="flex border-b border-neutral-800/80 bg-neutral-950/80" style={{ height }} data-testid="adjustment-keys-lane">
      <div className="sticky left-0 z-[21] flex shrink-0 items-center gap-1 truncate border-r border-neutral-800 bg-neutral-900 px-1.5 text-[9px] font-semibold text-teal-300"
        style={{ width: labelWidth }} title={tr.keyLaneHint}>
        <span>◆</span><span className="truncate">{tr.keyLane} · {layer.name}</span>
      </div>
      <div className="relative" style={{ width }}>
        {keys.filter((k) => k.frame >= visStart && k.frame <= visEnd).map((k) => {
          const dragging = drag?.from === k.frame;
          return (
            <button key={k.frame} type="button" data-testid={`adjustment-key-${k.frame}`}
              onPointerDown={(e) => startDrag(e, k.frame)}
              onClick={(e) => {
                e.stopPropagation();
                if (suppressClick.current) { suppressClick.current = false; return; }
                onGoTo(k.frame);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (onChange) setMenu({ frame: k.frame, x: e.clientX, y: e.clientY });
              }}
              title={`#${k.frame + 1} (${easingLabel[k.easing]}) · ${tr.keyLaneHint}`}
              style={{ left: k.frame * cell + cell / 2 }}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 touch-none text-[11px] leading-none transition-transform hover:scale-125 ${onChange ? 'cursor-ew-resize' : ''} ${
                dragging ? 'text-teal-400/35' : k.frame === time ? 'scale-125 text-amber-300' : 'text-teal-400'
              }`}>
              ◆
            </button>
          );
        })}
        {drag && (
          <div className="pointer-events-none absolute top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center gap-0.5"
            style={{ left: drag.to * cell + cell / 2 }}>
            <span className="text-[12px] leading-none text-amber-300 drop-shadow">◆</span>
            <span className="rounded bg-amber-500/90 px-1 text-[8px] font-bold text-neutral-950">#{drag.to + 1}</span>
          </div>
        )}
      </div>
      {menu && menuKey && onChange && createPortal(
        <div ref={menuRef} role="menu" data-testid="adjustment-key-menu"
          className="atelier-popover fixed z-[120] w-44 p-1"
          style={{ left: Math.min(menu.x, window.innerWidth - 184), top: Math.max(8, Math.min(menu.y, window.innerHeight - 230)) }}>
          <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold text-neutral-500">#{menu.frame + 1} · {tr.keyEasing}</div>
          {EASINGS.map((easing) => (
            <button key={easing} type="button" role="menuitemradio" aria-checked={menuKey.easing === easing} className={itemClass}
              data-testid={`adjustment-key-easing-${easing}`}
              onClick={() => {
                onChange(keys.map((k) => (k.frame === menu.frame ? { frame: k.frame, adjustment: k.adjustment, easing } : k)));
                setMenu(null);
              }}>
              <span className="w-3 text-amber-300">{menuKey.easing === easing ? '●' : ''}</span>{easingLabel[easing]}
            </button>
          ))}
          <div className="my-1 border-t border-neutral-800" />
          <button type="button" role="menuitem" className={`${itemClass} hover:!text-rose-300`} data-testid="adjustment-key-delete"
            onClick={() => { onChange(removeAdjustmentKey(keys, menu.frame)); setMenu(null); }}>
            <Trash2 className="h-3 w-3" />{tr.keyRemove}
          </button>
          <button type="button" role="menuitem" className={`${itemClass} hover:!text-rose-300`}
            onClick={() => { onChange([]); setMenu(null); }}>
            <Trash2 className="h-3 w-3" />{tr.keyRemoveAll}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
};
