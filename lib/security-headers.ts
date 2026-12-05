export type CspMode = "report-only" | "enforce";

export const SENSITIVE_CSP_PREFIXES = [
  "/admin",
  "/conta",
  "/pagar",
  "/pedido",
  "/checkout",
] as const;

export function isSensitiveCspRoute(pathname: string): boolean {
  return SENSITIVE_CSP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function getCspHeaderName(mode: CspMode): string {
  return mode === "report-only"
    ? "Content-Security-Policy-Report-Only"
    : "Content-Security-Policy";
}

export const BASE_SECURITY_HEADERS: ReadonlyArray<{
  key: string;
  value: string;
}> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  },
  { key: "X-Frame-Options", value: "DENY" },
];

const SHARED_CSP_DIRECTIVES = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://api.qrserver.com",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

/**
 * Base CSP for static/ISR public routes (no `unsafe-eval`; `unsafe-inline` in `script-src`
 * is an accepted risk for Next.js static hydration, documented in `docs/ops/security-headers.md`).
 */
export function buildStaticCsp(): string {
  return [
    SHARED_CSP_DIRECTIVES[0],
    "script-src 'self' 'unsafe-inline'",
    ...SHARED_CSP_DIRECTIVES.slice(1),
  ].join("; ");
}

/**
 * Strict nonce-based CSP for sensitive dynamic routes (`/admin`, `/conta`, `/pagar`, `/pedido`, `/checkout`).
 * No `unsafe-inline` in `script-src` and no `unsafe-eval`.
 */
export function buildNonceCsp(nonce: string): string {
  return [
    SHARED_CSP_DIRECTIVES[0],
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    ...SHARED_CSP_DIRECTIVES.slice(1),
  ].join("; ");
}
