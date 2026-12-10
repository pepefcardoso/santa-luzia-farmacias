import type { CspExtraOrigins } from "@/lib/security-headers";
import type { CieloSopProvider } from "../../dto";

export type CieloSopEnvironment = "sandbox" | "production";

/**
 * Exact `connect-src` origins derived directly from `public/vendor/cielo/silentorderpost-1.0.min.js`
 * (`bpSop_getUrl` and `bpSop_getCieloUrl`, F3c-04 AC-4):
 * - provider="braspag" (script default):
 *     sandbox    -> https://transactionsandbox.pagador.com.br
 *     production -> https://www.pagador.com.br
 * - provider="cielo":
 *     sandbox    -> https://transactionsandbox.cieloecommerce.cielo.com.br
 *     production -> https://transaction.cieloecommerce.cielo.com.br
 *
 * `https://transaction.pagador.com.br` is NOT included because it is only used server-to-server
 * for `/post/api/public/v2/accesstoken`, never by the browser.
 *
 * Self-hosted script (`'self'` + per-request nonce + `'strict-dynamic'`): zero external `script-src`,
 * `frame-src 'none'`, `form-action 'self'`, zero wildcards.
 */
export const CIELO_SOP_CONNECT_ORIGINS: Readonly<
  Record<CieloSopProvider, Readonly<Record<CieloSopEnvironment, string>>>
> = Object.freeze({
  braspag: Object.freeze({
    sandbox: "https://transactionsandbox.pagador.com.br",
    production: "https://www.pagador.com.br",
  }),
  cielo: Object.freeze({
    sandbox: "https://transactionsandbox.cieloecommerce.cielo.com.br",
    production: "https://transaction.cieloecommerce.cielo.com.br",
  }),
});

export function getCieloSopConnectOrigin(
  environment: CieloSopEnvironment,
  provider: CieloSopProvider = "braspag",
): string {
  return CIELO_SOP_CONNECT_ORIGINS[provider][environment];
}

/**
 * Returns CSP extra origins containing ONLY the single `connect-src` origin used by
 * `silentorderpost-1.0.min.js` for the active `(environment, provider)` pair.
 */
export function resolveCieloCspOrigins(
  environment: CieloSopEnvironment,
  provider: CieloSopProvider = "braspag",
): CspExtraOrigins {
  return Object.freeze({
    scriptSrc: Object.freeze([]),
    frameSrc: Object.freeze([]),
    connectSrc: Object.freeze([getCieloSopConnectOrigin(environment, provider)]),
    imgSrc: Object.freeze([]),
  });
}

/** Default sandbox/braspag CSP origins (kept as a frozen constant for static references). */
export const CIELO_PROVIDER_CSP_ORIGINS: CspExtraOrigins =
  resolveCieloCspOrigins("sandbox", "braspag");
