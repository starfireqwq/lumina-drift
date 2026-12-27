import React, { useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { setToolStripTop } from './touchCanvasPrefs';
import { resetTouchToolOrder } from './touchToolOrder';
import {
  addTouchFloatingBar, barItems, edges, modes, moveTouchFloatingBarItem, removeTouchFloatingBar,
  resetTouchFloatingBars, toggleTouchFloatingBarItem, updateTouchFloatingBar, useTouchFloatingBars,
  type TouchFloatingBarConfig,
} from './touchFloatingBars';

export const TouchToolStripSection: React.FC<{ initialId?: string }> = ({ initialId }) => {
  const { t } = useI18n();
  const s = t.touchUi.floatingBars;
  const bars = useTouchFloatingBars();
  const [selected, select] = useState(initialId ?? 'primary');
  const bar = bars.find(b => b.id === selected) ?? bars[0];
  const patch = (changes: Partial<TouchFloatingBarConfig>) => updateTouchFloatingBar(bar.id, changes);
  const fallback = (b: TouchFloatingBarConfig) => b.builtin === 'primary' ? s.primary :
    b.builtin === 'simple' ? s.simpleBar : s.bar + ' ' + b.id.split('-').pop();
  const button = 'min-h-9 rounded-lg bg-white/5 px-2 hover:bg-white/10 disabled:opacity-30 aria-pressed:bg-sky-600';
  const input = 'min-h-9 min-w-0 flex-1 rounded-lg border border-white/15 bg-neutral-900 px-2';
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-white/10 p-3 text-xs text-neutral-100" aria-label={s.title}>
      <h3 className="font-semibold">{s.title}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={s.edit} className={input} value={bar.id} onChange={e => select(e.target.value)}>
          {bars.map(b => <option key={b.id} value={b.id}>{b.name || fallback(b)} · {s[b.mode]}</option>)}
        </select>
        <button type="button" className={button} disabled={bars.length >= 6}
          onClick={() => select(addTouchFloatingBar() ?? bar.id)}>{s.add} ({bars.length}/6)</button>
      </div>
      <div className="flex items-center gap-2">
        <input className={input} aria-label={s.name} placeholder={fallback(bar)} maxLength={40}
          value={bar.name} onChange={e => patch({ name: e.target.value })} />
        <label className="flex items-center gap-1 py-2"><input type="checkbox" checked={bar.visible}
          onChange={e => patch({ visible: e.target.checked })} />{s.visible}</label>
        {!bar.builtin && <button type="button" className={button} onClick={() => {
          removeTouchFloatingBar(bar.id);
          select('primary');
        }}>{s.remove}</button>}
      </div>
      <div className="flex flex-wrap gap-1">
        {edges.map(edge => <button type="button" className={button} key={edge}
          aria-pressed={bar.edge === edge && !!bar.customEdge} onClick={() => patch({ edge })}>{s[edge]}</button>)}
        {bar.builtin && <button type="button" className={button} aria-pressed={!bar.customEdge}
          onClick={() => patch({ edge: 'left', customEdge: false })}>{s.follow}</button>}
      </div>
      <label className="flex items-center gap-2">{s.position}
        <input className="min-w-0 flex-1" type="range" min={8} max={92} value={Math.round(bar.offsetPct)}
          onChange={e => patch({ offsetPct: Number(e.target.value) })} />{Math.round(bar.offsetPct)}%
      </label>
      <div className="flex flex-wrap gap-1">
        {modes.map(mode => <button type="button" className={button} key={mode}
          aria-pressed={bar.mode === mode} onClick={() => patch({ mode })}>{s[mode]}</button>)}
      </div>
      <button type="button" className={button} data-testid="tool-strip-reset" onClick={() => {
        resetTouchToolOrder();
        setToolStripTop(false);
        resetTouchFloatingBars();
        select('primary');
      }}>{s.reset}</button>
      <ul className="divide-y divide-white/5">
        {[...bar.items, ...barItems.filter(item => !bar.items.includes(item))].map((item, index) => {
          const checked = index < bar.items.length;
          const locked = item === 'simpleMode' && bar.builtin === 'simple' && bar.mode !== 'standard' && bar.visible;
          return <li className="flex items-center gap-1" key={item}>
            <label className="flex min-h-10 flex-1 items-center gap-2">
              <input type="checkbox" checked={checked} disabled={locked} onChange={() => toggleTouchFloatingBarItem(bar.id, item)} />
              {item === 'simpleMode' && bar.mode === 'simple' ? t.simpleMode.exit : s[item]}
            </label>
            {checked && [-1, 1].map(delta => <button type="button" key={delta} className={button}
              aria-label={s[item] + (delta < 0 ? ' ↑' : ' ↓')}
              disabled={index + delta < 0 || index + delta >= bar.items.length}
              onClick={() => moveTouchFloatingBarItem(bar.id, item, index + delta)}>{delta < 0 ? '↑' : '↓'}</button>)}
          </li>;
        })}
      </ul>
    </section>
  );
};
