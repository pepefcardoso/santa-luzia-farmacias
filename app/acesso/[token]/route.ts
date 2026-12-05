import { NextRequest, NextResponse } from "next/server";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { getClientIpFromHeaders, rateLimitIpKey } from "@/lib/client-ip";
import { getEnv } from "@/lib/env";
import { consume } from "@/lib/rate-limit";
import {
  getOrderAccessCookieSecret,
  upsertOrderAccessCookie,
} from "@/lib/signed-cookie";
import { isErr } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { redeemAccessToken } from "@/modules/orders/commands";

const ACCESS_RATE_LIMIT_MAX = 30;
const ACCESS_RATE_LIMIT_WINDOW_S = 600; // 10 minutes (F3a-02 AC-10)
const PAY_COOKIE_TTL_S = 2 * 60 * 60; // 2 hours
const VIEW_COOKIE_TTL_S = 7 * 24 * 60 * 60; // 7 days

function applyAccessHeaders(response: NextResponse): NextResponse {
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
}

function redirectRelative(path: string): NextResponse {
  return applyAccessHeaders(
    new NextResponse(null, {
      status: 303,
      headers: { Location: path },
    }),
  );
}

/**
 * Redeems a single-use-style order access token, sets the signed `sl_oa` cookie,
 * and redirects to `/pedido/[publicId]` or `/pagar/[publicId]` without the token in the URL
 * (ADR-010, F3a-02 AC-2, AC-10, AC-11).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await context.params;
  const now = systemClock.now();

  // AC-10: 30 req / 10 min per trusted IP (proxy overwrites x-sl-client-ip)
  const clientIp = getClientIpFromHeaders(request.headers);
  const ipKey = rateLimitIpKey(clientIp);
  const rl = await consume(`acesso:${ipKey}`, {
    limit: ACCESS_RATE_LIMIT_MAX,
    windowSeconds: ACCESS_RATE_LIMIT_WINDOW_S,
  });
  if (!rl.allowed) {
    return applyAccessHeaders(
      new NextResponse("Muitas tentativas. Tente novamente em alguns minutos.", {
        status: 429,
      }),
    );
  }

  const unavailablePath = "/pedido/indisponivel";
  const redeemed = await redeemAccessToken(token);
  if (isErr(redeemed)) {
    return redirectRelative(unavailablePath);
  }

  let secret: string;
  try {
    secret = getOrderAccessCookieSecret();
  } catch {
    return redirectRelative(unavailablePath);
  }

  const { publicId, scopes, status, orderExpiresAt } = redeemed.value;
  const canPay =
    scopes.includes("pay") &&
    status === "AWAITING_PAYMENT" &&
    orderExpiresAt !== null &&
    orderExpiresAt > now;

  const ttlSeconds = canPay ? PAY_COOKIE_TTL_S : VIEW_COOKIE_TTL_S;
  const expiresUnix = Math.floor(now.getTime() / 1_000) + ttlSeconds;

  const existingCookie =
    request.cookies.get(ORDER_ACCESS_COOKIE_NAME)?.value ?? null;
  const signedCookie = upsertOrderAccessCookie(
    existingCookie,
    {
      p: publicId,
      s: canPay ? "pv" : "v",
      e: expiresUnix,
    },
    secret,
    now,
  );

  const destinationPath = canPay ? `/pagar/${publicId}` : `/pedido/${publicId}`;

  const response = redirectRelative(destinationPath);
  response.cookies.set({
    name: ORDER_ACCESS_COOKIE_NAME,
    value: signedCookie,
    httpOnly: true,
    sameSite: "lax",
    secure:
      getEnv().NODE_ENV === "production" &&
      getEnv().NEXT_PUBLIC_APP_URL.startsWith("https://"),
    path: "/",
    maxAge: VIEW_COOKIE_TTL_S,
  });

  return response;
}
