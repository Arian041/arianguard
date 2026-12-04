// Cache DNS respectant les TTL (avec bornes min/max configurables, comme
// Unbound/AdGuard). Borne en nombre d'entrées avec éviction FIFO.
// Seules les réponses NOERROR sont mises en cache.
import { extractMinTtl } from './codec.js';

export class DnsCache {
  constructor({ maxEntries = 10000, minTtlSec = 0, maxTtlSec = 86400, defaultTtlSec = 60 } = {}) {
    this.maxEntries = maxEntries;
    this.minTtlSec = minTtlSec;
    this.maxTtlSec = maxTtlSec;
    this.defaultTtlSec = defaultTtlSec;
    this.map = new Map(); // key -> { response, expiresAt }
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  static key(query) {
    return `${query.rd}:${query.question.qtype}:${query.question.name}`;
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) { this.misses++; return null; }
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    return entry.response;
  }

  /** Met en cache une réponse amont. `rcode` != 0 → non mis en cache. */
  put(key, response, rcode) {
    if (rcode !== 0) return;
    const rawTtl = extractMinTtl(response);
    const ttl = Math.min(this.maxTtlSec, Math.max(this.minTtlSec, rawTtl ?? this.defaultTtlSec));
    if (ttl <= 0) return;
    if (this.map.size >= this.maxEntries) {
      // Éviction FIFO : supprime l'entrée la plus ancienne
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
      this.evictions++;
    }
    this.map.set(key, { response: Buffer.from(response), expiresAt: Date.now() + ttl * 1000 });
  }

  clear() {
    this.map.clear();
  }

  stats() {
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: this.hits + this.misses ? Math.round((this.hits / (this.hits + this.misses)) * 1000) / 10 : 0,
    };
  }
}
