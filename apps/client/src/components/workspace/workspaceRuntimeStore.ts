import React, { useMemo, useSyncExternalStore } from 'react';
import {
  getMemoryTelemetrySnapshot,
  publishMemoryTelemetry,
  subscribeMemoryTelemetry,
  type MemoryTelemetrySnapshot,
} from '../../services/performanceSettings';

export interface CursorTelemetrySnapshot {
  x: number;
  y: number;
  pressure: number;
  pointerType: string;
  visible: boolean;
}

export interface SaveProgressSnapshot {
  active: boolean;
  stage: 'prepare' | 'layers' | 'preview' | 'zip' | 'write' | 'idle';
  done: number;
  total: number;
  percent: number;
  label?: string;
}

const DEFAULT_CURSOR_TELEMETRY: CursorTelemetrySnapshot = Object.freeze({
  x: 0,
  y: 0,
  pressure: 0,
  pointerType: 'mouse',
  visible: false,
});

const DEFAULT_SAVE_PROGRESS: SaveProgressSnapshot = Object.freeze({
  active: false,
  stage: 'idle',
  done: 0,
  total: 0,
  percent: 0,
});

type Listener = () => void;

/**
 * High-frequency runtime state store for CanvasWorkspace backed by `useSyncExternalStore`.
 * Isolates frame-by-frame animation ticks, pointer telemetry, save progress, and live
 * memory stats into independent subscription slices so updating any high-frequency value
 * never triggers top-level CanvasWorkspace reconciliation.
 */
export class WorkspaceRuntimeStore {
  private animFrame = 0;
  private animPlaying = false;
  private cursorTelemetry: CursorTelemetrySnapshot = DEFAULT_CURSOR_TELEMETRY;
  private saveProgress: SaveProgressSnapshot = DEFAULT_SAVE_PROGRESS;

  private readonly animFrameListeners = new Set<Listener>();
  private readonly animPlayingListeners = new Set<Listener>();
  private readonly cursorListeners = new Set<Listener>();
  private readonly saveProgressListeners = new Set<Listener>();

  private emit(set: Set<Listener>) {
    for (const cb of set) cb();
  }

  public getAnimFrame = (): number => this.animFrame;

  public setAnimFrame = (frame: number): void => {
    const next = Number.isFinite(frame) ? frame : 0;
    if (next === this.animFrame) return;
    this.animFrame = next;
    this.emit(this.animFrameListeners);
  };

  public subscribeAnimFrame = (listener: Listener): (() => void) => {
    this.animFrameListeners.add(listener);
    return () => {
      this.animFrameListeners.delete(listener);
    };
  };

  public getAnimPlaying = (): boolean => this.animPlaying;

  public setAnimPlaying = (playing: boolean): void => {
    const next = Boolean(playing);
    if (next === this.animPlaying) return;
    this.animPlaying = next;
    this.emit(this.animPlayingListeners);
  };

  public subscribeAnimPlaying = (listener: Listener): (() => void) => {
    this.animPlayingListeners.add(listener);
    return () => {
      this.animPlayingListeners.delete(listener);
    };
  };

  public getCursorTelemetry = (): CursorTelemetrySnapshot => this.cursorTelemetry;

  public setCursorTelemetry = (patch: Partial<CursorTelemetrySnapshot>): void => {
    const prev = this.cursorTelemetry;
    const next: CursorTelemetrySnapshot = {
      x: patch.x ?? prev.x,
      y: patch.y ?? prev.y,
      pressure: patch.pressure ?? prev.pressure,
      pointerType: patch.pointerType ?? prev.pointerType,
      visible: patch.visible ?? prev.visible,
    };
    if (
      next.x === prev.x &&
      next.y === prev.y &&
      next.pressure === prev.pressure &&
      next.pointerType === prev.pointerType &&
      next.visible === prev.visible
    ) {
      return;
    }
    this.cursorTelemetry = next;
    this.emit(this.cursorListeners);
  };

  public subscribeCursorTelemetry = (listener: Listener): (() => void) => {
    this.cursorListeners.add(listener);
    return () => {
      this.cursorListeners.delete(listener);
    };
  };

  public getSaveProgress = (): SaveProgressSnapshot => this.saveProgress;

  public setSaveProgress = (next: SaveProgressSnapshot | null): void => {
    const resolved = next ?? DEFAULT_SAVE_PROGRESS;
    const prev = this.saveProgress;
    if (
      resolved.active === prev.active &&
      resolved.stage === prev.stage &&
      resolved.done === prev.done &&
      resolved.total === prev.total &&
      resolved.percent === prev.percent &&
      resolved.label === prev.label
    ) {
      return;
    }
    this.saveProgress = resolved;
    this.emit(this.saveProgressListeners);
  };

