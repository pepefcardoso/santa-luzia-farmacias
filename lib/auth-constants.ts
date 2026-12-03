export const INTERNAL_CLIENT_IP_HEADER = "x-sl-client-ip";
export const ADMIN_UNIT_COOKIE_NAME = "sl_admin_unit";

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
