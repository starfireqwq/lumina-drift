import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, RotateCw, ShieldAlert, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useCanvasBusyLock } from '../hooks/useCanvasBusyLock';
import {
  canvasBusyLock,
  resolveBusyLockKeyAction,
} from '../services/canvasBusyLock';

/**
 * Global input-blocking barrier and progress overlay backed by `CanvasBusyLock`.
 * Captures keyboard shortcuts and drop events at the window capture phase and shields
 * the workspace with a translucent `pointer-events-auto` barrier plus a timeout escape hatch.
 */
export const CanvasBusyOverlay: React.FC = () => {
  const { t } = useI18n();
  const snapshot = useCanvasBusyLock();

  useEffect(() => {
    if (!snapshot.locked) return;

    // Blur focused workspace controls so held/pressed keys cannot trigger stale buttons.
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && !activeEl.closest('[data-busy-lock-overlay="true"], [data-atelier-dialog]')) {
      activeEl.blur?.();
    }

    const onKeyEvent = (e: KeyboardEvent) => {
      if (document.querySelector('[data-atelier-dialog]')) return;
      const target = e.target as HTMLElement | null;
      const insideOverlay = Boolean(target?.closest?.('[data-busy-lock-overlay="true"]'));
      const current = canvasBusyLock.getSnapshot();
      const action = resolveBusyLockKeyAction({
        locked: current.locked,
        timedOut: current.timedOut,
        canCancel: Boolean(current.primary?.canCancel),
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        targetInsideOverlay: insideOverlay,
      });
      if (action === 'allow') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (action === 'cancel-escape' && e.type === 'keydown' && !e.repeat) {
        canvasBusyLock.triggerCancel();
      }
    };

    const onDragDrop = (e: DragEvent) => {
      if (!canvasBusyLock.isLocked()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };

    const onWheel = (e: WheelEvent) => {
      if (!canvasBusyLock.isLocked()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    window.addEventListener('keydown', onKeyEvent, true);
    window.addEventListener('keyup', onKeyEvent, true);
    window.addEventListener('keypress', onKeyEvent, true);
    window.addEventListener('dragover', onDragDrop, true);
    window.addEventListener('drop', onDragDrop, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });

    return () => {
      window.removeEventListener('keydown', onKeyEvent, true);
      window.removeEventListener('keyup', onKeyEvent, true);
      window.removeEventListener('keypress', onKeyEvent, true);
      window.removeEventListener('dragover', onDragDrop, true);
      window.removeEventListener('drop', onDragDrop, true);
      window.removeEventListener('wheel', onWheel, true);
    };
  }, [snapshot.locked]);

  if (!snapshot.locked || !snapshot.primary) return null;

  const { primary, timedOut } = snapshot;
  const stageText = t.busyLock.stages[primary.messageKey] ?? t.busyLock.title;
  const hasPercent = primary.progress !== null;
  const progressText = hasPercent ? `${stageText} ${primary.progress}%` : stageText;
  const showDirectCancel = !timedOut && primary.canCancel && primary.reason === 'export-critical';

  const blockBackdropEvent = (e: React.SyntheticEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('button')) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-busy="true"
      aria-live="polite"
      aria-label={progressText}
      data-testid="canvas-busy-overlay"
      data-busy-lock-overlay="true"
      data-busy-reason={primary.reason}
      data-busy-progress={hasPercent ? String(primary.progress) : 'indeterminate'}
      data-busy-timed-out={timedOut ? 'true' : 'false'}
      onPointerDown={blockBackdropEvent}
      onPointerMove={blockBackdropEvent}
      onPointerUp={blockBackdropEvent}
      onMouseDown={blockBackdropEvent}
      onClick={blockBackdropEvent}
      onContextMenu={blockBackdropEvent}
      onDragOver={blockBackdropEvent}
      onDrop={blockBackdropEvent}
      className="pointer-events-auto fixed inset-0 z-[95] flex select-none items-center justify-center bg-neutral-950/55 px-4 backdrop-blur-[2px]"
    >
      <div className="atelier-popover w-full max-w-md rounded-2xl border border-neutral-700/80 bg-neutral-900/95 p-5 text-neutral-100 shadow-2xl">
        {primary.picture && (
          <img src={primary.picture} alt="" draggable={false} data-testid="canvas-busy-picture"
            className="mx-auto mb-4 block max-h-[45vh] w-auto max-w-full rounded-lg border border-neutral-700/80 object-contain" />
        )}
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-400/30">
            {timedOut ? (
              <AlertTriangle className="h-5 w-5 text-amber-400" aria-hidden="true" />
            ) : (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="truncate text-sm font-semibold text-white" data-testid="canvas-busy-stage">
                {progressText}
              </h2>
              {hasPercent && (
                <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-indigo-300">
                  {primary.progress}%
                </span>
              )}
            </div>
            {primary.detail && (
              <p className="mt-0.5 truncate text-xs text-neutral-300" title={primary.detail}>
                {primary.detail}
              </p>
            )}
            <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-neutral-400">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-indigo-400/80" aria-hidden="true" />
              <span>{t.busyLock.inputLockedHint}</span>
            </p>
          </div>
        </div>

        {/* Progress Bar */}
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={hasPercent ? primary.progress! : undefined}
          className="mt-4 h-2 w-full overflow-hidden rounded-full bg-neutral-800"
        >
          {hasPercent ? (
            <div
              className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-sky-400 to-indigo-400 transition-[width] duration-150 ease-out"
              style={{ width: `${Math.max(4, primary.progress!)}%` }}
            />
          ) : (
            <div className="h-full w-2/5 animate-pulse rounded-full bg-gradient-to-r from-indigo-500 via-sky-400 to-indigo-500" />
          )}
        </div>

        {/* Direct cancel button for user-cancellable long exports */}
        {showDirectCancel && (
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              data-testid="canvas-busy-cancel"
              onClick={() => canvasBusyLock.triggerCancel()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.busyLock.cancelOperation}</span>
            </button>
          </div>
        )}

        {/* Timeout escape hatch */}
        {timedOut && (
          <div
            data-testid="canvas-busy-timeout-banner"
            className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100"
          >
            <div className="font-semibold text-amber-200">{t.busyLock.timeoutTitle}</div>
            <p className="mt-1 text-[11px] leading-relaxed text-amber-200/85">
              {t.busyLock.timeoutHint}
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              {primary.canRetry && (
                <button
                  type="button"
                  data-testid="canvas-busy-retry"
                  onClick={() => canvasBusyLock.triggerRetry()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.busyLock.retry}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="canvas-busy-cancel"
                onClick={() => canvasBusyLock.triggerCancel()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-neutral-900/80 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-neutral-800"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.busyLock.cancel}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
