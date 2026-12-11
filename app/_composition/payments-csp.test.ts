import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EMPTY_CSP_ORIGINS, type CspExtraOrigins } from "@/lib/security-headers";
import { proxy } from "@/proxy";
import {
  getActiveCardProviderCspOriginsSync,
  refreshActiveCardCspOrigins,
  resetActiveCardCspSnapshotForTests,
  warmActiveCardCspSnapshot,
} from "./payments-csp";

const FIXED_NOW_MS = Date.parse("2026-07-15T14:00:00.000Z");
const CIELO_SANDBOX_ORIGINS: CspExtraOrigins = {
  scriptSrc: [],
  frameSrc: [],
  imgSrc: [],
  connectSrc: ["https://transactionsandbox.pagador.com.br"],
};

describe("FIX-1: active card CSP snapshot warmup and force refresh", () => {
  beforeEach(() => {
    resetActiveCardCspSnapshotForTests();
  });

  afterEach(() => {
    resetActiveCardCspSnapshotForTests();
  });

  it("FIX-1 (i): cold process + warmActiveCardCspSnapshot populates connect-src on the FIRST /pagar request", async () => {
    await warmActiveCardCspSnapshot({
      nowMs: FIXED_NOW_MS,
      resolver: async () => CIELO_SANDBOX_ORIGINS,
    });

    const req = new NextRequest("http://127.0.0.1:3000/pagar/order-first-visit");
    const res = proxy(req);
    const csp = res.headers.get("Content-Security-Policy") ?? "";

    expect(csp).toContain(
      "connect-src 'self' https://transactionsandbox.pagador.com.br;",
    );
    expect(csp).toContain("frame-src 'none'");
  });

  it("FIX-1 (iii): warmActiveCardCspSnapshot with DB error fails closed without throwing", async () => {
    const origins = await warmActiveCardCspSnapshot({
      nowMs: FIXED_NOW_MS,
      resolver: async () => {
        throw new Error("DB connection refused: postgres://secret:pass@host/db");
      },
    });

    expect(origins).toEqual(EMPTY_CSP_ORIGINS);
    expect(getActiveCardProviderCspOriginsSync(FIXED_NOW_MS)).toEqual(
      EMPTY_CSP_ORIGINS,
    );

    const req = new NextRequest("http://127.0.0.1:3000/pagar/order-db-down");
    const res = proxy(req);
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toContain("pagador.com.br");
  });

  it("FIX-1 (iv): force=true bypasses in-flight refresh and prevents stale completion from overwriting newer snapshot", async () => {
    let resolveStale!: (value: CspExtraOrigins) => void;
    const stalePromise = new Promise<CspExtraOrigins>((resolve) => {
      resolveStale = resolve;
    });

    const staleRefresh = refreshActiveCardCspOrigins({
      nowMs: FIXED_NOW_MS,
      resolver: () => stalePromise,
    });

    const freshOrigins: CspExtraOrigins = {
      connectSrc: ["https://transactionsandbox.pagador.com.br"],
      scriptSrc: [],
      frameSrc: [],
      imgSrc: [],
    };

    const forcedResult = await refreshActiveCardCspOrigins({
      force: true,
      nowMs: FIXED_NOW_MS + 100,
      resolver: async () => freshOrigins,
    });

    expect(forcedResult).toEqual(freshOrigins);
    expect(getActiveCardProviderCspOriginsSync(FIXED_NOW_MS + 100)).toEqual(
      freshOrigins,
    );

    // Stale refresh finishes later with EMPTY_CSP_ORIGINS; must NOT clobber the forced snapshot.
    resolveStale(EMPTY_CSP_ORIGINS);
    await staleRefresh;

    expect(getActiveCardProviderCspOriginsSync(FIXED_NOW_MS + 200)).toEqual(
      freshOrigins,
    );
  });

  it("FIX-1 (v): non-/pagar routes (/checkout, /admin/login) never include card provider origins", async () => {
    await warmActiveCardCspSnapshot({
      nowMs: FIXED_NOW_MS,
      resolver: async () => CIELO_SANDBOX_ORIGINS,
    });

    for (const path of ["/checkout", "/admin/login", "/pedido/abc"]) {
      const req = new NextRequest(`http://127.0.0.1:3000${path}`);
      const res = proxy(req);
      const csp = res.headers.get("Content-Security-Policy") ?? "";
      expect(csp).toContain("connect-src 'self';");
      expect(csp).not.toContain("pagador.com.br");
    }
  });
});
