import { describe, expect, it } from "vitest";
import { getClientIpFromHeaders, rateLimitIpKey } from "./client-ip";

describe("F1-06 AC-1: client IP extraction behind Traefik", () => {
  it("ignores forged left-most X-Forwarded-For IP when behind 1 trusted proxy (Traefik)", () => {
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4, 203.0.113.50",
    });

    expect(getClientIpFromHeaders(headers, { trustedProxyHops: 1 })).toBe(
      "203.0.113.50",
    );
  });

  it("ignores multiple forged entries prepended by the client", () => {
    const headers = new Headers({
      "x-forwarded-for": "10.0.0.1, 1.2.3.4, 198.51.100.77",
    });

    expect(getClientIpFromHeaders(headers, { trustedProxyHops: 1 })).toBe(
      "198.51.100.77",
    );
  });

  it("supports 2 trusted proxy hops (e.g. CDN + Traefik)", () => {
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4, 198.51.100.77, 172.68.10.5",
    });

    expect(getClientIpFromHeaders(headers, { trustedProxyHops: 2 })).toBe(
      "198.51.100.77",
    );
  });

  it("uses explicit custom header (e.g. cf-connecting-ip) only when configured", () => {
    const headers = new Headers({
      "cf-connecting-ip": "198.51.100.99",
      "x-forwarded-for": "1.2.3.4, 203.0.113.50",
    });

    expect(
      getClientIpFromHeaders(headers, {
        trustedProxyHops: 1,
        clientIpHeader: "cf-connecting-ip",
      }),
    ).toBe("198.51.100.99");

    // Without clientIpHeader configured, cf-connecting-ip is NOT trusted
    expect(getClientIpFromHeaders(headers, { trustedProxyHops: 1 })).toBe(
      "203.0.113.50",
    );
  });

  it("falls back to x-real-ip and returns 'unknown' for invalid/missing headers", () => {
    expect(
      getClientIpFromHeaders(new Headers({ "x-real-ip": "203.0.113.10" }), {
        trustedProxyHops: 1,
      }),
    ).toBe("203.0.113.10");

    expect(
      getClientIpFromHeaders(
        new Headers({ "x-forwarded-for": "not-an-ip, also-bad" }),
        { trustedProxyHops: 1 },
      ),
    ).toBe("unknown");
  });

  it("F1-06: rateLimitIpKey normalizes IPv6 to /64, unmaps ::ffff IPv4, strips zone, and preserves IPv4", () => {
    expect(rateLimitIpKey("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
    expect(rateLimitIpKey("2001:db8:0:0:ffff::9")).toBe(
      "2001:0db8:0000:0000::/64",
    );
    expect(rateLimitIpKey("2001:db8::1%eth0")).toBe(
      "2001:0db8:0000:0000::/64",
    );
    expect(rateLimitIpKey("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(rateLimitIpKey("203.0.113.50")).toBe("203.0.113.50");
  });
});
