export type CanvasBusyReason =
  | 'project-open'
  | 'image-import'
  | 'room-hydrate'
  | 'export-critical'
  | 'canvas-switch'
  | 'webgl-recovery';

export type CanvasBusyMessageKey =
  | 'projectOpen'
  | 'projectParse'
  | 'projectRestore'
  | 'imageImport'
  | 'roomHydrate'
  | 'roomReplay'
  | 'canvasSwitch'
  | 'exportCritical'
  | 'exportSave'
  | 'exportAnimation'
  | 'batchMigrate'
  | 'batchAutoAction'
  | 'celEdit'
  | 'webglRecovery';

export interface CanvasBusyEntry {
  readonly id: string;
  readonly reason: CanvasBusyReason;
  /** 0–100 when progress can be estimated, or null for indeterminate progress */
  readonly progress: number | null;
  readonly messageKey: CanvasBusyMessageKey;
  readonly detail?: string;
  /** The whole picture, small (data URL), to look at while its layers come in */
  readonly picture?: string;
  readonly startedAt: number;
  readonly timeoutMs: number;
  readonly canRetry: boolean;
  readonly canCancel: boolean;
}

export interface CanvasBusyLockSnapshot {
  readonly locked: boolean;
  readonly activeCount: number;
  readonly primary: CanvasBusyEntry | null;
  readonly entries: readonly CanvasBusyEntry[];
  readonly timedOut: boolean;
  readonly startedAt: number | null;
}

export interface CanvasBusyAcquireOptions {
  reason: CanvasBusyReason;
  messageKey?: CanvasBusyMessageKey;
  progress?: number | null;
  detail?: string;
  picture?: string;
  timeoutMs?: number;
  onRetry?: () => void;
  onCancel?: () => void;
}

export interface CanvasBusyUpdatePatch {
  progress?: number | null;
  messageKey?: CanvasBusyMessageKey;
  detail?: string;
  picture?: string;
  onRetry?: (() => void) | null;
  onCancel?: (() => void) | null;
}

export interface CanvasBusyHandle {
  readonly id: string;
  readonly reason: CanvasBusyReason;
  update(patch: CanvasBusyUpdatePatch): void;
  release(): void;
  isActive(): boolean;
}

export interface CanvasBusyClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>;
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => void;
}

interface InternalEntry {
  id: string;
  reason: CanvasBusyReason;
  progress: number | null;
  messageKey: CanvasBusyMessageKey;
  detail?: string;
  picture?: string;
  startedAt: number;
  timeoutMs: number;
  order: number;
  onRetry?: () => void;
  onCancel?: () => void;
}

const DEFAULT_MESSAGE_BY_REASON: Record<CanvasBusyReason, CanvasBusyMessageKey> = {
  'project-open': 'projectOpen',
  'image-import': 'imageImport',
  'room-hydrate': 'roomHydrate',
  'export-critical': 'exportCritical',
  'canvas-switch': 'canvasSwitch',
  'webgl-recovery': 'webglRecovery',
};

const DEFAULT_TIMEOUT_BY_REASON: Record<CanvasBusyReason, number> = {
  'project-open': 45_000,
  'image-import': 25_000,
  'room-hydrate': 15_000,
  'export-critical': 60_000,
  'canvas-switch': 12_000,
  'webgl-recovery': 15_000,
};

/** Higher number wins when multiple reentrant locks are held simultaneously. */
const PRIORITY_BY_REASON: Record<CanvasBusyReason, number> = {
  'project-open': 60,
  'image-import': 50,
  'export-critical': 45,
  'room-hydrate': 40,
  'canvas-switch': 30,
  'webgl-recovery': 20,
};

const EMPTY_SNAPSHOT: CanvasBusyLockSnapshot = Object.freeze({
  locked: false,
  activeCount: 0,
  primary: null,
  entries: Object.freeze([]),
  timedOut: false,
  startedAt: null,
});

