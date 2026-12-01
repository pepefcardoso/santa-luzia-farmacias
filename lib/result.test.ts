import { describe, expect, it } from "vitest";
import { andThen, err, isErr, isOk, mapResult, ok, unwrapOr } from "./result";

describe("lib/result", () => {
  it("constructs and narrows Ok and Err values", () => {
    const success = ok(42);
    const failure = err("boom");

    expect(isOk(success)).toBe(true);
    expect(isErr(success)).toBe(false);
    expect(isOk(failure)).toBe(false);
    expect(isErr(failure)).toBe(true);
  });

  it("maps and chains Ok values while short-circuiting Err", () => {
    const doubled = mapResult(ok(21), (n) => n * 2);
    expect(doubled).toEqual({ ok: true, value: 42 });

    const chained = andThen(ok(10), (n) => ok(n + 5));
    expect(chained).toEqual({ ok: true, value: 15 });

    const failed = andThen(err("fail"), () => ok(99));
    expect(failed).toEqual({ ok: false, error: "fail" });
    expect(unwrapOr(failed, 0)).toBe(0);
    expect(unwrapOr(ok(7), 0)).toBe(7);
  });
});
