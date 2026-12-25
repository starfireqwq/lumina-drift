import { isFixedWebApp } from '../utils/webApp';

export interface WebAppFiles {
  app: string;
  build: string;
  /** All files of this version, and how much of it is not on the device yet */
  bytes: number;
  missingBytes: number;
  missing: Array<[url: string, bytes: number]>;
}

export interface WebAppState {
  /** The next start works without a network */
  offlineReady: boolean;
  /** Another version waits: it takes over when the painter asks for it */
  updateReady: boolean;
  updating: boolean;
}

const CHECK_EVERY = 60 * 60_000;

class WebAppStore {
  private state: WebAppState = { offlineReady: false, updateReady: false, updating: false };
  private listeners = new Set<() => void>();
  private registration: ServiceWorkerRegistration | null = null;
  private started = false;
  private lastCheck = 0;
  private reloading = false;
  /** Writes everything painted so far to this device; set by the app */
  storeWork: () => Promise<unknown> = async () => {};

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly get = () => this.state;

  /** Leaving for the new version: what was painted is stored, so the browser need not ask */
  get isReloading() { return this.reloading; }

  private set(patch: Partial<WebAppState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  async start(): Promise<void> {
    if (this.started || !isFixedWebApp() || !('serviceWorker' in navigator)) return;
    this.started = true;
    const workers = navigator.serviceWorker;
    let controlled = Boolean(workers.controller);
    workers.addEventListener('controllerchange', () => {
      if (this.state.updating) this.reload();
      // Another tab changed the version: this one still runs the older files
      else if (controlled) this.set({ updateReady: true });
      controlled = true;
    });
    try {
      const registration = await workers.register('./sw.js', { scope: './', updateViaCache: 'none' });
      this.registration = registration;
      this.lastCheck = Date.now();
      const follow = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const look = () => {
          if (worker.state === 'installed' && workers.controller) this.set({ updateReady: true });
          if (worker.state === 'activated') this.set({ offlineReady: true });
        };
        worker.addEventListener('statechange', look);
        look();
      };
      follow(registration.installing);
      follow(registration.waiting);
      registration.addEventListener('updatefound', () => follow(registration.installing));
      const active = (await workers.ready).active;
      this.set({ offlineReady: true });
      active?.postMessage({ type: 'keep', urls: [...new Set(performance.getEntriesByType('resource').map(({ name }) => name))] });
      active?.postMessage({ type: 'tidy' });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && Date.now() - this.lastCheck > CHECK_EVERY) void this.check();
      });
    } catch (error) {
      // Private windows and blocked storage: the app works, only not offline
      console.warn('[WebApp] Offline files are not available:', error);
    }
  }

  /** Looks for a newer version now; a found one is fetched and then waits (`updateReady`) */
  async check(): Promise<'latest' | 'found' | 'failed'> {
    if (!this.registration) return 'failed';
    try {
      const { installing, waiting } = await this.registration.update().then((r) => r ?? this.registration!);
      this.lastCheck = Date.now();
      return installing || waiting ? 'found' : 'latest';
    } catch {
      return 'failed';
    }
  }

  /** Stores the work, then changes to the version that waits */
  async update(): Promise<void> {
    if (this.state.updating) return;
    this.set({ updating: true });
    try {
      await this.storeWork();
    } catch (error) {
      this.set({ updating: false });
      throw error;
    }
    const waiting = this.registration?.waiting;
    if (!waiting) return this.reload();
    waiting.postMessage({ type: 'use-now' });
    // The change is announced by `controllerchange`; reload anyway should that never come
    window.setTimeout(() => this.reload(), 4000);
  }

  private reload() {
    if (this.reloading) return;
    this.reloading = true;
    window.location.reload();
  }

  async files(): Promise<WebAppFiles | null> {
    const worker = navigator.serviceWorker?.controller;
    if (!worker) return null;
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      const timer = window.setTimeout(() => resolve(null), 5000);
      port1.onmessage = (event) => { window.clearTimeout(timer); resolve(event.data as WebAppFiles); };
      worker.postMessage({ type: 'status' }, [port2]);
    });
  }

  /** Fetches what is still missing; the worker keeps each file it hands out */
  async downloadAll(onProgress: (doneBytes: number, totalBytes: number) => void, signal?: AbortSignal): Promise<boolean> {
    const files = await this.files();
    if (!files) return false;
    const queue = [...files.missing];
    let done = 0, failed = false;
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next && !signal?.aborted; next = queue.shift()) {
        try {
          const response = await fetch(next[0], { signal });
          if (!response.ok) throw new Error(String(response.status));
          await response.arrayBuffer();
          done += next[1];
          onProgress(done, files.missingBytes);
        } catch {
          failed = true;
        }
      }
    }));
    return !failed && !signal?.aborted;
  }
}

export const webAppStore = new WebAppStore();
