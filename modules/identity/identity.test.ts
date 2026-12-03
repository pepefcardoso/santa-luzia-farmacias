import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  CUSTOMER_SECURE_SESSION_COOKIE_NAME,
  CUSTOMER_SESSION_COOKIE_NAME,
  sanitizeNextPath,
  STAFF_SESSION_COOKIE_NAME,
  STAFF_TWO_FACTOR_COOKIE_NAME,
} from "@/lib/auth-constants";
import { proxy } from "@/proxy";
import { handleCustomerAuthRequest, handleStaffAuthRequest } from "./commands";

describe("F1-03: proxy, next sanitization, and allowlisted auth handler", () => {
  it("F1-03 AC-5: sanitizeNextPath discards external URLs and protocol-relative paths", () => {
    expect(sanitizeNextPath("https://evil.com")).toBe("/conta");
    expect(sanitizeNextPath("http://evil.com/conta")).toBe("/conta");
    expect(sanitizeNextPath("//evil.com")).toBe("/conta");
    expect(sanitizeNextPath("///x")).toBe("/conta");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/conta");
    expect(sanitizeNextPath("/%2F%2Fevil.com")).toBe("/conta");
    expect(sanitizeNextPath("/conta/../x")).toBe("/conta");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/conta");
    expect(sanitizeNextPath("/conta\r\nLocation: https://evil.com")).toBe(
      "/conta",
    );
    expect(sanitizeNextPath("/conta")).toBe("/conta");
    expect(sanitizeNextPath("/conta/pedidos?status=open")).toBe(
      "/conta/pedidos?status=open",
    );
  });

  it("F1-03 AC-5: proxy redirects /conta without session cookie to /conta/entrar?next=%2Fconta", () => {
    const req = new NextRequest("http://localhost:3000/conta");
    const res = proxy(req);

    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toBe("http://localhost:3000/conta/entrar?next=%2Fconta");
  });

  it("F1-03 AC-5: proxy allows public auth routes and authenticated /conta requests", () => {
    for (const path of [
      "/conta/entrar",
      "/conta/cadastrar",
      "/conta/esqueci-senha",
      "/conta/redefinir-senha",
      "/conta/verificar-email",
    ]) {
      const res = proxy(new NextRequest(`http://localhost:3000${path}`));
      expect(res.status).toBe(200);
    }

    const withDevCookie = new NextRequest("http://localhost:3000/conta", {
      headers: { cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=synthetic-token` },
    });
    expect(proxy(withDevCookie).status).toBe(200);

    const withSecureCookie = new NextRequest("https://santaluzia.example/conta", {
      headers: {
        cookie: `${CUSTOMER_SECURE_SESSION_COOKIE_NAME}=synthetic-token`,
      },
    });
    expect(proxy(withSecureCookie).status).toBe(200);
  });

  it("F1-03 AC-3b: blocks non-allowlisted Better Auth endpoints with identical 404", async () => {
    const blockedRequests = [
      new Request("http://localhost:3000/api/auth/customer/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Teste",
          email: "novo@example.test",
          password: "Password!1234",
        }),
      }),
      new Request("http://localhost:3000/api/auth/customer/forget-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "existente@example.test" }),
      }),
      new Request(
        "http://localhost:3000/api/auth/customer/request-password-reset",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "existente@example.test" }),
        },
      ),
      new Request("http://localhost:3000/api/auth/customer/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "tok", newPassword: "Password!1234" }),
      }),
    ];

    for (const req of blockedRequests) {
      const res = await handleCustomerAuthRequest(req);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
  });

  it("F1-04: proxy protects /admin/** and requires partial or full cookie for 2FA routes", () => {
    const unauthAdmin = proxy(new NextRequest("http://localhost:3000/admin"));
    expect(unauthAdmin.status).toBe(307);
    expect(unauthAdmin.headers.get("location")).toBe(
      "http://localhost:3000/admin/login?next=%2Fadmin",
    );

    const unauth2fa = proxy(
      new NextRequest("http://localhost:3000/admin/2fa/verificar"),
    );
    expect(unauth2fa.status).toBe(307);
    expect(unauth2fa.headers.get("location")).toBe(
      "http://localhost:3000/admin/login",
    );

    const partial2fa = proxy(
      new NextRequest("http://localhost:3000/admin/2fa/verificar", {
        headers: { cookie: `${STAFF_TWO_FACTOR_COOKIE_NAME}=partial-token` },
      }),
    );
    expect(partial2fa.status).toBe(200);

    const partialOnAdminHome = proxy(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `${STAFF_TWO_FACTOR_COOKIE_NAME}=partial-token` },
      }),
    );
    expect(partialOnAdminHome.status).toBe(307);

    const authedAdmin = proxy(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `${STAFF_SESSION_COOKIE_NAME}=staff-session` },
      }),
    );
    expect(authedAdmin.status).toBe(200);

    for (const pub of [
      "/admin/login",
      "/admin/esqueci-senha",
      "/admin/redefinir-senha",
      "/admin/convite/abc123",
    ]) {
      expect(proxy(new NextRequest(`http://localhost:3000${pub}`)).status).toBe(
        200,
      );
    }
  });

  it("F1-04 AC-7: staff auth handler blocks public sign-up and non-allowlisted endpoints with 404", async () => {
    const res = await handleStaffAuthRequest(
      new Request("http://localhost:3000/api/auth/staff/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Intruso",
          email: "intruso@example.test",
          password: "SuperSecretPassword!123",
        }),
      }),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it("F1-06 AC-5 & AC-6: proxy sets nonce CSP and security headers on sensitive routes", () => {
    const res = proxy(new NextRequest("http://localhost:3000/admin/login"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp).not.toContain("unsafe-eval");
  });
});
