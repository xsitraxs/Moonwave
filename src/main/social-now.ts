/** Serialises current-track updates and coalesces rapid changes to the latest value. */
export class NowPublisher<T> {
  private pending: { value: T; key: string } | undefined;
  private running: Promise<void> | undefined;
  private last: { key: string; at: number } | undefined;
  private enabled = true;

  private readonly send: (value: T) => Promise<void>;
  private readonly clock: () => number;
  private readonly refreshMs: number;
  constructor(send: (value: T) => Promise<void>, clock = Date.now, refreshMs = 4 * 60_000) {
    this.send = send;
    this.clock = clock;
    this.refreshMs = refreshMs;
  }

  update(value: T): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    this.pending = { value, key: JSON.stringify(value) };
    return this.start();
  }

  private start(): Promise<void> {
    if (!this.running) {
      this.running = this.flush().finally(() => {
        this.running = undefined;
        if (this.enabled && this.pending) void this.start();
      });
    }
    return this.running;
  }

  private async flush(): Promise<void> {
    while (this.enabled && this.pending) {
      const item = this.pending;
      this.pending = undefined;
      if (this.last?.key === item.key && this.clock() - this.last.at < this.refreshMs) continue;
      try {
        await this.send(item.value);
        this.last = { key: item.key, at: this.clock() };
      } catch {
        // Retain no success marker on failure. A later heartbeat retries; newer queued values still go out now.
        this.last = undefined;
      }
    }
  }

  /** Drain any in-flight update before changing the server's sharing setting or identity. */
  async pause(): Promise<void> {
    this.enabled = false;
    this.pending = undefined;
    await this.running;
    this.last = undefined;
  }

  resume(): void { this.enabled = true; }
}
