/**
 * 歷史紀錄 (History): the painter's own undo steps as a timeline. A click on an earlier step undoes
 * back to it, a click on a dimmed (undone) step redoes up to it; the bottom shows what the history
 * holds in memory against its budget. Other painters' steps are never listed (scoped undo).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import {
  Box, Camera, Film, Flag, Grid3X3, Palette, History, Move, PaintBucket, Pencil, Plus, Puzzle, Settings2, SlidersHorizontal,
  Layers, Sparkles, Spline, SquareDashed, StickyNote, Trash2, Type, WandSparkles, Paintbrush, Ruler, Scaling,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import type { ScopedUndoManager, UndoLabelKey } from '../engine/ScopedUndoManager';
import {
  buildHistoryRows,
  currentHistoryRow,
  formatHistoryBytes,
  formatHistoryTime,
  planHistoryJump,
  type HistoryJumpPlan,
} from './workspace/historyTimeline';

export interface HistoryPanelProps {
  manager: ScopedUndoManager;
  /** Whose steps are listed (scoped undo: only your own) */
  userId?: string;
  /** An undo / redo is running: rows wait */
  busy?: boolean;
  /** Read-only viewers and guests list nothing they could jump to */
  disabled?: boolean;
  onJump: (plan: HistoryJumpPlan) => void;
}

const OP_ICONS: Record<UndoLabelKey, ReactNode> = {
  stroke: <Paintbrush className="h-3 w-3" aria-hidden />,
  vector: <Spline className="h-3 w-3" aria-hidden />,
  text: <Type className="h-3 w-3" aria-hidden />,
  fill: <PaintBucket className="h-3 w-3" aria-hidden />,
  smartFill: <WandSparkles className="h-3 w-3" aria-hidden />,
  filter: <Sparkles className="h-3 w-3" aria-hidden />,
  adjustment: <SlidersHorizontal className="h-3 w-3" aria-hidden />,
  transform: <Move className="h-3 w-3" aria-hidden />,
  selection: <SquareDashed className="h-3 w-3" aria-hidden />,
  layerCreate: <Plus className="h-3 w-3" aria-hidden />,
  layerDelete: <Trash2 className="h-3 w-3" aria-hidden />,
  layerProps: <Settings2 className="h-3 w-3" aria-hidden />,
  layerOrder: <Layers className="h-3 w-3" aria-hidden />,
  scene3d: <Box className="h-3 w-3" aria-hidden />,
  snapshot: <Camera className="h-3 w-3" aria-hidden />,
  pixelEdit: <Grid3X3 className="h-3 w-3" aria-hidden />,
  plugin: <Puzzle className="h-3 w-3" aria-hidden />,
  timeline: <Film className="h-3 w-3" aria-hidden />,
  paint3d: <Paintbrush className="h-3 w-3" aria-hidden />,
  paper: <StickyNote className="h-3 w-3" aria-hidden />,
  canvasSize: <Scaling className="h-3 w-3" aria-hidden />,
  ruler: <Ruler className="h-3 w-3" aria-hidden />,
  swatches: <Palette className="h-3 w-3" aria-hidden />,
  edit: <Pencil className="h-3 w-3" aria-hidden />,
};

