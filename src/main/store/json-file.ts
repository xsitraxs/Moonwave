import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A small JSON document on disk: read once, written atomically (tmp + rename) and debounced.
 *
 * A file that isn't valid JSON is never overwritten: it is renamed to `<path>.bad-<time>` before anything is written,
 * so the damaged copy can still be looked at (and the log says where it went). A write that fails keeps the changes in
 * memory and is tried again after the same delay, so a disk that is briefly busy or full doesn't lose them silently.
 *
 * Debounced writes run off the main thread's synchronous path (node:fs/promises), serialized so two writes never race
 * on the same temp file. `flush()` stays synchronous for quit/crash paths; when it runs while an async write is in
 * flight it uses its own temp file and advances `syncGeneration`, so the stale async write can't rename over it.
 */
export class JsonFile<T extends object> {
  private data: T;
  private timer: NodeJS.Timeout | null = null;
  private readonly path: string;
  private readonly delay: number;
  private readonly log: (message: string) => void;
  /** true while the in-memory data may not be on disk yet (patched, or a write failed and is waiting to retry) */
  private dirty = false;
  /** the serialized async write loop, while one is running */
  private writing: Promise<void> | null = null;
  /** bumped on every patch(): a write that started at an older generation must not clear `dirty` for newer data */
  private generation = 0;
  /** the newest generation a synchronous flush() has persisted; older async snapshots must not overwrite it */
  private syncGeneration = 0;

  constructor(path: string, defaults: T, delay = 400, log: (message: string) => void = (m) => console.error(m)) {
    // plain fields instead of parameter properties: node --test runs these files with type stripping only
    this.path = path;
    this.delay = delay;
    this.log = log;
    let stored: Partial<T> = {};
    try {
      stored = JSON.parse(readFileSync(path, "utf8")) as Partial<T>;
    } catch (e) {
      // no file at all is the normal first run; anything else (bad JSON, unreadable file) is data worth keeping
      if ((e as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") this.setAside(e);
    }
    this.data = { ...defaults, ...stored };
  }

  get(): Readonly<T> {
    return this.data;
  }

  patch(patch: Partial<T>) {
    this.data = { ...this.data, ...patch };
    this.dirty = true;
    this.generation++;
    this.schedule();
  }

  /**
   * Writes now, synchronously; a failure is logged and retried in the background — the data stays here, so nothing
   * is lost. A no-op when nothing is pending (not dirty and no retry/debounce timer waiting).
   */
  flush() {
    const hadTimer = this.timer !== null;
    this.cancel();
    if (!this.dirty && !hadTimer) return;
    const gen = this.generation;
    // while an async write is in flight (or queued behind one) it owns `<path>.tmp`: write a side temp instead, so
    // the two never interleave on the same file, and mark this generation as sync-persisted below
    const tmp = this.writing ? `${this.path}.sync.tmp` : `${this.path}.tmp`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      // likes, playlists, history and settings are nobody else's business on a shared computer: this user only (the
      // rename keeps the mode; ignored on Windows)
      writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      renameSync(tmp, this.path);
      this.syncGeneration = gen;
      if (this.generation === gen) this.dirty = false;
    } catch (e) {
      this.log(`store: writing ${this.path} failed (${reason(e)}), retrying in ${this.delay} ms`);
      this.dirty = true;
      this.schedule();
    }
  }

  /**
   * Writes now, off the synchronous path. Concurrent calls join the one running loop, which keeps writing the
   * latest data until it is clean; a failure is logged and rescheduled after the debounce delay, like flush().
   */
  flushAsync(): Promise<void> {
    this.cancel();
    if (this.writing) return this.writing;
    if (!this.dirty) return Promise.resolve();
    this.writing = this.writeLoop();
    return this.writing;
  }

  private async writeLoop(): Promise<void> {
    try {
      while (this.dirty) {
        const gen = this.generation;
        const snapshot = this.data;
        const tmp = `${this.path}.tmp`;
        try {
          await mkdir(dirname(this.path), { recursive: true });
          await writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 });
          // a synchronous flush() persisted this generation (or a newer one) while we were writing: renaming our
          // older snapshot over it would resurrect stale data, so drop the temp and let the loop re-check dirty
          if (this.syncGeneration > gen) {
            await rm(tmp, { force: true }).catch(() => undefined);
            continue;
          }
          await rename(tmp, this.path);
          // flush() may have landed while the rename itself was in flight (its rename can win or lose to ours):
          // if it persisted newer data, rewrite the current data rather than trust whichever rename landed last
          if (this.syncGeneration > gen) {
            this.dirty = true;
            continue;
          }
          // a patch() during the write bumped the generation: dirty stays true and the loop writes the newer data
          if (this.generation === gen) this.dirty = false;
        } catch (e) {
          // superseded by a successful flush(): the failure is stale — the loop re-checks dirty for anything newer
          if (this.syncGeneration > gen) {
            await rm(tmp, { force: true }).catch(() => undefined);
            continue;
          }
          this.log(`store: writing ${this.path} failed (${reason(e)}), retrying in ${this.delay} ms`);
          this.dirty = true;
          this.schedule();
          break;
        }
      }
    } finally {
      this.writing = null;
    }
  }

  /** Keeps a damaged file for good (it may be the only copy of a library) and logs where it went. */
  private setAside(e: unknown) {
    const bad = `${this.path}.bad-${Date.now()}`;
    try {
      renameSync(this.path, bad);
      this.log(`store: ${this.path} is damaged (${reason(e)}); kept as ${bad}, starting from the defaults`);
    } catch (renameError) {
      // the copy couldn't be moved aside: writing would overwrite it, so say so loudly and keep reading from defaults
      this.log(`store: ${this.path} is damaged (${reason(e)}) and could not be kept (${reason(renameError)})`);
    }
  }

  private schedule() {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flushAsync();
    }, this.delay);
  }

  private cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