  public subscribeSaveProgress = (listener: Listener): (() => void) => {
    this.saveProgressListeners.add(listener);
    return () => {
      this.saveProgressListeners.delete(listener);
    };
  };

  public getMemoryStats = (): MemoryTelemetrySnapshot => getMemoryTelemetrySnapshot();

  public setMemoryStats = (patch: Partial<MemoryTelemetrySnapshot>): MemoryTelemetrySnapshot =>
    publishMemoryTelemetry(patch);

  public subscribeMemoryStats = (listener: Listener): (() => void) =>
    subscribeMemoryTelemetry(listener);

  public resetRuntimeSlices(): void {
    this.setAnimFrame(0);
    this.setAnimPlaying(false);
    this.setCursorTelemetry(DEFAULT_CURSOR_TELEMETRY);
    this.setSaveProgress(DEFAULT_SAVE_PROGRESS);
  }
}

export const workspaceRuntimeStore = new WorkspaceRuntimeStore();

export function useWorkspaceAnimFrame(store: WorkspaceRuntimeStore = workspaceRuntimeStore): number {
  return useSyncExternalStore(store.subscribeAnimFrame, store.getAnimFrame, store.getAnimFrame);
}

export function useWorkspaceAnimPlaying(store: WorkspaceRuntimeStore = workspaceRuntimeStore): boolean {
  return useSyncExternalStore(store.subscribeAnimPlaying, store.getAnimPlaying, store.getAnimPlaying);
}

export function useWorkspaceCursorTelemetry(
  store: WorkspaceRuntimeStore = workspaceRuntimeStore,
): CursorTelemetrySnapshot {
  return useSyncExternalStore(store.subscribeCursorTelemetry, store.getCursorTelemetry, store.getCursorTelemetry);
}

export function createCursorSelectorSnapshot<T>(select: (snapshot: CursorTelemetrySnapshot) => T) {
  let previousSnapshot: CursorTelemetrySnapshot | undefined;
  let previousSelection: T;

  return (snapshot: CursorTelemetrySnapshot): T => {
    if (snapshot !== previousSnapshot) {
      previousSelection = select(snapshot);
      previousSnapshot = snapshot;
    }
    return previousSelection;
  };
}

export function useWorkspaceCursorTelemetrySelector<T>(
  select: (snapshot: CursorTelemetrySnapshot) => T,
  store = workspaceRuntimeStore,
): T {
  const getSnapshot = useMemo(() => {
    const selectSnapshot = createCursorSelectorSnapshot(select);
    return () => selectSnapshot(store.getCursorTelemetry());
  }, [select, store]);

  return useSyncExternalStore(store.subscribeCursorTelemetry, getSnapshot, getSnapshot);
}

export function useWorkspaceSaveProgress(
  store: WorkspaceRuntimeStore = workspaceRuntimeStore,
): SaveProgressSnapshot {
  return useSyncExternalStore(store.subscribeSaveProgress, store.getSaveProgress, store.getSaveProgress);
}

export function useWorkspaceMemoryStats(
  store: WorkspaceRuntimeStore = workspaceRuntimeStore,
): MemoryTelemetrySnapshot {
  return useSyncExternalStore(store.subscribeMemoryStats, store.getMemoryStats, store.getMemoryStats);
}

/** Subscribes only to `animFrame` + `animPlaying` inside a leaf render boundary. */
export const WorkspaceAnimRuntimeConsumer: React.FC<{
  children: (state: { animFrame: number; animPlaying: boolean }) => React.ReactNode;
}> = React.memo(({ children }) => {
  const animFrame = useWorkspaceAnimFrame();
  const animPlaying = useWorkspaceAnimPlaying();
  return React.createElement(React.Fragment, null, children({ animFrame, animPlaying }));
});
WorkspaceAnimRuntimeConsumer.displayName = 'WorkspaceAnimRuntimeConsumer';

/** Subscribes only to `animPlaying` inside a leaf render boundary. */
export const WorkspaceAnimPlayingConsumer: React.FC<{
  children: (animPlaying: boolean) => React.ReactNode;
}> = React.memo(({ children }) => {
  const animPlaying = useWorkspaceAnimPlaying();
  return React.createElement(React.Fragment, null, children(animPlaying));
});
WorkspaceAnimPlayingConsumer.displayName = 'WorkspaceAnimPlayingConsumer';
