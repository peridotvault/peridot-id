// Debounced, latest-wins, serialized save queue for slider/toggle-driven
// server prefs: rapid changes collapse into one trailing save, saves never
// overlap (an older slow request cannot land after a newer one), and failures
// are reported instead of swallowed.
export interface LatestSave<T> {
  /** Remember `value` as the latest pending write; saves after `delayMs`. */
  schedule(value: T): void;
  /** Push the latest pending value now and wait for the queue to drain. */
  flush(): Promise<void>;
  /** Drop pending work without saving. */
  cancel(): void;
}

export function createLatestSave<T>(opts: {
  delayMs: number;
  save: (value: T) => Promise<unknown>;
  onSuccess?: (value: T) => void;
  onError?: (error: unknown, value: T) => void;
}): LatestSave<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T | undefined;
  let hasPending = false;
  let running: Promise<void> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const drain = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      while (hasPending) {
        const value = pending as T;
        hasPending = false;
        try {
          await opts.save(value);
          opts.onSuccess?.(value);
        } catch (error) {
          opts.onError?.(error, value);
        }
      }
    })().finally(() => {
      running = null;
      if (hasPending && timer === null && !disposed) void drain();
    });
    return running;
  };

  return {
    schedule(value) {
      if (disposed) return;
      pending = value;
      hasPending = true;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void drain();
      }, opts.delayMs);
    },
    flush() {
      clearTimer();
      return drain();
    },
    cancel() {
      clearTimer();
      hasPending = false;
      pending = undefined;
    },
  };
}