function clampProgress(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampTimeout(value: number | undefined, reason: CanvasBusyReason): number {
  const fallback = DEFAULT_TIMEOUT_BY_REASON[reason];
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(50, Math.round(value));
}

function defaultClock(): CanvasBusyClock {
  return {
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
  };
}

function comparePriority(a: InternalEntry, b: InternalEntry): number {
  const pDiff = PRIORITY_BY_REASON[b.reason] - PRIORITY_BY_REASON[a.reason];
  if (pDiff !== 0) return pDiff;
  return b.order - a.order;
}

/**
 * Centralized, reentrant input-blocking barrier for critical loading, hydration,
 * import, canvas-switching, and export sections.
 */
export class CanvasBusyLock {
  private readonly clock: CanvasBusyClock;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly listeners = new Set<() => void>();
  private nextSeq = 1;
  private snapshot: CanvasBusyLockSnapshot = EMPTY_SNAPSHOT;
  private timeoutTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

  constructor(clock?: Partial<CanvasBusyClock>) {
    const base = defaultClock();
    this.clock = {
      now: clock?.now ?? base.now,
      setTimeout: clock?.setTimeout ?? base.setTimeout,
      clearTimeout: clock?.clearTimeout ?? base.clearTimeout,
    };
  }

  public isLocked = (): boolean => this.entries.size > 0;

  public hasReason = (reason: CanvasBusyReason): boolean => {
    for (const entry of this.entries.values()) {
      if (entry.reason === reason) return true;
    }
    return false;
  };

  public getSnapshot = (): CanvasBusyLockSnapshot => this.snapshot;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public acquire(options: CanvasBusyAcquireOptions): CanvasBusyHandle {
    const seq = this.nextSeq++;
    const id = `${options.reason}:${seq}`;
    const entry: InternalEntry = {
      id,
      reason: options.reason,
      progress: clampProgress(options.progress),
      messageKey: options.messageKey ?? DEFAULT_MESSAGE_BY_REASON[options.reason],
      detail: options.detail,
      picture: options.picture,
      startedAt: this.clock.now(),
      timeoutMs: clampTimeout(options.timeoutMs, options.reason),
      order: seq,
      onRetry: options.onRetry,
      onCancel: options.onCancel,
    };
    this.entries.set(id, entry);
    this.rebuildAndNotify();

    let released = false;
    return {
      id,
      reason: entry.reason,
      update: (patch: CanvasBusyUpdatePatch) => {
        if (released) return;
        const current = this.entries.get(id);
        if (!current) return;
        let changed = false;
        if ('progress' in patch) {
          const nextProgress = clampProgress(patch.progress);
          if (nextProgress !== current.progress) {
            current.progress = nextProgress;
            changed = true;
          }
        }
        if (patch.messageKey && patch.messageKey !== current.messageKey) {
          current.messageKey = patch.messageKey;
          changed = true;
        }
        if ('picture' in patch && patch.picture !== current.picture) {
          current.picture = patch.picture;
          changed = true;
        }
        if ('detail' in patch && patch.detail !== current.detail) {
          current.detail = patch.detail;
          changed = true;
        }
        if ('onRetry' in patch) {
          const nextRetry = patch.onRetry ?? undefined;
          if (nextRetry !== current.onRetry) {
            current.onRetry = nextRetry;
            changed = true;
          }
        }
        if ('onCancel' in patch) {
          const nextCancel = patch.onCancel ?? undefined;
          if (nextCancel !== current.onCancel) {
            current.onCancel = nextCancel;
            changed = true;
          }
        }
        if (changed) this.rebuildAndNotify();
      },
      release: () => {
        if (released) return;
        released = true;
        if (this.entries.delete(id)) {
          this.rebuildAndNotify();
        }
      },
      isActive: () => !released && this.entries.has(id),
    };
  }

  public async withLock<T>(
    options: CanvasBusyAcquireOptions,
    task: (handle: CanvasBusyHandle) => Promise<T>,
  ): Promise<T> {
    const handle = this.acquire(options);
    try {
      return await task(handle);
    } finally {
      handle.release();
    }
  }

  /**
   * Triggers retry on the primary active entry (resets its timeout clock or invokes
   * its registered retry callback).
   */
  public triggerRetry = (): boolean => {
    const primary = this.getPrimaryInternal();
    if (!primary) return false;
    const retryCb = primary.onRetry;
    primary.startedAt = this.clock.now();
    this.rebuildAndNotify();
    if (retryCb) {
      try {
        retryCb();
      } catch (err) {
        console.error('[CanvasBusyLock] Retry callback failed:', err);
      }
      return true;
    }
    return false;
  };

  /**
   * Safe escape hatch: invokes cancel callbacks on active entries and clears the lock
   * so network stalls or hung promises can never permanently freeze the workspace.
   */
  public triggerCancel = (): boolean => {
    if (this.entries.size === 0) return false;
    const cancelCallbacks: Array<() => void> = [];
    for (const entry of this.entries.values()) {
      if (entry.onCancel) cancelCallbacks.push(entry.onCancel);
    }
    this.entries.clear();
    this.rebuildAndNotify();
    for (const cb of cancelCallbacks) {
      try {
        cb();
      } catch (err) {
        console.error('[CanvasBusyLock] Cancel callback failed:', err);
      }
    }
    return true;
  };

  public forceReleaseAll = (): void => {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.rebuildAndNotify();
  };

  private getPrimaryInternal(): InternalEntry | null {
    if (this.entries.size === 0) return null;
    const sorted = Array.from(this.entries.values()).sort(comparePriority);
    return sorted[0] ?? null;
  }

  private clearTimer(): void {
    if (this.timeoutTimer !== null) {
      this.clock.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  private scheduleTimeoutCheck(): void {
    this.clearTimer();
    if (this.entries.size === 0) return;
    const now = this.clock.now();
    let nextDue = Infinity;
    for (const entry of this.entries.values()) {
      const due = entry.startedAt + entry.timeoutMs;
      if (due <= now) {
        // Already timed out; no need to schedule further for this entry
        continue;
      }
      if (due < nextDue) nextDue = due;
    }
    if (!Number.isFinite(nextDue)) return;
    const delay = Math.max(10, nextDue - now + 5);
    this.timeoutTimer = this.clock.setTimeout(() => {
      this.timeoutTimer = null;
      this.rebuildAndNotify();
    }, delay);
  }

  private rebuildAndNotify(): void {
    if (this.entries.size === 0) {
      this.clearTimer();
      if (this.snapshot !== EMPTY_SNAPSHOT) {
        this.snapshot = EMPTY_SNAPSHOT;
        this.emit();
      }
      return;
    }

    const now = this.clock.now();
    const sorted = Array.from(this.entries.values()).sort(comparePriority);
    let timedOut = false;
    let earliestStart = Infinity;
    for (const entry of sorted) {
      if (entry.startedAt < earliestStart) earliestStart = entry.startedAt;
      if (now - entry.startedAt >= entry.timeoutMs) timedOut = true;
    }
    const frozenEntries: CanvasBusyEntry[] = sorted.map((entry) =>
      Object.freeze({
        id: entry.id,
        reason: entry.reason,
        progress: entry.progress,
        messageKey: entry.messageKey,
        detail: entry.detail,
        picture: entry.picture,
        startedAt: entry.startedAt,
        timeoutMs: entry.timeoutMs,
        canRetry: Boolean(entry.onRetry),
        canCancel: Boolean(entry.onCancel) || timedOut,
      }),
    );

    this.snapshot = Object.freeze({
      locked: true,
      activeCount: frozenEntries.length,
      primary: frozenEntries[0] ?? null,
      entries: Object.freeze(frozenEntries),
      timedOut,
      startedAt: Number.isFinite(earliestStart) ? earliestStart : null,
    });

    this.scheduleTimeoutCheck();
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export interface BusyLockKeyDecisionInput {
  locked: boolean;
  timedOut: boolean;
  canCancel: boolean;
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  targetInsideOverlay?: boolean;
}

export type BusyLockKeyAction = 'allow' | 'cancel-escape' | 'block';

/**
 * Pure decision helper for global capture-phase keyboard interception while CanvasBusyLock is active.
 * Blocks all canvas/app shortcuts (Ctrl+Z/Y/S/O, brush switches, Space pan, animation playback, etc.)
 * while still preserving accessible button activation inside the overlay and Escape when cancel is available.
 */
export function resolveBusyLockKeyAction(input: BusyLockKeyDecisionInput): BusyLockKeyAction {
  if (!input.locked) return 'allow';
  const hasModifier = Boolean(input.ctrlKey || input.metaKey || input.altKey);
  if (input.key === 'Escape' && !hasModifier && (input.timedOut || input.canCancel)) {
    return 'cancel-escape';
  }
  if (
    input.targetInsideOverlay &&
    !hasModifier &&
    (input.key === 'Tab' || input.key === 'Enter' || input.key === ' ')
  ) {
    return 'allow';
  }
  return 'block';
}

export const canvasBusyLock = new CanvasBusyLock();
