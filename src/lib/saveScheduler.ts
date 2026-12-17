/**
 * Debounced save scheduler with a max-wait guarantee.
 *
 * - `markDirty()` (re)starts a short debounce, but a save is forced no later than
 *   `maxWaitMs` after the state first became dirty, so constant changes (combat
 *   ticks every 1.8 s) can never starve the cloud save.
 * - Saves are serialized: at most one is in flight; changes made meanwhile are
 *   saved by a follow-up run once it settles (never two racing PUTs).
 * - A failed save leaves the state dirty so it is retried.
 */
export interface SaveSchedulerOptions {
  /** Performs the save. `keepalive` is set for page-unload flushes. Reject on failure. */
  save: (opts: { keepalive: boolean }) => Promise<void>;
  debounceMs?: number;
  maxWaitMs?: number;
  /** Delay before retrying after a failed save (0 = only on the next change/flush). */
  retryMs?: number;
  now?: () => number;
}

export interface SaveScheduler {
  markDirty(): void;
  /** Save now (after any in-flight save). Resolves when the state is clean or the save failed. */
  flush(opts?: { keepalive?: boolean }): Promise<void>;
  readonly dirty: boolean;
  readonly inFlight: boolean;
  dispose(): void;
}

export function createSaveScheduler({
  save,
  debounceMs = 2000,
  maxWaitMs = 8000,
  retryMs = 0,
  now = () => Date.now(),
}: SaveSchedulerOptions): SaveScheduler {
  let dirty = false;
  let dirtySince = 0;
  /** Bumped on every change, so we know whether a finished save covered the latest state. */
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    if (disposed || !dirty) return;
    clearTimer();
    const deadline = dirtySince + maxWaitMs;
    const delay = Math.max(0, Math.min(debounceMs, deadline - now()));
    timer = setTimeout(() => {
      timer = null;
      void run(false);
    }, delay);
  };

  const run = (keepalive: boolean): Promise<void> => {
    if (running) {
      // Serialize: wait for the in-flight save, then save again if still dirty.
      return running.then(() => (dirty && !disposed ? run(keepalive) : undefined));
    }
    if (!dirty) return Promise.resolve();
    clearTimer();
    const savedVersion = version;
    running = (async () => {
      let ok = false;
      try {
        await save({ keepalive });
        ok = true;
      } catch {
        ok = false;
      }
      running = null;
      if (ok && version === savedVersion) {
        dirty = false;
      } else if (ok) {
        // Changed while saving: those changes are still pending.
        dirtySince = now();
        schedule();
      } else if (!ok) {
        // Back off: the next change waits a full debounce instead of retrying instantly.
        dirtySince = now();
      }
      if (!ok && retryMs > 0 && !disposed) {
        clearTimer();
        timer = setTimeout(() => {
          timer = null;
          void run(false);
        }, retryMs);
      }
    })();
    return running;
  };

  return {
    markDirty() {
      if (disposed) return;
      version++;
      if (!dirty) {
        dirty = true;
        dirtySince = now();
      }
      if (!running) schedule();
    },
    flush(opts = {}) {
      return run(!!opts.keepalive);
    },
    get dirty() {
      return dirty;
    },
    get inFlight() {
      return running !== null;
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
