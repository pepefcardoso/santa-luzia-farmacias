import { describe, expect, it } from "vitest";
import {
  MAX_ORDER_ACCESS_COOKIE_BYTES,
  readOrderAccessCookie,
  signCookiePayload,
  upsertOrderAccessCookie,
  verifyCookiePayload,
} from "./signed-cookie";

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

describe("F3a-02 AC-3: lib/signed-cookie HMAC signing & sl_oa list management", () => {
  it("signs, verifies, and rejects tampered or malformed cookies", () => {
    const signed = signCookiePayload({ hello: "world" }, SECRET);
    expect(verifyCookiePayload(signed, SECRET)).toEqual({ hello: "world" });

    // Tampered payload
    const [payload, sig] = signed.split(".");
    const tampered = `${payload}A.${sig}`;
    expect(verifyCookiePayload(tampered, SECRET)).toBeNull();

    // Wrong secret
    expect(verifyCookiePayload(signed, `${SECRET}x`)).toBeNull();

    // Malformed
    expect(verifyCookiePayload("not-a-cookie", SECRET)).toBeNull();
    expect(verifyCookiePayload("", SECRET)).toBeNull();
  });

  it("prunes expired entries, keeps most recent 5 (dropping oldest on 6th), and stays under 3 KB", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    const futureExp = Math.floor(now.getTime() / 1_000) + 3600;
    const pastExp = Math.floor(now.getTime() / 1_000) - 10;

    let cookie: string | undefined;
    // Add 1 expired entry
    cookie = upsertOrderAccessCookie(
      cookie,
      { p: "expired_order_000001", s: "v", e: pastExp },
      SECRET,
      now,
    );
    expect(readOrderAccessCookie(cookie, SECRET, now)).toEqual([]);

    // Add 6 valid orders -> oldest (order_01) must be evicted (AC-3)
    for (let i = 1; i <= 6; i += 1) {
      cookie = upsertOrderAccessCookie(
        cookie,
        {
          p: `public_order_id_0000${i}`,
          s: i === 6 ? "pv" : "v",
          e: futureExp,
        },
        SECRET,
        now,
      );
    }

    expect(Buffer.byteLength(cookie!, "utf8")).toBeLessThanOrEqual(
      MAX_ORDER_ACCESS_COOKIE_BYTES,
    );

    const list = readOrderAccessCookie(cookie, SECRET, now);
    expect(list).toHaveLength(5);
    expect(list.map((x) => x.p)).toEqual([
      "public_order_id_00006",
      "public_order_id_00005",
      "public_order_id_00004",
      "public_order_id_00003",
      "public_order_id_00002",
    ]);
    expect(list[0]?.s).toBe("pv");
  });
});
