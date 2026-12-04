import "server-only";
import { isIP, isIPv6 } from "node:net";
import { headers as nextHeaders } from "next/headers";
import { getEnv } from "@/lib/env";

export interface ClientIpOptions {
  trustedProxyHops?: number;
  clientIpHeader?: string;
}

function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Strip IPv6 brackets or IPv4-mapped prefix if present
  const cleaned = trimmed.replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "");
  return isIP(cleaned) ? cleaned : null;
}

/**
 * Extracts the real client IP behind Traefik (F1-06 AC-1).
 *
 * Security model:
 * - Never trusts the left-most entry of `X-Forwarded-For` (which any client can spoof).
 * - If `CLIENT_IP_HEADER` is explicitly configured (e.g. `cf-connecting-ip` behind Cloudflare
 *   with origin locked to Cloudflare IPs), reads that header first.
 * - Otherwise, reads `X-Forwarded-For` from the RIGHT using `trustedProxyHops` (default 1 = Traefik),
 *   falling back to `X-Real-IP` (overwritten by Traefik on entry) and finally `"unknown"`.
 */
export function getClientIpFromHeaders(
  headers: Headers,
  options?: ClientIpOptions,
): string {
  const env = options?.trustedProxyHops !== undefined ? null : getEnv();
  const trustedHops = options?.trustedProxyHops ?? env?.TRUSTED_PROXY_HOPS ?? 1;
  const customHeader = options?.clientIpHeader ?? env?.CLIENT_IP_HEADER;

  if (customHeader) {
    const customIp = normalizeIp(headers.get(customHeader));
    if (customIp) {
      return customIp;
    }
  }

  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const validIps = xff
      .split(",")
      .map((part) => normalizeIp(part))
      .filter((ip): ip is string => ip !== null);

    if (validIps.length > 0) {
      // Pick the IP appended by the outermost trusted proxy (counting from the right).
      // Forged entries prepended by the client sit to the left and are ignored.
      const idx = Math.max(0, validIps.length - trustedHops);
      return validIps[idx]!;
    }
  }

  const xRealIp = normalizeIp(headers.get("x-real-ip"));
  if (xRealIp) {
    return xRealIp;
  }

  return "unknown";
}

export async function getRequestClientIp(
  options?: ClientIpOptions,
): Promise<string> {
  const reqHeaders = await nextHeaders();
  return getClientIpFromHeaders(reqHeaders, options);
}

/**
 * Normalizes an IP address for rate-limit keys (F1-06):
 * - IPv4-mapped IPv6 (`::ffff:1.2.3.4`) -> `1.2.3.4`
 * - IPv6 -> `/64` prefix (`xxxx:xxxx:xxxx:xxxx::/64`) so rotating hosts within a /64 cannot bypass limits
 * - Strips IPv6 zone IDs (`%eth0`)
 * - IPv4 passes through unchanged
 */
export function rateLimitIpKey(ip: string): string {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped?.[1]) return mapped[1];
  const clean = ip.split("%")[0] ?? ip;
  if (!isIPv6(clean)) return clean;
  const [head = "", tail = ""] = clean.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const missing = clean.includes("::")
    ? 8 - headParts.length - tailParts.length
    : 0;
  const groups = [
    ...headParts,
    ...Array<string>(Math.max(missing, 0)).fill("0"),
    ...tailParts,
  ];
  return `${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, "0").toLowerCase())
    .join(":")}::/64`;
}
