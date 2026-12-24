import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Aperture, Crosshair, Eye, File, Layers, LayoutGrid, PanelsTopLeft, Puzzle, Search, SlidersHorizontal,
  Sparkles, Square, X, Zap, type LucideIcon,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { canvasBusyLock } from '../services/canvasBusyLock';
import {
  COMMAND_PALETTE_CATEGORIES,
  filterAndRankCommands,
  isCommandAvailable,
  normalizeSearchText,
  type CommandPaletteCategory,
  type CommandPaletteContext,
  type CommandPaletteItem,
} from '../utils/commandPaletteRegistry';

export interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  items: readonly CommandPaletteItem[];
  context: CommandPaletteContext;
  mruIds: readonly string[];
  onRecordMru: (id: string) => void;
}

type CategoryFilter = CommandPaletteCategory | 'all';

const CATEGORY_ICONS: Record<CommandPaletteCategory, LucideIcon> = {
  canvas: Square,
  file: File,
  layer: Layers,
  selection: Crosshair,
  view: Eye,
  filter: Sparkles,
  adjustment: SlidersHorizontal,
  workspace: LayoutGrid,
  panel: PanelsTopLeft,
  autoAction: Zap,
  plugin: Puzzle,
};

const KEY_CLASS = 'rounded border border-neutral-700 bg-neutral-800/80 px-1.5 py-0.5 font-mono text-[11px] text-neutral-300';

