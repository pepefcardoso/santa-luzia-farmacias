import { describe, expect, it } from "vitest";
import {
  buildNonceCsp,
  EMPTY_CSP_ORIGINS,
  type CspExtraOrigins,
} from "@/lib/security-headers";
import { getProviderCspOrigins } from "./providers/registry";

const SYNTHETIC_PROVIDER_A_ORIGINS: CspExtraOrigins = {
  scriptSrc: ["https://sdk.provider-a.example"],
  frameSrc: ["https://fields.provider-a.example"],
  connectSrc: ["https://api.provider-a.example"],
  imgSrc: ["https://cdn.provider-a.example"],
};

const SYNTHETIC_PROVIDER_B_ORIGINS: CspExtraOrigins = {
  scriptSrc: ["https://sdk.provider-b.example"],
  frameSrc: ["https://fields.provider-b.example"],
  connectSrc: ["https://api.provider-b.example"],
  imgSrc: ["https://cdn.provider-b.example"],
};

describe("F3c-01 AC-6: /pagar CSP restricts external origins strictly to active card provider", () => {
  it("AC-6: fake provider exports empty CSP origins", () => {
    expect(getProviderCspOrigins("fake")).toEqual(EMPTY_CSP_ORIGINS);
  });

  it("AC-6: buildNonceCsp with active provider A includes ONLY provider A origins and never provider B", () => {
    const originsA = getProviderCspOrigins("pagbank", {
      pagbank: SYNTHETIC_PROVIDER_A_ORIGINS,
      cielo: SYNTHETIC_PROVIDER_B_ORIGINS,
    });

    const pagarCsp = buildNonceCsp("testNonce123", originsA);

    expect(pagarCsp).toContain("script-src 'self' 'nonce-testNonce123' 'strict-dynamic' https://sdk.provider-a.example");
    expect(pagarCsp).toContain("frame-src https://fields.provider-a.example");
    expect(pagarCsp).toContain("connect-src 'self' https://api.provider-a.example");
    expect(pagarCsp).toContain("img-src 'self' data: https://cdn.provider-a.example");
    expect(pagarCsp).not.toContain("qrserver");
    expect(pagarCsp).toContain("frame-ancestors 'none'");
    expect(pagarCsp).not.toContain("provider-b.example");
    expect(pagarCsp).not.toContain("unsafe-eval");
  });

  it("AC-6: buildNonceCsp without extra origins (non-/pagar routes or card disabled) emits zero provider origins and frame-src 'none'", () => {
    const otherRouteCsp = buildNonceCsp("testNonce123");
    const disabledCardCsp = buildNonceCsp("testNonce123", EMPTY_CSP_ORIGINS);

    expect(otherRouteCsp).toBe(disabledCardCsp);
    expect(otherRouteCsp).toContain("script-src 'self' 'nonce-testNonce123' 'strict-dynamic'");
    expect(otherRouteCsp).toContain("frame-src 'none'");
    expect(otherRouteCsp).toContain("connect-src 'self'");
    expect(otherRouteCsp).not.toContain("provider-a.example");
    expect(otherRouteCsp).not.toContain("provider-b.example");
  });

  it("F3c-04 AC-4: cielo provider exports ONLY the single Silent Order Post connect-src origin for active (env, provider) (no wildcards, no external script-src) and frame-src stays none", () => {
    const cieloOrigins = getProviderCspOrigins("cielo", undefined, {
      CIELO_ENV: "sandbox",
      CIELO_SOP_PROVIDER: "braspag",
    });
    expect(cieloOrigins.scriptSrc).toEqual([]);
    expect(cieloOrigins.frameSrc).toEqual([]);
    expect(cieloOrigins.imgSrc).toEqual([]);
    expect(cieloOrigins.connectSrc).toEqual([
      "https://transactionsandbox.pagador.com.br",
    ]);

    const pagarCsp = buildNonceCsp("cieloNonce123", cieloOrigins);
    expect(pagarCsp).toContain(
      "connect-src 'self' https://transactionsandbox.pagador.com.br;",
    );
    expect(pagarCsp).not.toContain("https://transaction.pagador.com.br");
    expect(pagarCsp).toContain("frame-src 'none'");
    expect(pagarCsp).not.toContain("*");

    const otherRouteCsp = buildNonceCsp("cieloNonce123");
    expect(otherRouteCsp).not.toContain("pagador.com.br");
  });
});
