import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSaveScheduler } from '../src/lib/saveScheduler.ts';

describe('cloud save scheduler (regression: debounce starvation)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const mk = (save = vi.fn(async (_o: { keepalive: boolean }) => {})) => ({
    save,
    sched: createSaveScheduler({ save, debounceMs: 2000, maxWaitMs: 8000, now: () => Date.now() }),
  });

  it('debounces bursts of changes into one save', async () => {
    const { save, sched } = mk();
    sched.markDirty();
    await vi.advanceTimersByTimeAsync(1000);
    sched.markDirty();
    await vi.advanceTimersByTimeAsync(1999);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(sched.dirty).toBe(false);
  });

  it('forces a save within maxWait even when changes arrive every 1.8 s forever', async () => {
    const { save, sched } = mk();
    for (let t = 0; t < 30_000; t += 1800) {
      sched.markDirty();
      await vi.advanceTimersByTimeAsync(1800);
    }
    // 30 s of constant combat ticks: at least one save per 8 s window.
    expect(save.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('serializes saves: never two in flight, and changes during a save are saved afterwards', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: (() => void)[] = [];
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          resolvers.push(() => {
            inFlight--;
            resolve();
          });
        }),
    );
    const { sched } = mk(save);
    sched.markDirty();
    void sched.flush();
    expect(save).toHaveBeenCalledTimes(1);
    sched.markDirty();
    const second = sched.flush();
    void sched.flush();
    expect(save).toHaveBeenCalledTimes(1);
    resolvers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    resolvers.shift()!();
    await second;
    expect(maxInFlight).toBe(1);
    expect(sched.dirty).toBe(false);
  });

  it('a failed save stays dirty and flush passes keepalive through', async () => {
    const save = vi.fn(async ({ keepalive }: { keepalive: boolean }) => {
      if (!keepalive) throw new Error('offline');
    });
    const { sched } = mk(save);
    sched.markDirty();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sched.dirty).toBe(true);
    await sched.flush({ keepalive: true });
    expect(save).toHaveBeenLastCalledWith({ keepalive: true });
    expect(sched.dirty).toBe(false);
  });

  it('flush on a clean state does nothing; dispose cancels timers', async () => {
    const { save, sched } = mk();
    await sched.flush();
    expect(save).not.toHaveBeenCalled();
    sched.markDirty();
    sched.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
  });
});
