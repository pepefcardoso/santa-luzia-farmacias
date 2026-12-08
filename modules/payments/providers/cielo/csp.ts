import type { CspExtraOrigins } from "@/lib/security-headers";

/**
 * Cielo Silent Order Post (SOP) CSP origins (F3c-03, consulted 2026-12-08 on docs.cielo.com.br).
 *
 * - Browser posts card data directly to Cielo/Braspag's SOP endpoint (`connect-src`).
 * - SOP script is self-hosted/bundled on `'self'` (no external `script-src` or `frame-src` needed).
 * - Zero wildcards; injected ONLY on `/pagar/*` when `payments.card.enabled = true` and
 *   `payments.card.provider = "cielo"`.
 */
export const CIELO_PROVIDER_CSP_ORIGINS: CspExtraOrigins = Object.freeze({
  scriptSrc: Object.freeze([]),
  frameSrc: Object.freeze([]),
  connectSrc: Object.freeze([
    "https://transaction.pagador.com.br",
    "https://transactionsandbox.pagador.com.br",
  ]),
  imgSrc: Object.freeze([]),
});
