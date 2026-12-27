/**
 * Bounded LRU cache for lazily loaded IndexedDB data file contents.
 * Keeps clicking between recently viewed files instant while capping JS heap usage
 * on huge accounts (e.g., 3,500 files / 115+ MB on disk -> <= 20 files / ~20 MB in RAM).
 */
export const DEFAULT_CONTENT_CACHE_MAX_ENTRIES = 20;
export const DEFAULT_CONTENT_CACHE_MAX_BYTES = 20 * 1024 * 1024; // ~20 MB UTF-16 budget

interface CacheEntry {
  content: string;
  bytes: number;
}

function estimateStringBytes(content: string): number {
  // JS strings are UTF-16 (2 bytes per code unit worst-case bound in V8)
  return content.length * 2;
}

export class ContentLruCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly map = new Map<string, CacheEntry>();
  private currentBytes = 0;

  constructor(
    maxEntries = DEFAULT_CONTENT_CACHE_MAX_ENTRIES,
    maxBytes = DEFAULT_CONTENT_CACHE_MAX_BYTES,
  ) {
    this.maxEntries = Math.max(1, maxEntries);
    this.maxBytes = Math.max(1, maxBytes);
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.currentBytes;
  }

  has(id: string): boolean {
    return this.map.has(id);
  }

  peek(id: string): string | undefined {
    return this.map.get(id)?.content;
  }

  get(id: string): string | undefined {
    const entry = this.map.get(id);
    if (!entry) return undefined;
    // Refresh recency (Map preserves insertion order; head = LRU, tail = MRU)
    this.map.delete(id);
    this.map.set(id, entry);
    return entry.content;
  }

  set(id: string, content: string): void {
    const existing = this.map.get(id);
    if (existing) {
      this.currentBytes -= existing.bytes;
      this.map.delete(id);
    }

    const bytes = estimateStringBytes(content);
    this.map.set(id, { content, bytes });
    this.currentBytes += bytes;

    // Evict least-recently-used entries until within both caps,
    // always keeping at least the newly inserted entry so a single huge file remains viewable.
    while (
      this.map.size > 1 &&
      (this.map.size > this.maxEntries || this.currentBytes > this.maxBytes)
    ) {
      const oldest = this.map.entries().next();
      if (oldest.done) break;
      const [oldKey, oldEntry] = oldest.value;
      this.map.delete(oldKey);
      this.currentBytes -= oldEntry.bytes;
    }
  }

  delete(id: string): boolean {
    const existing = this.map.get(id);
    if (!existing) return false;
    this.currentBytes -= existing.bytes;
    return this.map.delete(id);
  }

  clear(): void {
    this.map.clear();
    this.currentBytes = 0;
  }

  toRecord(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, entry] of this.map) {
      out[id] = entry.content;
    }
    return out;
  }
}
