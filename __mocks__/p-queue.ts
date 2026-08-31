class MockPQueue {
  private concurrency: number;
  private pending: Array<() => Promise<void>> = [];
  private running = 0;
  private _idleResolvers: Array<() => void> = [];
  private _eventHandlers: Record<string, Array<(...args: any[]) => void>> = {};
  private _idle = true;

  constructor(opts?: { concurrency?: number }) {
    this.concurrency = opts?.concurrency ?? Infinity;
  }

  add(fn: () => Promise<void>) {
    this.pending.push(fn);
    this._idle = false;
    // Use setImmediate/nextTick to allow the synchronous queue.add loop to finish
    // before draining, matching real PQueue behavior.
    Promise.resolve().then(() => this._drain());
  }

  clear() {
    this.pending = [];
  }

  private _drain() {
    while (this.running < this.concurrency && this.pending.length > 0) {
      const fn = this.pending.shift()!;
      this.running++;
      Promise.resolve()
        .then(() => fn())
        .catch((err) => {
          for (const h of this._eventHandlers['error'] || []) h(err);
        })
        .finally(() => {
          this.running--;
          this._checkIdle();
          this._drain();
        });
    }
    this._checkIdle();
  }

  private _checkIdle() {
    if (this.running === 0 && this.pending.length === 0 && !this._idle) {
      this._idle = true;
      // Fire onIdle() promise resolvers
      for (const r of this._idleResolvers) r();
      this._idleResolvers = [];
      // Fire 'idle' event handlers (used by service to set job status)
      for (const h of this._eventHandlers['idle'] || []) h();
    }
  }

  onIdle(): Promise<void> {
    if (this.running === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this._idleResolvers.push(resolve);
    });
  }

  on(event: string, handler: (...args: any[]) => void) {
    if (!this._eventHandlers[event]) this._eventHandlers[event] = [];
    this._eventHandlers[event].push(handler);
  }
}

module.exports = MockPQueue;
module.exports.default = MockPQueue;
