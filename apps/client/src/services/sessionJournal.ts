/**
 * Notes which local canvases were being worked on, so the next start can tell a crash from a normal
 * exit. The pixels themselves are already stored stroke by stroke (offlineStore); this only drives the
 * "restored up to ..." notice.
 */
const KEY_PREFIX = 'lumina_session_';
const LOCK_PREFIX = 'lumina-session-';

interface JournalStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface JournalLocks {
  request(name: string, callback: () => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: Array<{ name?: string }> }>;
}

interface JournalEntry {
  clean: boolean;
  edited: string[];
}

export interface CrashedSessions {
  /** Offline canvases edited in a session that never closed */
  canvasIds: string[];
  /** Drops the notes, so the notice shows once */
  forget: () => void;
}

export class SessionJournal {
  public readonly id: string;
  private edited = new Set<string>();
  private clean = true;

  constructor(
    private readonly storage: JournalStorage | null,
    private readonly locks: JournalLocks | null,
    id = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  ) {
    this.id = id;
    // Held until this page is gone, however it goes: another open tab is not a crashed one
    void this.locks?.request(LOCK_PREFIX + id, () => new Promise(() => {})).catch(() => {});
  }

  public noteEdit(canvasId: string): void {
    if (!this.clean && this.edited.has(canvasId)) return;
    this.clean = false;
    this.edited.add(canvasId);
    this.write();
  }

  /** Everything is stored and the page is about to go (or a phone put it in the background) */
  public markClean(): void {
    if (this.clean) return;
    this.clean = true;
    this.write();
  }

  /** Session ids whose page is still open, this one included */
  public async liveSessions(): Promise<Set<string>> {
    const live = new Set([this.id]);
    const held = (await this.locks?.query().catch(() => null))?.held ?? [];
    for (const { name } of held) {
      if (name?.startsWith(LOCK_PREFIX)) live.add(name.slice(LOCK_PREFIX.length));
    }
    return live;
  }

  public async findCrashed(): Promise<CrashedSessions> {
    const live = await this.liveSessions();
    const keys: string[] = [];
    const canvasIds = new Set<string>();
    for (let i = 0; i < (this.storage?.length ?? 0); i++) {
      const key = this.storage!.key(i);
      if (!key?.startsWith(KEY_PREFIX) || live.has(key.slice(KEY_PREFIX.length))) continue;
      keys.push(key);
      try {
        const entry = JSON.parse(this.storage!.getItem(key) || '') as JournalEntry;
        if (entry.clean === false && Array.isArray(entry.edited)) entry.edited.forEach((id) => canvasIds.add(id));
      } catch {
        // An unreadable note says nothing about a crash
      }
    }
    const forget = () => keys.forEach((key) => this.storage?.removeItem(key));
    if (canvasIds.size === 0) forget();
    return { canvasIds: [...canvasIds], forget };
  }

  private write(): void {
    try {
      const entry: JournalEntry = { clean: this.clean, edited: [...this.edited] };
      this.storage?.setItem(KEY_PREFIX + this.id, JSON.stringify(entry));
    } catch {
      // Storage full or blocked: only the notice is lost
    }
  }
}

const browserStorage = (): JournalStorage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const sessionJournal = new SessionJournal(
  browserStorage(),
  (typeof window !== 'undefined' && (navigator.locks as unknown as JournalLocks | undefined)) || null
);
