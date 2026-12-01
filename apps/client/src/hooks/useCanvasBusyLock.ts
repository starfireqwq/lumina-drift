import { useSyncExternalStore } from 'react';
import {
  canvasBusyLock,
  type CanvasBusyLock,
  type CanvasBusyLockSnapshot,
} from '../services/canvasBusyLock';

export function useCanvasBusyLock(lock: CanvasBusyLock = canvasBusyLock): CanvasBusyLockSnapshot {
  return useSyncExternalStore(lock.subscribe, lock.getSnapshot, lock.getSnapshot);
}

/**
 * Subscribes only to the boolean locked flag so panels/toolbars do not re-render
 * on every progress percentage tick.
 */
export function useIsCanvasBusyLocked(lock: CanvasBusyLock = canvasBusyLock): boolean {
  return useSyncExternalStore(lock.subscribe, lock.isLocked, lock.isLocked);
}
