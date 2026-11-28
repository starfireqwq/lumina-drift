type RateLimitResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

export class SlidingWindowRateLimiter {
  private readonly events = new Map<string, number[]>();
  private readonly pending = new Map<string, { count: number }>();
  private readonly maxKeys: number;

  constructor(private readonly options: { windowMs: number; max: number; maxKeys?: number }) {
    this.maxKeys = options.maxKeys ?? 10_000;
    if (!Number.isFinite(options.windowMs) || options.windowMs <= 0 ||
        !Number.isSafeInteger(options.max) || options.max <= 0 ||
        !Number.isSafeInteger(this.maxKeys) || this.maxKeys <= 0) {
      throw new RangeError('Invalid sliding window rate limiter options');
    }
  }

  check(key: string, now = Date.now()): RateLimitResult {
    return this.status(this.activeEvents(key, now), now);
  }

  record(key: string, now = Date.now()): RateLimitResult {
    const active = this.activeEvents(key, now);
    const allowed = active.length < this.options.max;
    if (!allowed) active.shift();
    const result = this.storeEvent(key, active, now);
    return allowed ? result : this.status(active, now);
  }

  consume(key: string, now = Date.now()): RateLimitResult {
    const active = this.activeEvents(key, now);
    if (active.length >= this.options.max) {
      this.prune(now);
      return this.status(active, now);
    }
    return this.storeEvent(key, active, now);
  }

  // Reserve a slot while an async credential check runs, then record only failed attempts.
  reserve(key: string): { allowed: true; release: () => void } | { allowed: false; retryAfterSeconds: number } {
    const now = Date.now();
    this.prune(now);
    const result = this.check(key, now);
    if (!result.allowed) return { allowed: false, retryAfterSeconds: result.retryAfterSeconds };

    const pending = this.pending.get(key) ?? { count: 0 };
    if (pending.count >= result.remaining || (!pending.count && this.pending.size >= this.maxKeys)) {
      return { allowed: false, retryAfterSeconds: 1 };
    }
    pending.count++;
    this.pending.set(key, pending);
    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        pending.count--;
        if (pending.count === 0 && this.pending.get(key) === pending) this.pending.delete(key);
      },
    };
  }

  clear(key: string): void {
    this.events.delete(key);
  }

  reset(): void {
    this.events.clear();
    this.pending.clear();
  }

  private activeEvents(key: string, now: number): number[] {
    const cutoff = now - this.options.windowMs;
    return (this.events.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
  }

  private status(active: number[], now: number): RateLimitResult {
    const remaining = this.options.max - active.length;
    return {
      allowed: remaining > 0,
      remaining,
      retryAfterSeconds: remaining > 0 ? 0 : Math.max(1, Math.ceil(
        (active[0] + this.options.windowMs - now) / 1000,
      )),
    };
  }

  private storeEvent(key: string, active: number[], now: number): RateLimitResult {
    active.push(now);
    this.events.delete(key);
    this.events.set(key, active);
    this.prune(now);
    return { allowed: true, remaining: this.options.max - active.length, retryAfterSeconds: 0 };
  }

  private prune(now: number): void {
    const cutoff = now - this.options.windowMs;
    for (const [key, events] of this.events) {
      if (this.events.size <= this.maxKeys && events[events.length - 1] > cutoff) break;
      this.events.delete(key);
    }
  }
}

export class TokenBucketRateLimiter {
  private tokens: number;
  private lastRefill?: number;

  constructor(private readonly options: { capacity: number; refillPerSecond: number }) {
    this.tokens = options.capacity;
  }

  consume(cost = 1, now = Date.now()): boolean {
    if (!Number.isFinite(cost) || cost < 0) return false;
    const elapsed = Math.max(0, now - (this.lastRefill ?? now));
    this.lastRefill = Math.max(now, this.lastRefill ?? now);
    this.tokens = Math.min(this.options.capacity, this.tokens + elapsed * this.options.refillPerSecond / 1000);
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}
