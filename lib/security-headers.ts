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

export interface CspExtraOrigins {
  readonly scriptSrc?: readonly string[];
  readonly frameSrc?: readonly string[];
  readonly connectSrc?: readonly string[];
  readonly imgSrc?: readonly string[];
}

export const EMPTY_CSP_ORIGINS: CspExtraOrigins = Object.freeze({
  scriptSrc: Object.freeze([]),
  frameSrc: Object.freeze([]),
  connectSrc: Object.freeze([]),
  imgSrc: Object.freeze([]),
});

function sanitizeCspOrigins(origins?: readonly string[]): string[] {
  if (!origins || origins.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of origins) {
    const trimmed = raw.trim();
    if (!trimmed || /[\s;,]/.test(trimmed)) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Strict nonce-based CSP for sensitive dynamic routes (`/admin`, `/conta`, `/pagar`, `/pedido`, `/checkout`).
 * No `unsafe-inline` in `script-src` and no `unsafe-eval`.
 * Optional `extraOrigins` is used ONLY on `/pagar/*` to allow the active card provider's origins (F3c-01 AC-6).
 */
export function buildNonceCsp(
  nonce: string,
  extraOrigins?: CspExtraOrigins,
): string {
  const extraScript = sanitizeCspOrigins(extraOrigins?.scriptSrc);
  const extraFrame = sanitizeCspOrigins(extraOrigins?.frameSrc);
  const extraConnect = sanitizeCspOrigins(extraOrigins?.connectSrc);
  const extraImg = sanitizeCspOrigins(extraOrigins?.imgSrc);

  const scriptDirective =
    extraScript.length > 0
      ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${extraScript.join(" ")}`
      : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`;

  const imgDirective =
    extraImg.length > 0
      ? `img-src 'self' data: https://api.qrserver.com ${extraImg.join(" ")}`
      : "img-src 'self' data: https://api.qrserver.com";

  const connectDirective =
    extraConnect.length > 0
      ? `connect-src 'self' ${extraConnect.join(" ")}`
      : "connect-src 'self'";

  const frameDirective =
    extraFrame.length > 0
      ? `frame-src ${extraFrame.join(" ")}`
      : "frame-src 'none'";

  return [
    "default-src 'self'",
    scriptDirective,
    "style-src 'self' 'unsafe-inline'",
    imgDirective,
    "font-src 'self'",
    connectDirective,
    "worker-src 'self'",
    "manifest-src 'self'",
    frameDirective,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
