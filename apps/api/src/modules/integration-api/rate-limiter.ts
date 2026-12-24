/**
 * Fixed-window counter per key, held in this process's memory.
 *
 * TRIAL LIMITATION: on Vercel each function instance keeps its own counts, so
 * the effective limit is `limit x instances` and resets on cold start. Good
 * enough to stop a runaway poller; move to Postgres or Redis before general use.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  /** Counts one hit. Returns whether it is allowed and, if not, seconds until the window resets. */
  hit(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
      if (this.windows.size > 10_000) this.sweep(now);
    }
    w.count += 1;
    if (w.count <= this.limit) return { allowed: true, retryAfterSeconds: 0 };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)) };
  }

  private sweep(now: number) {
    for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
  }
}

/** 120 calls per token per minute (per instance). */
export const INTEGRATION_RATE_LIMIT = { limit: 120, windowMs: 60_000 };
export const INTEGRATION_RATE_LIMITER = Symbol("INTEGRATION_RATE_LIMITER");
