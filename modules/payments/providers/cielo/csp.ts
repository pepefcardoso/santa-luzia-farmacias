import type { CspExtraOrigins } from "@/lib/security-headers";

/**
 * Cielo card capture CSP origins.
 * Intentionally empty until F3c-03 homologates the exact official Cielo Silent Order Post / iframe origins.
 */
export const CIELO_PROVIDER_CSP_ORIGINS: CspExtraOrigins = Object.freeze({
  scriptSrc: Object.freeze([]),
  frameSrc: Object.freeze([]),
  connectSrc: Object.freeze([]),
  imgSrc: Object.freeze([]),
});
