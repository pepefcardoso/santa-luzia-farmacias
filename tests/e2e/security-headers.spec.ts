import { expect, test } from "@playwright/test";

test.describe("F1-06: security headers and nonce CSP", () => {
  test("F1-06 AC-3: /admin/login and /conta/entrar load with nonce and zero CSP violations", async ({
    page,
  }) => {
    for (const route of [
      "/admin/login",
      "/admin/esqueci-senha",
      "/conta/entrar",
      "/conta/cadastrar",
      "/conta/esqueci-senha",
      "/conta/redefinir-senha",
    ]) {
      const violations: string[] = [];
      await page.addInitScript(() => {
        window.addEventListener("securitypolicyviolation", (event) => {
          (window as unknown as { __cspViolations?: string[] }).__cspViolations =
            [
              ...((window as unknown as { __cspViolations?: string[] })
                .__cspViolations ?? []),
              `${event.violatedDirective}:${event.blockedURI}`,
            ];
        });
      });

      const response = await page.goto(route, { waitUntil: "networkidle" });
      expect(response?.status()).toBe(200);

      const cspHeader =
        response?.headers()["content-security-policy"] ??
        response?.headers()["content-security-policy-report-only"] ??
        "";
      expect(cspHeader).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
      expect(cspHeader).toContain("frame-ancestors 'none'");
      expect(cspHeader).not.toContain("unsafe-eval");

      // Check raw SSR HTML response (Chromium intentionally clears script `nonce` attributes in live DOM)
      const rawHtml = await response!.text();
      expect(rawHtml).toMatch(/nonce="[A-Za-z0-9+/=]+"/);

      const pageViolations = await page.evaluate(
        () =>
          (window as unknown as { __cspViolations?: string[] })
            .__cspViolations ?? [],
      );
      violations.push(...pageViolations);
      expect(violations).toEqual([]);
    }
  });

  test("F1-06 AC-5 & AC-6: public, sensitive, and auth API routes emit required security headers", async ({
    request,
  }) => {
    for (const route of ["/", "/conta/entrar", "/admin/login"]) {
      const res = await request.get(route);
      expect(res.status()).toBe(200);
      expect(res.headers()["x-content-type-options"]).toBe("nosniff");
      expect(res.headers()["referrer-policy"]).toBe(
        "strict-origin-when-cross-origin",
      );
      const csp =
        res.headers()["content-security-policy"] ??
        res.headers()["content-security-policy-report-only"] ??
        "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-eval");
    }

    const authRes = await request.get("/api/auth/customer/get-session");
    expect(authRes.headers()["cache-control"]).toContain("no-store");
  });
});
