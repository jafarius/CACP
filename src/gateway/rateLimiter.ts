export class RateLimiter {
  private buckets: Map<string, number[]> = new Map();

  constructor(private windowMs: number, private maxRequests: number) {}

  allow(key: string): boolean {
    const now = Date.now();
    const windowStart = now - this.windowMs;
    const bucket = this.buckets.get(key) ?? [];
    const filtered = bucket.filter((timestamp) => timestamp >= windowStart);
    if (filtered.length >= this.maxRequests) {
      this.buckets.set(key, filtered);
      return false;
    }
    filtered.push(now);
    this.buckets.set(key, filtered);
    return true;
  }
}
