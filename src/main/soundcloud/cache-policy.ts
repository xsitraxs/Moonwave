/**
 * ScHttp's cache policy (soundcloud/http.ts), on its own so npm test can check it: which entries a write keeps, and a
 * map that forgets the least recently used entry first.
 */

const IMMUTABLE_PATH = /^\/tracks(?:\/\d+(?:\/related)?)?$/;

/** A cached entry's key is "<METHOD> <token?:0|1> <url>" (ScHttp.json): only GETs are cached at all. */
export function survivesListWrite(key: string): boolean {
  if (!key.startsWith("GET ")) return false;
  const start = key.lastIndexOf(" ");
  if (start < 0) return false;
  try {
    // the batch (/tracks?ids=…), one track's metadata and its related list: the same whatever a like did
    return IMMUTABLE_PATH.test(new URL(key.slice(start + 1)).pathname);
  } catch {
    return false;
  }
}

/**
 * A Map with a size limit that drops the least recently used entry: reading one (`get`) makes it the most recent, and
 * `set` makes room before it adds, so the cache never holds more than `limit` entries.
 */
export class LruCache<V> {
  private readonly map = new Map<string, V>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  get size(): number {
    return this.map.size;
  }

  /** The value, made the most recently used one; undefined when there is none. */
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    if (this.map.size >= this.limit) this.map.delete(this.map.keys().next().value!);
    this.map.set(key, value);
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  /** Everything goes (a new session, a list that must come from SoundCloud again). */
  clear(): void {
    this.map.clear();
  }

  /** Keep only the entries `keep` accepts: a write drops the lists it changed, not the tracks they mention. */
  retain(keep: (key: string) => boolean): void {
    for (const key of [...this.map.keys()]) if (!keep(key)) this.map.delete(key);
  }
}