function PaletteDialog({ onClose, items, context, mruIds, onRecordMru }: Omit<CommandPaletteModalProps, 'open'>) {
  const { t } = useI18n();
  const copy = t.commandPalette;
  const titleId = useId();
  const listId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRef = useRef<HTMLDivElement>(null);
  const executing = useRef(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const categories = useMemo(() => {
    const available = new Set(items.filter((item) => isCommandAvailable(item, context)).map((item) => item.category));
    return COMMAND_PALETTE_CATEGORIES.filter((id) => available.has(id));
  }, [items, context]);
  const activeCategory = category !== 'all' && categories.includes(category) ? category : 'all';
  const results = useMemo(() => filterAndRankCommands(items, query, {
    context, mruIds, category: activeCategory,
  }), [items, query, context, mruIds, activeCategory]);
  const recent = useMemo(() => new Set(mruIds), [mruIds]);
  const emptyQuery = !normalizeSearchText(query);
  const selectedIndex = Math.max(0, results.findIndex((item) => item.id === selectedId));
  const selected = results[selectedIndex];

  useLayoutEffect(() => {
    const input = inputRef.current;
    const dialog = dialogRef.current;
    if (!input || !dialog) return;
    const doc = input.ownerDocument;
    const previous = doc.activeElement;
    input.focus({ preventScroll: true });
    return () => {
      if (!canvasBusyLock.isLocked() && (dialog.contains(doc.activeElement) || doc.activeElement === doc.body)) {
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useLayoutEffect(() => {
    optionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected?.id, selectedIndex]);

  const changeQuery = (value: string) => {
    setQuery(value);
    setSelectedId(null);
  };

  const execute = (item: CommandPaletteItem) => {
    if (executing.current || canvasBusyLock.isLocked() || !isCommandAvailable(item, context)) return;
    executing.current = true;

    const reportError = (error: unknown) => console.error('Command palette command failed:', item.id, error);
    try {
      void Promise.resolve(item.run()).catch(reportError);
    } catch (error) {
      reportError(error);
    }
    onClose();
    onRecordMru(item.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('input, button:not([disabled])')];
      const boundary = event.shiftKey ? focusable[0] : focusable.at(-1);
      if (event.target === boundary) {
        event.preventDefault();
        (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
      }
      return;
    }
    if (event.target !== inputRef.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!results.length) return;

    let nextIndex: number;
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = (selectedIndex + 1) % results.length;
        break;
      case 'ArrowUp':
        nextIndex = (selectedIndex + results.length - 1) % results.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = results.length - 1;
        break;
      case 'Enter':
        event.preventDefault();
        event.stopPropagation();
        if (selected) execute(selected);
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setSelectedId(results[nextIndex]?.id ?? null);
  };

  return createPortal(
    <div
      className="atelier-modal-backdrop fixed inset-0 z-[120] flex items-start justify-center p-3 pt-[min(12vh,6rem)] sm:p-6 sm:pt-[min(14vh,8rem)]"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-atelier-dialog="command-palette"
        data-testid="command-palette"
        onKeyDown={onKeyDown}
        className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-neutral-700/80 bg-neutral-900/95 text-neutral-100 shadow-2xl shadow-black/60 backdrop-blur-xl"
      >
        <header className="border-b border-neutral-800 px-4 pt-4 sm:px-5">
          <h2 id={titleId} className="mb-2 text-sm font-semibold text-neutral-200">{copy.title}</h2>
          <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-neutral-700/80 bg-neutral-950/60 px-3 focus-within:border-sky-400/70 sm:gap-3">
            <Search aria-hidden="true" className="size-4 shrink-0 text-sky-300" />
            <input
              ref={inputRef}
              role="combobox"
              aria-label={copy.searchPlaceholder}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={selected ? listId + '-option-' + selectedIndex : undefined}
              data-testid="command-palette-input"
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              placeholder={copy.searchPlaceholder}
              className="h-11 min-w-0 flex-1 bg-transparent text-sm text-neutral-100 outline-none placeholder:text-neutral-400"
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button
                type="button"
                aria-label={copy.clearSearch}
                title={copy.clearSearch}
                onClick={() => {
                  changeQuery('');
                  inputRef.current?.focus();
                }}
                className="grid size-7 shrink-0 place-items-center rounded-md text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
            <button
              type="button"
              aria-label={copy.close}
              title={copy.close}
              onClick={onClose}
              className={KEY_CLASS + ' shrink-0 hover:bg-neutral-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400'}
            >
              <kbd>Esc</kbd>
            </button>
          </div>

          <div role="group" aria-label={copy.categoryFilter} className="flex gap-1.5 overflow-x-auto py-3">
            {(['all', ...categories] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeCategory === id}
                onClick={(event) => {
                  setCategory(id);
                  setSelectedId(null);
                  if (event.detail > 0) inputRef.current?.focus({ preventScroll: true });
                }}
                className={[
                  'shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400',
                  activeCategory === id
                    ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                    : 'border-neutral-700/80 text-neutral-300 hover:bg-neutral-800 hover:text-white',
                ].join(' ')}
              >
                {copy.categories[id]}
              </button>
            ))}
          </div>
        </header>

        <div
          id={listId}
          role="listbox"
          aria-label={copy.results}
          className="max-h-[min(54vh,25rem)] min-h-0 overflow-y-auto overscroll-contain p-2 sm:p-3"
        >
          {results.map((item, index) => {
            const Icon = CATEGORY_ICONS[item.category];
            const isSelected = index === selectedIndex;
            const status = item.category === 'panel' && item.active !== undefined
              ? (item.active ? copy.on : copy.off)
              : item.active ? copy.active : undefined;
            return (
              <div
                key={item.id}
                id={listId + '-option-' + index}
                ref={isSelected ? optionRef : undefined}
                role="option"
                aria-selected={isSelected}
                data-testid={'command-palette-item-' + item.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => execute(item)}
                className={[
                  'flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-2.5 py-1.5 sm:px-3',
                  isSelected ? 'border-sky-400/30 bg-sky-400/10' : 'border-transparent hover:bg-neutral-800/75',
                ].join(' ')}
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-neutral-800/90 text-sky-200">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{item.label}</span>
                    {status && (
                      <span className="inline-flex shrink-0" title={status}>
                        <span aria-hidden="true" className={'size-1.5 rounded-full ' + (item.active ? 'bg-emerald-400' : 'bg-neutral-600')} />
                        <span className="sr-only">{status}</span>
                      </span>
                    )}
                    {emptyQuery && recent.has(item.id) && (
                      <span className="shrink-0 rounded bg-sky-400/10 px-1.5 py-0.5 text-[10px] text-sky-200">{copy.recent}</span>
                    )}
                  </div>
                  {item.description && <p className="truncate text-xs text-neutral-400">{item.description}</p>}
                </div>
                <div className="flex max-w-[38%] shrink-0 flex-wrap items-center justify-end gap-1 sm:max-w-none sm:gap-2">
                  <span className="max-w-full truncate rounded-full border border-neutral-700/80 px-2 py-0.5 text-[11px] text-neutral-300">
                    {item.categoryLabel}
                  </span>
                  {item.shortcut && <kbd className={KEY_CLASS + ' max-w-full truncate'}>{item.shortcut}</kbd>}
                </div>
              </div>
            );
          })}
        </div>
        {results.length === 0 && (
          <div role="status" className="flex flex-col items-center gap-2 px-6 pb-10 pt-5 text-center text-sm text-neutral-400">
            <Aperture aria-hidden="true" className="size-6 text-neutral-500" />
            {copy.empty}
          </div>
        )}

        <footer className="flex flex-wrap gap-x-4 gap-y-2 border-t border-neutral-800 px-4 py-3 text-xs text-neutral-400 sm:px-5">
          <span className="flex items-center gap-1.5"><kbd className={KEY_CLASS}>↑ ↓</kbd>{copy.navigate}</span>
          <span className="flex items-center gap-1.5"><kbd className={KEY_CLASS}>Enter</kbd>{copy.run}</span>
          <span className="flex items-center gap-1.5"><kbd className={KEY_CLASS}>Esc</kbd>{copy.close}</span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export function CommandPaletteModal({ open, ...props }: CommandPaletteModalProps) {
  const { t } = useI18n();
  const locked = useIsCanvasBusyLocked();
  const busy = locked || props.context.isBusy;
  const { onClose } = props;

  useEffect(() => {
    if (open && busy) onClose();
  }, [open, busy, onClose]);

  if (!open || typeof document === 'undefined') return null;
  if (busy) return <span role="status" className="sr-only">{t.commandPalette.busy}</span>;
  return <PaletteDialog {...props} />;
}
