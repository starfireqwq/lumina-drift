/**
 * History panel (可視化歷史紀錄) logic: the rows of the timeline, which way and how far a click on a
 * row jumps, and a jump runner that checks every single step so a step it may not undo (another
 * painter's layer by now) never makes it run past the row that was clicked.
 */
import type { UndoHistoryEntry, UndoHistorySnapshot } from '../../engine/ScopedUndoManager';

export type HistoryRow =
  | { kind: 'origin'; index: 0 }
  | { kind: 'applied' | 'undone'; index: number; entry: UndoHistoryEntry };

export type HistoryDirection = 'undo' | 'redo';

export interface HistoryJumpPlan {
  direction: HistoryDirection | 'none';
  steps: number;
  /** The step that is the last applied one once the jump is done (null: the starting state) */
  targetId: string | null;
}

/** Row 0 = the state before the first step, then the applied steps, then the undone ones */
export function buildHistoryRows(snapshot: Pick<UndoHistorySnapshot, 'undo' | 'redo'>): HistoryRow[] {
  return [
    { kind: 'origin', index: 0 },
    ...snapshot.undo.map((entry, i) => ({ kind: 'applied' as const, index: i + 1, entry })),
    ...snapshot.redo.map((entry, i) => ({ kind: 'undone' as const, index: snapshot.undo.length + i + 1, entry })),
  ];
}

/** Index of the row that is the current state */
export const currentHistoryRow = (snapshot: Pick<UndoHistorySnapshot, 'undo'>) => snapshot.undo.length;

export function planHistoryJump(snapshot: Pick<UndoHistorySnapshot, 'undo' | 'redo'>, rowIndex: number): HistoryJumpPlan {
  const current = currentHistoryRow(snapshot);
  const last = snapshot.undo.length + snapshot.redo.length;
  const target = Math.max(0, Math.min(last, Math.floor(rowIndex)));
  const rows = buildHistoryRows(snapshot);
  const row = rows[target];
  const targetId = row.kind === 'origin' ? null : row.entry.id;
  if (target < current) return { direction: 'undo', steps: current - target, targetId };
  if (target > current) return { direction: 'redo', steps: target - current, targetId };
  return { direction: 'none', steps: 0, targetId };
}

export const isHistoryJumpDone = (snapshot: Pick<UndoHistorySnapshot, 'undo'>, plan: HistoryJumpPlan) =>
  (snapshot.undo.at(-1)?.id ?? null) === plan.targetId;

export interface HistoryJumpResult {
  done: boolean;
  /** Steps that really moved (a step put back after an unexpected move is not counted) */
  moved: number;
}

/**
 * Runs a planned jump one step at a time, telling each step which history entry it must move
 * (`expectedId`, passed on to undoGroup / redoGroup). A step that may not move any more (another
 * painter's layer by now) moves nothing, so the jump stops there instead of skipping past it to an
 * older step; the stacks keep their order.
 */
export async function runHistoryJump(
  plan: HistoryJumpPlan,
  readSnapshot: () => Pick<UndoHistorySnapshot, 'undo' | 'redo'>,
  step: (direction: HistoryDirection, expectedId: string) => Promise<unknown> | unknown,
): Promise<HistoryJumpResult> {
  if (plan.direction === 'none') return { done: isHistoryJumpDone(readSnapshot(), plan), moved: 0 };
  const direction = plan.direction;
  let moved = 0;
  for (let i = 0; i < plan.steps; i++) {
    const before = readSnapshot();
    if (isHistoryJumpDone(before, plan)) break;
    const expected = direction === 'undo' ? before.undo.at(-1)?.id : before.redo[0]?.id;
    if (!expected) break;
    await step(direction, expected);
    const after = readSnapshot();
    const movedId = direction === 'undo' ? after.redo[0]?.id : after.undo.at(-1)?.id;
    const stillThere = direction === 'undo' ? after.undo.length === before.undo.length : after.redo.length === before.redo.length;
    // Nothing moved (denied, or a failed commit rolled it back), or not the expected step: stop here
    if (stillThere || movedId !== expected) break;
    moved++;
  }
  return { done: isHistoryJumpDone(readSnapshot(), plan), moved };
}

export function formatHistoryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 100 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatHistoryTime(timestamp: number, locale?: string): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  try {
    return new Date(timestamp).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return new Date(timestamp).toISOString().slice(11, 19);
  }
}
