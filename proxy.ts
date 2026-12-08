import { NextResponse, type NextRequest } from "next/server";
import { getActiveCardProviderCspOriginsSync } from "@/app/_composition/payments-csp";
import {
  CUSTOMER_SESSION_COOKIE_NAMES,
  INTERNAL_CLIENT_IP_HEADER,
  isPublicCustomerAuthRoute,
  isPublicStaffAuthRoute,
  isStaffTwoFactorRoute,
  sanitizeNextPath,
  STAFF_ANY_AUTH_COOKIE_NAMES,
  STAFF_SESSION_COOKIE_NAMES,
} from "@/lib/auth-constants";
import { getClientIpFromHeaders } from "@/lib/client-ip";
import { getEnv } from "@/lib/env";
import {
  BASE_SECURITY_HEADERS,
  buildNonceCsp,
  getCspHeaderName,
  isSensitiveCspRoute,
} from "@/lib/security-headers";

function hasAnyCookie(
  request: NextRequest,
  names: readonly string[],
): boolean {
  return names.some((name) => Boolean(request.cookies.get(name)?.value));
}

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64");
}

function applySensitiveSecurityHeaders(
  response: NextResponse,
  cspHeaderName: string,
  cspValue: string,
  pathname: string,
): NextResponse {
  for (const header of BASE_SECURITY_HEADERS) {
    response.headers.set(header.key, header.value);
  }
  response.headers.set(cspHeaderName, cspValue);
  if (pathname === "/pagar" || pathname.startsWith("/pagar/")) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Robots-Tag", "noindex");
  }
  return response;
}

/**
 * Next 16 proxy (replaces middleware.ts).
 * - Strips any client-supplied `x-sl-client-ip` and writes the trusted IP from `getClientIpFromHeaders`.
 * - Optimistic redirect for `/conta/**` and `/admin/**` when auth cookies are absent.
 * - Attaches per-request nonce CSP (`CSP_MODE=report-only|enforce`) on sensitive dynamic routes.
 * Never a security boundary for authorization: pages and commands always verify sessions server-side.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  // Always sanitize internal client IP header so Better Auth and server handlers trust one source
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(INTERNAL_CLIENT_IP_HEADER);
  const clientIp = getClientIpFromHeaders(request.headers);
  if (clientIp && clientIp !== "unknown") {
    requestHeaders.set(INTERNAL_CLIENT_IP_HEADER, clientIp);
  }

  // Auth API routes only need the sanitized internal IP header (no redirects or HTML CSP)
  if (pathname.startsWith("/api/auth/")) {
    return NextResponse.next({
      request: { headers: requestHeaders },
    });
  }

  const sensitive = isSensitiveCspRoute(pathname);
  const cspHeaderName = getCspHeaderName(getEnv().CSP_MODE);

  const isContaRoute = pathname === "/conta" || pathname.startsWith("/conta/");
  if (isContaRoute && !isPublicCustomerAuthRoute(pathname)) {
    if (!hasAnyCookie(request, CUSTOMER_SESSION_COOKIE_NAMES)) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/conta/entrar";
      loginUrl.search = "";
      loginUrl.searchParams.set(
        "next",
        sanitizeNextPath(`${pathname}${search}`, "/conta"),
      );
      return NextResponse.redirect(loginUrl);
    }
  }

  const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/");
  if (isAdminRoute && !isPublicStaffAuthRoute(pathname)) {
    if (isStaffTwoFactorRoute(pathname)) {
      if (!hasAnyCookie(request, STAFF_ANY_AUTH_COOKIE_NAMES)) {
        const loginUrl = request.nextUrl.clone();
        loginUrl.pathname = "/admin/login";
        loginUrl.search = "";
        return NextResponse.redirect(loginUrl);
      }
    } else if (!hasAnyCookie(request, STAFF_SESSION_COOKIE_NAMES)) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/admin/login";
      loginUrl.search = "";
      loginUrl.searchParams.set(
        "next",
        sanitizeNextPath(`${pathname}${search}`, "/admin"),
      );
      return NextResponse.redirect(loginUrl);
    }
  }

  if (sensitive) {
    const nonce = generateNonce();
    const isPagarRoute =
      pathname === "/pagar" || pathname.startsWith("/pagar/");
    // F3c-01 AC-6: active card provider origins ONLY on /pagar/* (fail-closed snapshot)
    const extraOrigins = isPagarRoute
      ? getActiveCardProviderCspOriginsSync()
      : undefined;
    const cspValue = buildNonceCsp(nonce, extraOrigins);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set(cspHeaderName, cspValue);

    const response = NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
    return applySensitiveSecurityHeaders(
      response,
      cspHeaderName,
      cspValue,
      pathname,
    );
  }

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: [
    "/api/auth/:path*",
    "/acesso/:path*",
    "/busca",
    "/busca/:path*",
    "/((?!_next/static|_next/image|favicon.ico|api/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
