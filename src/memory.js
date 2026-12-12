export class InMemoryRedis {
  constructor() {
    this.store = new Map();
    this.expiry = new Map();
    this.nextSweep = 0;
  }

  async connect() {}
  async quit() {}

  _checkExpiry(key) {
    const expiresAt = this.expiry.get(key);
    if (expiresAt && Date.now() > expiresAt) {
      this.store.delete(key);
      this.expiry.delete(key);
    }
  }

  async exists(key) {
    this._checkExpiry(key);
    return this.store.has(key) ? 1 : 0;
  }

  async set(key, value, { NX, EX } = {}) {
    if (NX) {
      const now = Date.now();
      // Duplicate IDs often never recur, so lazy per-key expiry alone would leak.
      if (now >= this.nextSweep) {
        for (const [entry, expiry] of this.expiry) {
          if (expiry <= now) this.del(entry);
        }
        this.nextSweep = now + 60_000;
      }
      this._checkExpiry(key);
      if (this.store.has(key)) return null;
    }
    this.store.set(key, value);
    if (EX === undefined) this.expiry.delete(key);
    else this.expiry.set(key, Date.now() + EX * 1000);
    return 'OK';
  }

  del(key) {
    this.expiry.delete(key);
    return Number(this.store.delete(key));
  }

  async setEx(key, ttlSeconds, value) {
    this.store.set(key, value);
    this.expiry.set(key, Date.now() + ttlSeconds * 1000);
  }

  async lRange(key, start, stop) {
    this._checkExpiry(key);
    const list = this.store.get(key) || [];
    const len = list.length;
    // Redis LRANGE: negative indices count from the end, stop is inclusive,
    // and stop === -1 means "through the last element".
    const s = start < 0 ? Math.max(len + start, 0) : start;
    const e = stop < 0 ? len + stop : stop;
    return list.slice(s, e + 1);
  }

  async rPush(key, value) {
    this._checkExpiry(key);
    const list = this.store.get(key) || [];
    list.push(value);
    this.store.set(key, list);
  }

  async lTrim(key, start, stop) {
    this._checkExpiry(key);
    const list = this.store.get(key);
    if (!list) return;
    // Translate negative indices the way Redis LTRIM does (inclusive stop).
    const len = list.length;
    const s = start < 0 ? Math.max(len + start, 0) : start;
    const e = stop < 0 ? len + stop : stop;
    this.store.set(key, list.slice(s, e + 1));
  }

  async expire(key, ttlSeconds) {
    if (this.store.has(key)) {
      this.expiry.set(key, Date.now() + ttlSeconds * 1000);
    }
  }
}

export default InMemoryRedis;
