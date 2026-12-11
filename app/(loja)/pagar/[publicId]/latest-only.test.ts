import { describe, expect, it } from "vitest";
import { createLatestOnlyGuard } from "./latest-only";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("FIX-D: createLatestOnlyGuard", () => {
  it("FIX-D: ignores stale out-of-order promise resolutions and applies only the latest", async () => {
    const guard = createLatestOnlyGuard();
    const applied: string[] = [];

    const first = createDeferred<string>();
    const second = createDeferred<string>();

    const firstId = guard.begin();
    const firstTask = first.promise.then((val) => {
      if (guard.isCurrent(firstId)) {
        applied.push(val);
      }
    });

    const secondId = guard.begin();
    const secondTask = second.promise.then((val) => {
      if (guard.isCurrent(secondId)) {
        applied.push(val);
      }
    });

    // Resolve second before first (out-of-order network response)
    second.resolve("tok-2");
    await secondTask;
    first.resolve("tok-1");
    await firstTask;

    expect(applied).toEqual(["tok-2"]);
  });

  it("FIX-D: invalidate() on unmount prevents in-flight promises from applying state", async () => {
    const guard = createLatestOnlyGuard();
    const applied: string[] = [];

    const pending = createDeferred<string>();
    const id = guard.begin();
    const task = pending.promise.then((val) => {
      if (guard.isCurrent(id)) {
        applied.push(val);
      }
    });

    // Component unmounts before promise resolves
    guard.invalidate();
    pending.resolve("tok-after-unmount");
    await task;

    expect(applied).toEqual([]);
  });
});
