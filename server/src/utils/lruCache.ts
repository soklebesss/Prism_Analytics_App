export interface LruCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
}

/**
 * Lightweight O(1) in-memory LRU cache backed by JavaScript Map insertion order.
 */
export class LruCache<K, V> {
  private readonly store = new Map<K, V>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly maxEntries = 250) {}

  public get(key: K): V | undefined {
    if (!this.store.has(key)) {
      this.misses++;
      return undefined;
    }
    const val = this.store.get(key)!;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, val);
    this.hits++;
    return val;
  }

  public set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) {
        this.store.delete(oldest);
      }
    }
    this.store.set(key, value);
  }

  public clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  public stats(): LruCacheStats {
    return {
      size: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
    };
  }
}
