// Small in-memory limiter: at most `max` hits per `windowMs` for each key (token bucket).
export class Limiter {
  constructor({ max, windowMs }) {
    this.max = max;
    this.windowMs = windowMs;
    this.buckets = new Map();
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  /** Returns { ok: true } or { ok: false, retryMs }. */
  hit(key, now = Date.now()) {
    const rate = this.max / this.windowMs;
    let b = this.buckets.get(key);
    if (!b) b = { tokens: this.max, at: now };
    b.tokens = Math.min(this.max, b.tokens + (now - b.at) * rate);
    b.at = now;
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryMs: Math.ceil((1 - b.tokens) / rate) };
  }

  sweep(now = Date.now()) {
    for (const [key, b] of this.buckets) {
      if (b.tokens + (now - b.at) * (this.max / this.windowMs) >= this.max) this.buckets.delete(key);
    }
  }

  stop() {
    clearInterval(this.sweeper);
  }
}
