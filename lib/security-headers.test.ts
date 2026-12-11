import { describe, expect, it } from "vitest";
import {
  BASE_SECURITY_HEADERS,
  buildNonceCsp,
  buildStaticCsp,
  getCspHeaderName,
  isSensitiveCspRoute,
} from "./security-headers";

describe("F1-06 AC-6: security headers and CSP builders", () => {
  it("includes nosniff, Referrer-Policy, Permissions-Policy, and X-Frame-Options", () => {
    const map = new Map(BASE_SECURITY_HEADERS.map((h) => [h.key, h.value]));
    expect(map.get("X-Content-Type-Options")).toBe("nosniff");
    expect(map.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(map.get("Permissions-Policy")).toContain("camera=()");
    expect(map.get("X-Frame-Options")).toBe("DENY");
  });

  it("FIX-5: builds static CSP without unsafe-eval and without qrserver in img-src", () => {
    const csp = buildStaticCsp();
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self' data:;");
    expect(csp).not.toContain("qrserver");
  });

  it("FIX-5: builds strict nonce CSP without unsafe-eval, script unsafe-inline, or qrserver", () => {
    const csp = buildNonceCsp("abc123nonce");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("script-src 'self' 'nonce-abc123nonce' 'strict-dynamic'");
    expect(csp).toContain("img-src 'self' data:;");
    expect(csp).not.toContain("qrserver");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("selects CSP header name according to CSP_MODE", () => {
    expect(getCspHeaderName("report-only")).toBe(
      "Content-Security-Policy-Report-Only",
    );
    expect(getCspHeaderName("enforce")).toBe("Content-Security-Policy");
  });

  it("classifies sensitive routes for nonce CSP", () => {
    expect(isSensitiveCspRoute("/admin")).toBe(true);
    expect(isSensitiveCspRoute("/admin/login")).toBe(true);
    expect(isSensitiveCspRoute("/conta/entrar")).toBe(true);
    expect(isSensitiveCspRoute("/pagar/abc")).toBe(true);
    expect(isSensitiveCspRoute("/pedido/abc")).toBe(true);
    expect(isSensitiveCspRoute("/checkout")).toBe(true);
    expect(isSensitiveCspRoute("/")).toBe(false);
    expect(isSensitiveCspRoute("/loja")).toBe(false);
  });
});
