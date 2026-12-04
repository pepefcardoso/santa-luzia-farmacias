export const INTERNAL_CLIENT_IP_HEADER = "x-sl-client-ip";
export const ADMIN_UNIT_COOKIE_NAME = "sl_admin_unit";
export const STORE_UNIT_COOKIE_NAME = "sl_unit";
export const ORDER_ACCESS_COOKIE_NAME = "sl_oa";

export interface AppCookieDescriptor {
  readonly id: string;
  readonly name: string;
  readonly category: "essencial";
  readonly purpose: string;
  readonly duration: string;
}

/**
 * Single source of truth for all first-party cookies used by the application (F2-08 AC-9).
 * Rendered directly in the Privacy Policy cookie table so documentation stays in sync with code.
 */
export const APP_COOKIES_CATALOG: readonly AppCookieDescriptor[] = [
  {
    id: "slc",
    name: "slc.session_token (__Secure-slc.session_token)",
    category: "essencial",
    purpose: "Autenticação e manutenção da sessão da conta do cliente.",
    duration: "Até 14 dias (renovação deslizante) ou até o logout.",
  },
  {
    id: "sls",
    name: "sls.session_token / sls.two_factor",
    category: "essencial",
    purpose: "Autenticação e verificação em dois fatores (2FA) da equipe administrativa.",
    duration: "Máximo absoluto de 12 horas ou até o logout.",
  },
  {
    id: "sl_unit",
    name: STORE_UNIT_COOKIE_NAME,
    category: "essencial",
    purpose: "Lembra a unidade preferida selecionada pelo visitante na vitrine (sem dados pessoais).",
    duration: "90 dias.",
  },
  {
    id: "sl_oa",
    name: ORDER_ACCESS_COOKIE_NAME,
    category: "essencial",
    purpose: "Acesso autenticado de convidado ao acompanhamento do próprio pedido.",
    duration: "Limitada à validade do link de acompanhamento do pedido.",
  },
  {
    id: "sl_admin_unit",
    name: ADMIN_UNIT_COOKIE_NAME,
    category: "essencial",
    purpose: "Lembra o escopo de unidade selecionado no painel administrativo.",
    duration: "Sessão / preferência operacional da equipe.",
  },
];

export const CUSTOMER_AUTH_BASE_PATH = "/api/auth/customer";

export const CUSTOMER_COOKIE_PREFIX = "slc";
export const CUSTOMER_SESSION_COOKIE_NAME = `${CUSTOMER_COOKIE_PREFIX}.session_token`;
export const CUSTOMER_SECURE_SESSION_COOKIE_NAME = `__Secure-${CUSTOMER_SESSION_COOKIE_NAME}`;

export const CUSTOMER_SESSION_COOKIE_NAMES = [
  CUSTOMER_SECURE_SESSION_COOKIE_NAME,
  CUSTOMER_SESSION_COOKIE_NAME,
] as const;

export const CUSTOMER_PUBLIC_AUTH_ROUTES = [
  "/conta/entrar",
  "/conta/cadastrar",
  "/conta/esqueci-senha",
  "/conta/redefinir-senha",
  "/conta/verificar-email",
] as const;

export function isPublicCustomerAuthRoute(pathname: string): boolean {
  return CUSTOMER_PUBLIC_AUTH_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

// ---------------------------------------------------------------------------
// Staff Realm (ADR-009 / F1-04)
// ---------------------------------------------------------------------------

export const STAFF_AUTH_BASE_PATH = "/api/auth/staff";

export const STAFF_COOKIE_PREFIX = "sls";
export const STAFF_SESSION_COOKIE_NAME = `${STAFF_COOKIE_PREFIX}.session_token`;
export const STAFF_SECURE_SESSION_COOKIE_NAME = `__Secure-${STAFF_SESSION_COOKIE_NAME}`;
export const STAFF_TWO_FACTOR_COOKIE_NAME = `${STAFF_COOKIE_PREFIX}.two_factor`;
export const STAFF_SECURE_TWO_FACTOR_COOKIE_NAME = `__Secure-${STAFF_TWO_FACTOR_COOKIE_NAME}`;

export const STAFF_SESSION_COOKIE_NAMES = [
  STAFF_SECURE_SESSION_COOKIE_NAME,
  STAFF_SESSION_COOKIE_NAME,
] as const;

export const STAFF_ANY_AUTH_COOKIE_NAMES = [
  STAFF_SECURE_SESSION_COOKIE_NAME,
  STAFF_SESSION_COOKIE_NAME,
  STAFF_SECURE_TWO_FACTOR_COOKIE_NAME,
  STAFF_TWO_FACTOR_COOKIE_NAME,
] as const;

export const STAFF_PUBLIC_AUTH_ROUTES = [
  "/admin/login",
  "/admin/esqueci-senha",
  "/admin/redefinir-senha",
  "/admin/convite",
] as const;

export const STAFF_TWO_FACTOR_ROUTES = [
  "/admin/2fa/setup",
  "/admin/2fa/verificar",
] as const;

export function isPublicStaffAuthRoute(pathname: string): boolean {
  return STAFF_PUBLIC_AUTH_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

export function isStaffTwoFactorRoute(pathname: string): boolean {
  return STAFF_TWO_FACTOR_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/**
 * Accepts only relative paths starting with a single "/" (no "//", "\\", scheme, "..", or CR/LF).
 * Falls back to `fallback` otherwise to prevent open redirects (F1-03 AC-5).
 */
export function sanitizeNextPath(
  next: string | null | undefined,
  fallback = "/conta",
): string {
  if (!next || typeof next !== "string") {
    return fallback;
  }

  const trimmed = next.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("://") ||
    /[\r\n]/.test(trimmed)
  ) {
    return fallback;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return fallback;
  }

  if (
    !decoded.startsWith("/") ||
    decoded.startsWith("//") ||
    decoded.includes("\\") ||
    decoded.includes("://") ||
    /(^|\/)\.\.(\/|$)/.test(decoded) ||
    /[\r\n]/.test(decoded)
  ) {
    return fallback;
  }

  return trimmed;
}
