import { isFixedWebApp } from '../utils/webApp';

export type BackupPace = 'often' | 'normal' | 'rare' | 'off';

export interface BackupState {
  /** When the canvas was last written to a file of its own */
  at: number | null;
  /** First and number of edits since then */
  since: number | null;
  edits: number;
  /** "Later" was chosen */
  laterAt?: number;
}

const HOUR = 3_600_000;
/** Enough work in one go, or a little work left alone for long: browsers drop the data of pages not used for days */
const PACES: Record<Exclude<BackupPace, 'off'>, { edits: number; after: number; longAfter: number }> = {
  often: { edits: 40, after: HOUR / 3, longAfter: 4 * HOUR },
  normal: { edits: 120, after: HOUR, longAfter: 24 * HOUR },
  rare: { edits: 400, after: 3 * HOUR, longAfter: 72 * HOUR },
};
const FEW_EDITS = 10;

export function isBackupDue(state: BackupState | undefined, pace: BackupPace, now: number): boolean {
  if (pace === 'off' || !state || state.since === null || state.edits < FEW_EDITS) return false;
  const rule = PACES[pace];
  const waited = now - state.since;
  if (state.laterAt && now - state.laterAt < rule.after) return false;
  return (state.edits >= rule.edits && waited >= rule.after) || waited >= rule.longAfter;
}

const STATE_KEY = 'lumina_backup_state_v1';
const PACE_KEY = 'lumina_backup_pace_v1';

class BackupReminder {
  private states: Record<string, BackupState> | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private version = 0;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly get = () => this.version;

  private all(): Record<string, BackupState> {
    if (this.states) return this.states;
    try {
      const stored = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
      this.states = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    } catch {
      this.states = {};
    }
    return this.states!;
  }

  private changed(now = false) {
    if (this.timer !== null && now) { clearTimeout(this.timer); this.timer = null; }
    if (now) this.write();
    else this.timer ??= setTimeout(() => { this.timer = null; this.write(); }, 2000);
  }

  private write() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(this.all())); } catch { /* only the reminder is lost */ }
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  state(canvasId: string): BackupState | undefined { return this.all()[canvasId]; }

  noteEdit(canvasId: string, now = Date.now()) {
    const state = this.all()[canvasId] ??= { at: null, since: null, edits: 0 };
    state.since ??= now;
    state.edits++;
    this.changed();
  }

  /** `editsBefore`: edits known when the file was begun, later ones are not in it */
  noteBackup(canvasId: string, editsBefore = this.state(canvasId)?.edits ?? 0, now = Date.now()) {
    const later = Math.max(0, (this.state(canvasId)?.edits ?? 0) - editsBefore);
    this.all()[canvasId] = { at: now, since: later ? now : null, edits: later };
    this.changed(true);
  }

  later(canvasId: string, now = Date.now()) {
    const state = this.state(canvasId);
    if (!state) return;
    state.laterAt = now;
    this.changed(true);
  }

  forget(canvasId: string) {
    if (!this.state(canvasId)) return;
    delete this.all()[canvasId];
    this.changed(true);
  }

  get pace(): BackupPace {
    try {
      const pace = localStorage.getItem(PACE_KEY);
      return pace === 'often' || pace === 'rare' || pace === 'off' ? pace : 'normal';
    } catch {
      return 'normal';
    }
  }
  set pace(pace: BackupPace) {
    try { localStorage.setItem(PACE_KEY, pace); } catch { /* the default stays */ }
    this.changed(true);
  }

  flush = () => { if (this.timer !== null) this.changed(true); };
}

export const backupReminder = new BackupReminder();
if (isFixedWebApp()) window.addEventListener('pagehide', backupReminder.flush);
