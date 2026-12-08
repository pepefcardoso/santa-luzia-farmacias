import type { CspExtraOrigins } from "@/lib/security-headers";

/**
 * PagBank card capture CSP origins.
 * Intentionally empty until F3c-02 homologates the exact official PagBank SDK/iframe origins.
 */
export const PAGBANK_PROVIDER_CSP_ORIGINS: CspExtraOrigins = Object.freeze({
  scriptSrc: Object.freeze([]),
  frameSrc: Object.freeze([]),
  connectSrc: Object.freeze([]),
  imgSrc: Object.freeze([]),
});