export function HistoryPanel({ manager, userId, busy = false, disabled = false, onJump }: HistoryPanelProps) {
  const { t, language } = useI18n();
  const labels = t.history;
  const revision = useSyncExternalStore(manager.subscribe, manager.getRevision, manager.getRevision);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snapshot = useMemo(() => manager.getHistorySnapshot(userId), [manager, userId, revision]);
  const rows = buildHistoryRows(snapshot);
  const current = currentHistoryRow(snapshot);
  const listRef = useRef<HTMLDivElement>(null);
  const opLabel = (key: string) => (labels.ops as Record<string, string>)[key] ?? labels.ops.edit;

  // Keep the current step in sight as the history grows or a jump lands
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [current, revision]);

  const { usedBytes, budgetBytes } = snapshot.memory;
  const usage = budgetBytes > 0 ? Math.min(1, usedBytes / budgetBytes) : 0;
  const jumpable = !busy && !disabled;

  return (
    <div data-testid="history-panel" data-history-current={current} data-history-undo={snapshot.undo.length}
      data-history-redo={snapshot.redo.length} aria-busy={busy}
      className="flex h-full min-h-[160px] w-full min-w-0 flex-col bg-atelier-panel text-xs">
      <div ref={listRef} role="listbox" aria-label={labels.listAria} data-testid="history-list"
        className="atelier-history-list min-h-0 flex-1 overflow-y-auto overscroll-contain py-0.5">
        {rows.map((row) => {
          const isCurrent = row.index === current;
          const state = isCurrent ? 'current' : row.kind;
          const entry = row.kind === 'origin' ? null : row.entry;
          const label = entry ? opLabel(entry.labelKey) : labels.origin;
          const time = entry ? formatHistoryTime(entry.timestamp, language) : '';
          const title = entry?.desc && entry.desc !== label ? `${label} · ${entry.desc}` : label;
          return (
            <button key={entry?.id ?? 'origin'} type="button" role="option" aria-selected={isCurrent}
              aria-current={isCurrent ? 'step' : undefined} data-testid={`history-row-${row.index}`} data-history-state={state}
              disabled={!jumpable || isCurrent}
              title={isCurrent ? `${title} (${labels.current})` : `${title} — ${labels.jumpHint}`}
              onClick={() => onJump(planHistoryJump(snapshot, row.index))}
              className={`atelier-history-row group relative flex h-7 w-full min-w-0 items-center gap-1.5 border-l-2 px-2 text-left transition-colors ${
                isCurrent
                  ? 'border-indigo-400 bg-indigo-500/20 text-indigo-50'
                  : row.kind === 'undone'
                    ? 'border-transparent text-neutral-500 enabled:hover:bg-neutral-800/70 enabled:hover:text-neutral-300'
                    : 'border-transparent text-neutral-200 enabled:hover:bg-neutral-800/70'
              } disabled:cursor-default`}>
              <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded ${row.kind === 'undone' ? 'opacity-60' : 'text-indigo-300'}`}>
                {entry ? OP_ICONS[entry.labelKey as UndoLabelKey] ?? OP_ICONS.edit : <Flag className="h-3 w-3" aria-hidden />}
              </span>
              <span className={`min-w-0 flex-1 truncate ${row.kind === 'undone' ? 'line-through decoration-neutral-600' : ''}`}>
                {label}
                {entry?.layerName && <span className="ml-1 text-[10px] text-neutral-500">· {entry.layerName}</span>}
              </span>
              {entry && entry.opCount > 1 && <span className="shrink-0 rounded bg-neutral-800 px-1 text-[9px] tabular-nums text-neutral-400">×{entry.opCount}</span>}
              {time && <span className="shrink-0 text-[10px] tabular-nums text-neutral-500">{time}</span>}
              {entry && <span className="w-12 shrink-0 text-right text-[10px] tabular-nums text-neutral-500">{formatHistoryBytes(entry.bytes)}</span>}
            </button>
          );
        })}
        {rows.length === 1 && (
          <div data-testid="history-empty" className="flex flex-col items-center gap-1 px-3 py-4 text-center text-[11px] text-neutral-500">
            <History className="h-4 w-4 opacity-60" aria-hidden />
            <span>{labels.empty}</span>
          </div>
        )}
      </div>
      <div className="atelier-history-footer relative shrink-0 space-y-1 border-t border-atelier-border px-2 py-1.5" data-testid="history-footer">
        <div className="flex min-w-0 items-center justify-between gap-2 text-[10px] text-neutral-400">
          <span className="min-w-0 truncate" data-testid="history-steps">
            {labels.steps.replace('{undo}', String(snapshot.undo.length)).replace('{redo}', String(snapshot.redo.length))}
          </span>
          {busy && <span className="shrink-0 text-indigo-300" role="status">{labels.busy}</span>}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-800" aria-hidden>
            <div className={`h-full rounded-full transition-[width] duration-300 ${usage > 0.85 ? 'bg-amber-400' : 'bg-indigo-400'}`}
              style={{ width: `${Math.max(usage > 0 ? 2 : 0, Math.round(usage * 100))}%` }} />
          </div>
          <span data-testid="history-memory" className="shrink-0 tabular-nums text-[10px] text-neutral-400">
            {labels.memory.replace('{used}', formatHistoryBytes(usedBytes)).replace('{budget}', formatHistoryBytes(budgetBytes))}
          </span>
        </div>
      </div>
    </div>
  );
}
