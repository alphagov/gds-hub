// Counts failed attempts per caller in a fixed window, in memory. Once a caller
// has used up its allowance it is refused until the window ends, so a caller
// can't keep guessing credentials. Each app instance counts on its own, and a
// restart clears the counts, so this slows guessing rather than stopping it.

export interface AttemptLimiterOptions {
  readonly maxFailures: number;
  readonly windowMs: number;
  /** The most callers remembered at once, so a flood of addresses can't use up memory. */
  readonly maxCallers?: number;
  readonly now?: () => number;
}

export interface AttemptLimiter {
  /** Seconds until the caller may try again, or undefined if it may try now. */
  blockedFor(caller: string): number | undefined;
  recordFailure(caller: string): void;
  recordSuccess(caller: string): void;
}

interface Window {
  count: number;
  resetsAt: number;
}

export function createAttemptLimiter(options: AttemptLimiterOptions): AttemptLimiter {
  const { maxFailures, windowMs, maxCallers = 10_000, now = Date.now } = options;
  const windows = new Map<string, Window>();

  function current(caller: string): Window | undefined {
    const found = windows.get(caller);
    if (found !== undefined && found.resetsAt <= now()) {
      windows.delete(caller);
      return undefined;
    }
    return found;
  }

  function prune(): void {
    const time = now();
    for (const [caller, window] of windows) {
      if (window.resetsAt <= time) windows.delete(caller);
    }
    // Still full of live windows: drop the oldest, which are first in insertion order.
    for (const caller of windows.keys()) {
      if (windows.size < maxCallers) break;
      windows.delete(caller);
    }
  }

  return {
    blockedFor(caller) {
      const window = current(caller);
      if (window === undefined || window.count < maxFailures) return undefined;
      return Math.max(1, Math.ceil((window.resetsAt - now()) / 1000));
    },
    recordFailure(caller) {
      const window = current(caller);
      if (window !== undefined) {
        window.count += 1;
        return;
      }
      if (windows.size >= maxCallers) prune();
      windows.set(caller, { count: 1, resetsAt: now() + windowMs });
    },
    recordSuccess(caller) {
      windows.delete(caller);
    },
  };
}
