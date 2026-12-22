import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, Ghost, Layers2, Layers3, MoreVertical, Plus, Square, CheckSquare2, Trash2,
} from 'lucide-react';
import { facingPage, type LayerModel, type PageBinding } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { pageView, usePageView } from '../../services/pageView';
import { useShotThumbnails, type ShotThumbSource } from './useShotThumbnails';
import { useShotPresence } from './useShotPresence';

export interface PageStripBarProps {
  pages: LayerModel[];
  currentId: string | null;
  binding: PageBinding;
  canEdit: boolean;
  aspect: number;
  selfId: string | null;
  thumbSource: ShotThumbSource | null;
  onGo(pageId: string): void;
  onStep(dir: -1 | 1): void;
  onAdd(): void;
  onDuplicate(pageId: string): void;
  onDelete(pageId: string): void;
  onReorder(pageId: string, toIndex: number): void;
  onToggleShared(pageId: string): void;
  onAddShared(): void;
  onBinding(patch: PageBinding): void;
  onExport(): void;
  onLeave(): void;
}

const SWIPE_PX = 36;
const HOLD_MS = 320;

/** 頁面列: which page this is, one tap to turn it, and the row of page pictures */
export const PageStripBar: React.FC<PageStripBarProps> = (props) => {
  const { pages, currentId, binding, canEdit, aspect, selfId, thumbSource, onGo, onStep, onReorder } = props;
  const { t } = useI18n();
  const tr = t.pages;
  const view = usePageView();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLUListElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const dragRef = useRef<{ id: string; x: number; y: number; to: number; on: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const thumbs = useShotThumbnails(view.strip ? thumbSource : null, view.strip ? pages.map((p) => p.id) : []);
  const presence = useShotPresence(selfId);
  const at = pages.findIndex((p) => p.id === currentId);
  const current = pages[at];
  const rtl = Boolean(binding.rtl);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', esc); };
  }, [menuOpen]);

  // The current page stays in sight
  useEffect(() => {
    if (view.strip) rowRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [currentId, view.strip, pages.length]);

  // Reordering: drag with a mouse or pen, hold first with a finger (a plain finger drag scrolls the row)
  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.timer) clearTimeout(d.timer);
    setDrag(null);
    if (commit && d?.on && d.to !== pages.findIndex((p) => p.id === d.id)) onReorder(d.id, d.to);
    return Boolean(d?.on);
  };
  const dragOver = (x: number, y: number) => {
    const d = dragRef.current;
    if (!d) return;
    const row = rowRef.current?.getBoundingClientRect();
    if (row && x < row.left + 28) rowRef.current?.scrollBy({ left: -14 });
    else if (row && x > row.right - 28) rowRef.current?.scrollBy({ left: 14 });
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-page-index]');
    if (tile && rowRef.current?.contains(tile)) d.to = Number(tile.dataset.pageIndex);
    setDrag({ id: d.id, to: d.to });
  };
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const hold = (e: TouchEvent) => { if (dragRef.current?.on) e.preventDefault(); };
    row.addEventListener('touchmove', hold, { passive: false });
    return () => row.removeEventListener('touchmove', hold);
  }, [view.strip]);

  if (!current) return null;
  const btn = 'atelier-icon-btn h-8 w-8 shrink-0 disabled:opacity-40';
  const turn = (side: 'left' | 'right') => {
    const dir = (side === 'right') !== rtl ? 1 : -1;
    const Icon = side === 'left' ? ChevronLeft : ChevronRight;
    const label = dir === 1 ? tr.next : tr.prev;
    return (
      <button type="button" className={btn} data-testid={dir === 1 ? 'page-next' : 'page-prev'} title={label} aria-label={label}
        disabled={!pages[at + dir]} onClick={() => onStep(dir)}><Icon className="h-4 w-4" /></button>
    );
  };
  const item = (id: string, icon: React.ReactNode, label: string, run: () => void, opts: { disabled?: boolean; checked?: boolean } = {}) => (
    <button type="button" key={id} role={opts.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={opts.checked} data-testid={`page-menu-${id}`} disabled={opts.disabled}
      onClick={() => { if (opts.checked === undefined) setMenuOpen(false); run(); }}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-neutral-200 transition hover:bg-neutral-800 disabled:opacity-40 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0">
      {opts.checked === undefined ? icon : opts.checked ? <CheckSquare2 className="text-indigo-400" /> : <Square />}<span className="min-w-0 flex-1">{label}</span>
    </button>
  );
  const line = <div className="my-1 h-px bg-neutral-800" />;
  const Earlier = rtl ? ArrowRight : ArrowLeft;
  const Later = rtl ? ArrowLeft : ArrowRight;

  return (
    <div className="relative z-30 shrink-0 select-none border-t border-neutral-800 bg-neutral-900" data-testid="page-bar">
      {view.strip && (
        <ul ref={rowRef} dir={rtl ? 'rtl' : 'ltr'} data-testid="page-strip" className="flex items-end overflow-x-auto overscroll-x-contain px-2 pb-1 pt-2">
          {pages.map((page, index) => {
            const active = page.id === currentId;
            const others = presence[page.id] ?? [];
            const joined = facingPage(index, pages.length, binding)?.index === index + 1;
            return (
              <li key={page.id} dir="ltr" data-page-index={index} data-active={active || undefined} data-testid="page-tile" className={`shrink-0 ${joined ? 'me-0.5' : 'me-2.5'}`}>
                <button type="button" title={page.name} aria-label={`${tr.page.replace('{n}', String(index + 1))} ${page.name}`} aria-current={active || undefined}
                  className={`relative block overflow-hidden rounded-md border bg-neutral-800 transition ${active ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-700 hover:border-neutral-500'} ${drag?.id === page.id ? 'opacity-40' : ''} ${drag && drag.to === index && drag.id !== page.id ? 'ring-2 ring-cyan-400' : ''}`}
                  style={{ height: 68, width: Math.max(38, Math.min(120, Math.round(68 * aspect))) }}
                  onPointerDown={(e) => {
                    if (!canEdit || e.button !== 0) return;
                    const d: NonNullable<typeof dragRef.current> = { id: page.id, x: e.clientX, y: e.clientY, to: index, on: false };
                    dragRef.current = d;
                    if (e.pointerType === 'touch') d.timer = setTimeout(() => { d.on = true; setDrag({ id: d.id, to: d.to }); }, HOLD_MS);
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current;
                    if (!d) return;
                    if (!d.on && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) {
                      if (e.pointerType === 'touch') { endDrag(false); return; }
                      d.on = true;
                    }
                    if (d.on) dragOver(e.clientX, e.clientY);
                  }}
                  onPointerUp={() => { if (!endDrag(true)) onGo(page.id); }}
                  onPointerCancel={() => endDrag(false)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onGo(page.id); } }}
                  onClick={(e) => { if (!canEdit || e.detail === 0) onGo(page.id); }}>
                  {thumbs[page.id] && <img src={thumbs[page.id]} alt="" draggable={false} data-testid="page-thumb" className="pointer-events-none h-full w-full object-contain" />}
                  <span className={`absolute bottom-0 right-0 rounded-tl px-1 font-mono text-[10px] ${active ? 'bg-indigo-600 text-white' : 'bg-neutral-900/85 text-neutral-200'}`}>{index + 1}</span>
                  {others.length > 0 && (
                    <span className="absolute left-0.5 top-0.5 flex -space-x-1" title={others.map((u) => u.name).join(', ')} data-testid="page-presence">
                      {others.slice(0, 3).map((u) => <span key={u.userId} className="h-2.5 w-2.5 rounded-full border border-neutral-900" style={{ background: u.color }} />)}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex h-9 items-center gap-0.5 px-1" style={{ touchAction: 'pan-y' }} data-testid="page-turner"
        onPointerDown={(e) => { swipe.current = { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => {
          const s = swipe.current;
          swipe.current = null;
          const dx = s ? e.clientX - s.x : 0;
          if (s && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) onStep((dx < 0) !== rtl ? 1 : -1);
        }}
        onPointerCancel={() => { swipe.current = null; }}>
        <button type="button" className={btn} data-testid="page-strip-toggle" aria-pressed={view.strip} title={tr.strip} aria-label={tr.strip} onClick={() => pageView.set({ strip: !view.strip })}>
          {view.strip ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>
        {turn('left')}
        <span className="min-w-14 px-1 text-center font-mono text-xs tabular-nums text-neutral-200" data-testid="page-count">{at + 1} / {pages.length}</span>
        {turn('right')}
        <button type="button" className={btn} data-testid="page-add" title={tr.add} aria-label={tr.add} disabled={!canEdit} onClick={props.onAdd}><Plus className="h-4 w-4" /></button>
        <span className="flex-1" />
        <button type="button" className={btn} data-testid="page-spread" aria-pressed={view.spread} title={tr.spread} aria-label={tr.spread} onClick={() => pageView.set({ spread: !view.spread })}><BookOpen className="h-4 w-4" /></button>
        <button type="button" className={btn} data-testid="page-trace" aria-pressed={view.trace} title={tr.trace} aria-label={tr.trace} onClick={() => pageView.set({ trace: !view.trace })}><Ghost className="h-4 w-4" /></button>
        <div ref={menuRef} className="relative">
          <button type="button" className={btn} data-testid="page-menu" aria-haspopup="menu" aria-expanded={menuOpen} title={tr.more} aria-label={tr.more} onClick={() => setMenuOpen((v) => !v)}><MoreVertical className="h-4 w-4" /></button>
          {menuOpen && (
            <div role="menu" className="atelier-popover atelier-menu-in absolute bottom-full right-0 z-50 mb-1 max-h-[60vh] w-60 overflow-y-auto p-1.5">
              {item('duplicate', <Copy />, tr.duplicate, () => props.onDuplicate(current.id), { disabled: !canEdit })}
              {item('earlier', <Earlier />, tr.earlier, () => onReorder(current.id, at - 1), { disabled: !canEdit || at === 0 })}
              {item('later', <Later />, tr.later, () => onReorder(current.id, at + 1), { disabled: !canEdit || at === pages.length - 1 })}
              {item('delete', <Trash2 />, tr.remove, () => props.onDelete(current.id), { disabled: !canEdit || pages.length < 2 })}
              {line}
              {item('add-shared', <Layers2 />, tr.addShared, props.onAddShared, { disabled: !canEdit })}
              {item('shared', null, tr.showShared, () => props.onToggleShared(current.id), { disabled: !canEdit, checked: !current.meta?.page?.hideShared })}
              {line}
              {item('rtl', null, tr.rtl, () => props.onBinding({ ...binding, rtl: !binding.rtl }), { disabled: !canEdit, checked: rtl })}
              {item('cover', null, tr.cover, () => props.onBinding({ ...binding, noCover: !binding.noCover }), { disabled: !canEdit, checked: !binding.noCover })}
              {line}
              {item('export', <Download />, tr.exportImages, props.onExport)}
              {item('leave', <Layers3 />, tr.leave, props.onLeave, { disabled: !canEdit })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
