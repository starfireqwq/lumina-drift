import { useCallback, useEffect, type MutableRefObject, type SyntheticEvent } from 'react';
import { canvasBusyLock } from '../../services/canvasBusyLock';

export interface WorkspaceBusyLockGuardOptions {
  autoActionBusyRef: MutableRefObject<boolean>;
  webglRecoveryCanvasIdRef: MutableRefObject<string | null>;
  activeCanvasId?: string | null;
  onLockEntered: () => void;
}

export interface WorkspaceBusyLockGuard {
  isWorkspaceInputBlocked: () => boolean;
  blockCanvasInputDuringBusy: (event: SyntheticEvent) => void;
}

/**
 * Pure helper evaluating whether canvas interactions must be suppressed due to
 * busy-lock, auto-action playback, or active WebGL recovery.
 */
export function evaluateWorkspaceInputBlocked(params: {
  autoActionBusy: boolean;
  busyLocked: boolean;
  webglRecoveryCanvasId?: string | null;
  activeCanvasId?: string | null;
}): boolean {
  if (params.autoActionBusy || params.busyLocked) return true;
  if (params.webglRecoveryCanvasId && params.activeCanvasId) {
    return params.webglRecoveryCanvasId === params.activeCanvasId;
  }
  return Boolean(params.webglRecoveryCanvasId && !params.activeCanvasId);
}

/**
 * Bridges Phase 0 `canvasBusyLock` into CanvasWorkspace:
 * - Subscribes to lock acquisition transitions to immediately cancel active strokes,
 *   reset pointer/pan states, close transient popups, and pause playback.
 * - Exposes consistent input-blocking helpers for pointer, drag/drop, and context-menu handlers.
 */
export function useWorkspaceBusyLockGuard(
  options: WorkspaceBusyLockGuardOptions,
): WorkspaceBusyLockGuard {
  const { autoActionBusyRef, webglRecoveryCanvasIdRef, activeCanvasId, onLockEntered } = options;

  useEffect(() => {
    let wasLocked = canvasBusyLock.isLocked();
    return canvasBusyLock.subscribe(() => {
      const locked = canvasBusyLock.isLocked();
      if (locked && !wasLocked) {
        onLockEntered();
      }
      wasLocked = locked;
    });
  }, [onLockEntered]);

  const isWorkspaceInputBlocked = useCallback(() => {
    return evaluateWorkspaceInputBlocked({
      autoActionBusy: autoActionBusyRef.current,
      busyLocked: canvasBusyLock.isLocked(),
      webglRecoveryCanvasId: webglRecoveryCanvasIdRef.current,
      activeCanvasId,
    });
  }, [autoActionBusyRef, webglRecoveryCanvasIdRef, activeCanvasId]);

  const blockCanvasInputDuringBusy = useCallback(
    (event: SyntheticEvent) => {
      if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) return;
      event.preventDefault();
      event.stopPropagation();
    },
    [autoActionBusyRef],
  );

  return {
    isWorkspaceInputBlocked,
    blockCanvasInputDuringBusy,
  };
}
