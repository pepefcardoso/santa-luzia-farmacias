import type { CspExtraOrigins } from "@/lib/security-headers";

/**
 * Fake provider runs entirely locally and requires zero external CSP origins (F3c-01 AC-6).
 */
export const FAKE_PROVIDER_CSP_ORIGINS: CspExtraOrigins = Object.freeze({
  scriptSrc: Object.freeze([]),
  frameSrc: Object.freeze([]),
  connectSrc: Object.freeze([]),
  imgSrc: Object.freeze([]),
});
