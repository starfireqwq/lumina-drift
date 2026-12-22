import React from 'react';
import { useI18n } from '../context/I18nContext';
import type { usePixelTask } from '../hooks/usePixelTask';

type PixelTask = ReturnType<typeof usePixelTask>;

/** What the button that started the work says meanwhile; null when it is not running */
export const pixelTaskLabel = ({ busy, progress }: PixelTask, working: string): string | null =>
  (!busy ? null : progress === null ? working : `${working} ${Math.round(progress * 100)}%`);

/** Progress with a cancel button once the work takes a while, or why it did not finish */
export const PixelTaskNote: React.FC<{ task: PixelTask; className?: string }> = ({ task, className = '' }) => {
  const { t } = useI18n();
  if (task.problem) {
    return (
      <p role="alert" data-testid="pixel-task-problem" className={`text-[11px] leading-relaxed text-rose-300 ${className}`}>
        {t.toolsM6.taskFailed.replace('{reason}', task.problem)}
      </p>
    );
  }
  if (!task.busy || task.progress === null) return <div className={className} />;
  return (
    <div data-testid="pixel-task-progress" className={`flex items-center gap-2 ${className}`}>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(task.progress * 100)}
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-800">
        <div className="h-full rounded-full bg-indigo-500 transition-[width] duration-150" style={{ width: `${Math.max(3, task.progress * 100)}%` }} />
      </div>
      <button type="button" data-testid="pixel-task-cancel" onClick={task.cancel}
        className="shrink-0 rounded-md border border-neutral-700 bg-neutral-800 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700">
        {t.common.cancel}
      </button>
    </div>
  );
};
