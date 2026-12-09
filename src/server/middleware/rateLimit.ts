import type express from 'express';

/** Fixed-window counter with periodic eviction so memory stays bounded. */
export class WindowCounter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = Date.now();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 100_000,
  ) {}

  /** Returns true when the key is over its limit. `peek` checks without counting. */
  hit(key: string, peek = false): boolean {
    const now = Date.now();
    if (now - this.lastSweep > this.windowMs || this.hits.size > this.maxKeys) this.sweep(now);
    let cur = this.hits.get(key);
    if (!cur || cur.resetAt <= now) {
      if (peek) return false;
      cur = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, cur);
    }
    if (!peek) cur.count += 1;
    return peek ? cur.count >= this.max : cur.count > this.max;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  private sweep(now: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    // Hard cap under key-flooding: drop oldest entries.
    if (this.hits.size > this.maxKeys) {
      const excess = this.hits.size - this.maxKeys;
      let i = 0;
      for (const k of this.hits.keys()) {
        if (i++ >= excess) break;
        this.hits.delete(k);
      }
    }
    this.lastSweep = now;
  }
}

export function rateLimit(max: number, windowMs: number) {
  const counter = new WindowCounter(max, windowMs);
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (counter.hit(req.ip || 'unknown')) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }
    next();
  };
}
