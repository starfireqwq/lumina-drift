import React, { useRef, useState } from 'react';
import { GripVertical, PanelTop, RotateCcw } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { findCategory, getLocalizedCategoryLabel, type ToolCategoryId } from './toolCatalog';
import { setToolStripTop, useToolStripTop } from './touchCanvasPrefs';
import {
  getTouchToolOrder, moveTouchTool, resetTouchToolOrder, setTouchToolOrder, toggleTouchTool, useTouchToolOrder,
} from './touchToolOrder';

/** Settings → Touch: 觸控工具列 (above or below the canvas, which tools it shows, in what order) */
export const TouchToolStripSection: React.FC = () => {
  const { t } = useI18n();
  const s = t.touchUi;
  const onTop = useToolStripTop();
  const { order, hidden } = useTouchToolOrder();
  const listRef = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<ToolCategoryId | null>(null);

  const dragTo = (id: ToolCategoryId, x: number, y: number) => {
    const over = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-strip-tool]');
    if (!over || !listRef.current?.contains(over) || over.dataset.stripTool === id) return;
    const state = getTouchToolOrder();
    setTouchToolOrder(moveTouchTool(state, id, state.order.indexOf(over.dataset.stripTool as ToolCategoryId)));
  };

  return (
    <section className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 p-3 text-xs" aria-label={s.toolStripTitle}>
      <div className="flex items-start justify-between gap-2">
        <h4 className="flex items-center gap-1.5 font-bold text-white">
          <PanelTop className="h-3.5 w-3.5 text-indigo-400" aria-hidden />
          {s.toolStripTitle}
        </h4>
        <button type="button" data-testid="tool-strip-reset" onClick={resetTouchToolOrder}
          className="flex shrink-0 items-center gap-1 rounded-lg border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800">
          <RotateCcw className="h-3 w-3" aria-hidden />
          {t.common.reset}
        </button>
      </div>
      <label className="flex cursor-pointer items-start justify-between gap-3">
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-neutral-100">{s.toolStripTop}</span>
          <span className="text-[11px] text-neutral-400">{s.toolStripTopDesc}</span>
        </span>
        <input type="checkbox" data-setting="touch-tool-strip-top" checked={onTop}
          onChange={(e) => setToolStripTop(e.target.checked)} className="mt-0.5 shrink-0" />
      </label>
      <div className="flex flex-col gap-0.5">
        <span className="font-medium text-neutral-100">{s.toolStripPick}</span>
        <span className="text-[11px] text-neutral-400">{s.toolStripPickDesc}</span>
      </div>
      <ul ref={listRef} className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {order.map((id, index) => {
          const Icon = findCategory(id)?.icon;
          const label = getLocalizedCategoryLabel(id, t);
          const shown = !hidden.includes(id);
          return (
            <li key={id} data-strip-tool={id}
              className={`flex min-w-0 items-center rounded-lg border ${dragging === id ? 'border-indigo-400 bg-indigo-500/20' : 'border-neutral-700 bg-neutral-900/60'}`}>
              <button type="button" aria-label={`${s.toolStripMove}: ${label}`} title={s.toolStripMove}
                className="flex h-10 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-neutral-400 hover:text-white active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDragging(id);
                }}
                onPointerMove={(e) => { if (dragging === id) dragTo(id, e.clientX, e.clientY); }}
                onPointerUp={() => setDragging(null)}
                onPointerCancel={() => setDragging(null)}
                onKeyDown={(e) => {
                  const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  setTouchToolOrder(moveTouchTool(getTouchToolOrder(), id, index + step));
                }}>
                <GripVertical className="h-4 w-4" aria-hidden />
              </button>
              <label className={`flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-1.5 pr-2.5 ${shown ? 'text-neutral-100' : 'text-neutral-500'}`}>
                {Icon && <Icon className="h-4 w-4 shrink-0" />}
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <input type="checkbox" checked={shown} disabled={shown && hidden.length + 1 >= order.length}
                  onChange={() => setTouchToolOrder(toggleTouchTool(getTouchToolOrder(), id))} className="shrink-0" />
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
