import { describe, expect, it } from "vitest";
import { createAttemptLimiter } from "../../src/lib/attempt-limiter.js";

describe("attempt limiter", () => {
  function limiterAt(clock: { time: number }, maxCallers?: number) {
    return createAttemptLimiter({
      maxFailures: 2,
      windowMs: 10_000,
      now: () => clock.time,
      ...(maxCallers === undefined ? {} : { maxCallers }),
    });
  }

  it("blocks a caller once it has used its failures, and says for how long", () => {
    const clock = { time: 0 };
    const limiter = limiterAt(clock);
    limiter.recordFailure("a");
    expect(limiter.blockedFor("a")).toBeUndefined();
    limiter.recordFailure("a");
    clock.time = 4_000;
    expect(limiter.blockedFor("a")).toBe(6);
    expect(limiter.blockedFor("b")).toBeUndefined();
  });

  it("lets the caller back in when the window ends", () => {
    const clock = { time: 0 };
    const limiter = limiterAt(clock);
    limiter.recordFailure("a");
    limiter.recordFailure("a");
    clock.time = 10_000;
    expect(limiter.blockedFor("a")).toBeUndefined();
  });

  it("forgets a caller's failures after a success", () => {
    const limiter = limiterAt({ time: 0 });
    limiter.recordFailure("a");
    limiter.recordSuccess("a");
    limiter.recordFailure("a");
    expect(limiter.blockedFor("a")).toBeUndefined();
  });

  it("keeps to the most callers it is allowed to remember", () => {
    const limiter = limiterAt({ time: 0 }, 2);
    for (const caller of ["a", "b", "c"]) {
      limiter.recordFailure(caller);
      limiter.recordFailure(caller);
    }
    expect(limiter.blockedFor("c")).toBeDefined();
    expect(limiter.blockedFor("a")).toBeUndefined();
  });
});
