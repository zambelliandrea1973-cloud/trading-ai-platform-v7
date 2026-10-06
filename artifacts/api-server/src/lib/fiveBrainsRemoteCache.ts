/** Source snapshots only: callers decide the scope and the failure retry policy. */
export class FiveBrainsRemoteCache<T extends object> {
  private values = new Map<string, T & { at: number; expiresAt: number }>();
  private pending = new Map<string, Promise<T & { at: number; expiresAt: number }>>();

  peek(key: string) { return this.values.get(key); }
  entries() { return this.values.entries(); }

  async get(key: string, now: number, load: () => Promise<T>, ttl: (value: T) => number) {
    const cached = this.values.get(key);
    if (cached && now >= cached.at && now < cached.expiresAt) return cached;
    const pending = this.pending.get(key);
    if (pending) return pending;
    // Defer loading until after registering the promise, including synchronous loaders.
    const request = Promise.resolve().then(load).then(result => {
      const entry = { ...result, at: now, expiresAt: now + ttl(result) };
      this.values.set(key, entry);
      return entry;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, request);
    return request;
  }
}
