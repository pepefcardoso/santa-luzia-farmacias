import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";
import { createFixedClock } from "@/lib/time";
import {
  startMockCieloServer,
  type MockCieloServer,
} from "@/tests/fixtures/cielo/mock-server";
import { paymentProviderContract } from "../fake/contract";
import {
  CIELO_SOP_DEFAULT_TTL_SECONDS,
  CIELO_STATUS_MAP,
  CieloClient,
  CieloHttpError,
  CieloInvalidResponseError,
  CieloInvalidSoftDescriptorError,
  CieloPaymentProvider,
  CieloTimeoutError,
  CieloTokenReusedError,
  CieloUnknownStatusError,
  computeCieloQrCodeExpirationSeconds,
  computeCieloSopTtlSeconds,
  deriveCieloMerchantOrderId,
  issueCieloSopAccessToken,
  issueCieloSopAccessTokenWithMeta,
  mapCieloCardSaleToOutcome,
  mapCieloSaleToSnapshot,
  mapCieloStatus,
  mapCieloVoidStatusToRefundStatus,
  parseCieloDateOrNull,
  sanitizeCieloSoftDescriptor,
} from "./index";

const FIXTURES_DIR = resolve(
  import.meta.dirname,
  "../../../../tests/fixtures/cielo",
);

let mockServer: MockCieloServer;

beforeAll(async () => {
  mockServer = await startMockCieloServer();
});

afterAll(async () => {
  await mockServer.close();
});

beforeEach(() => {
  mockServer.reset();
});

// AC-1: Run the shared PaymentProvider contract suite against the local dual-server Cielo HTTP mock
paymentProviderContract("cielo", () => {
  const provider = new CieloPaymentProvider({
    apiUrl: mockServer.apiUrl,
    queryUrl: mockServer.queryUrl,
    merchantId: mockServer.merchantId,
    merchantKey: mockServer.merchantKey,
    clock: createFixedClock("2026-12-05T12:00:00.000Z"),
  });

  return {
    provider,
    webhookIsMinimalHint: true,
    simulatePaidWebhook: (providerRef: string) => {
      mockServer.markSalePaid(providerRef, {
        receivedDate: "2026-12-05 09:05:00",
      });
      return mockServer.buildNotification(providerRef, 1);
    },
    buildInvalidWebhook: () => mockServer.buildInvalidNotification(),
    cardTokens: {
      approve: "tok_cielo_approve_contract_0001",
      decline: "tok_cielo_decline_contract_0002",
      inReview: "tok_cielo_review_contract_0003",
      requires3ds: "tok_cielo_3ds_contract_0004",
    },
  };
});

describe("F3b-04 Cielo Pix provider (unit & local HTTP server)", () => {
  it("Unit: maps every documented Cielo status code and rejects unknown status codes (never defaults to PAID)", () => {
    const cases: Array<[number, string]> = [
      [0, "PENDING"],
      [1, "PENDING"],
      [2, "PAID"],
      [3, "FAILED"],
      [10, "CANCELLED"],
      [11, "REFUNDED"],
      [12, "PENDING"],
      [13, "FAILED"],
      [20, "PENDING"],
    ];

    for (const [raw, expected] of cases) {
      expect(CIELO_STATUS_MAP[raw]).toBe(expected);
      expect(mapCieloStatus(raw)).toBe(expected);
    }

    for (const unknown of [-1, 4, 99, Number.NaN]) {
      expect(() => mapCieloStatus(unknown)).toThrow(CieloUnknownStatusError);
    }
  });

  it("Unit: computes QR Code expiration in seconds clamped to [60, 86400] per Cielo docs", () => {
    const now = new Date("2026-12-05T12:00:00.000Z");

    // 30 minutes -> 1800s
    expect(
      computeCieloQrCodeExpirationSeconds(
        new Date("2026-12-05T12:30:00.000Z"),
        now,
      ),
    ).toBe(1_800);

    // 48 hours -> capped at 86400s (24h max)
    expect(
      computeCieloQrCodeExpirationSeconds(
        new Date("2026-12-07T12:00:00.000Z"),
        now,
      ),
    ).toBe(86_400);

    // Past / zero -> clamped to 60s minimum
    expect(
      computeCieloQrCodeExpirationSeconds(
        new Date("2026-12-05T11:59:00.000Z"),
        now,
      ),
    ).toBe(60);
  });

  it("Unit: derives deterministic alphanumeric MerchantOrderId (<= 25 chars) and parses Cielo timestamps", () => {
    const k = "order:00000000-0000-4000-8000-000000000001:pix:1";
    const id1 = deriveCieloMerchantOrderId(k);
    const id2 = deriveCieloMerchantOrderId(k);
    expect(id1).toBe(id2);
    expect(id1.length).toBe(25);
    expect(/^[A-Za-z0-9]+$/.test(id1)).toBe(true);

    const parsedLocal = parseCieloDateOrNull("2026-12-05 09:05:00");
    expect(parsedLocal?.toISOString()).toBe("2026-12-05T12:05:00.000Z");
    expect(parseCieloDateOrNull("invalid")).toBeNull();
    expect(parseCieloDateOrNull(null)).toBeNull();
  });

  it("Unit: sends zero CPF/PII on createPix and routes transaction vs query to separate URLs", async () => {
    const provider = new CieloPaymentProvider({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      clock: createFixedClock("2026-12-05T12:00:00.000Z"),
    });

    const created = await provider.createPix({
      orderId: "00000000-0000-4000-8000-000000000020",
      orderNumber: "SL-000020",
      amountCents: 4590,
      idempotencyKey: "order:00000000-0000-4000-8000-000000000020:pix:1",
      expiresAt: new Date("2026-12-05T12:30:00.000Z"),
    });

    const queryPreCheck = mockServer.requests.find(
      (r) => r.server === "query" && r.method === "GET" && r.url.includes("merchantOrderId="),
    );
    expect(queryPreCheck).toBeDefined();

    const postSale = mockServer.requests.find(
      (r) => r.server === "api" && r.method === "POST" && r.url === "/1/sales",
    );
    expect(postSale).toBeDefined();

    const bodyJson = JSON.parse(postSale!.body) as Record<string, unknown>;
    const customer = bodyJson.Customer as Record<string, unknown>;
    expect(customer).toEqual({ Name: "Pedido SL-000020" });
    expect("Identity" in customer).toBe(false);
    expect("IdentityType" in customer).toBe(false);
    expect("Email" in customer).toBe(false);
    expect("Address" in customer).toBe(false);

    // Querying uses queryUrl
    const snapshot = await provider.getPayment(created.providerRef);
    expect(snapshot.status).toBe("PENDING");
    expect(
      mockServer.requests.some(
        (r) =>
          r.server === "query" &&
          r.method === "GET" &&
          r.url === `/1/sales/${created.providerRef}`,
      ),
    ).toBe(true);
  });

  it("Unit: timeout and 5xx produce retriable errors; 4xx and invalid Zod payload produce non-retriable errors", async () => {
    const client = new CieloClient({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      timeoutMs: 80,
    });

    // Timeout -> retriable
    mockServer.setFault("getSale", { type: "delay", delayMs: 250, remaining: 1 });
    await expect(
      client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780"),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof CieloTimeoutError && e.retriable === true,
    );

    // 500 -> retriable
    mockServer.setFault("getSale", { type: "http", status: 500, remaining: 1 });
    await expect(
      client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780"),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof CieloHttpError &&
        e.httpStatus === 500 &&
        e.retriable === true,
    );

    // 400 -> non-retriable
    mockServer.setFault("getSale", {
      type: "http",
      status: 400,
      body: JSON.parse(readFileSync(resolve(FIXTURES_DIR, "error-400.json"), "utf8")),
      remaining: 1,
    });
    await expect(
      client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780"),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof CieloHttpError &&
        e.httpStatus === 400 &&
        e.retriable === false &&
        e.providerErrorCode === "126",
    );

    // Unexpected JSON payload failing Zod -> non-retriable CieloInvalidResponseError
    mockServer.setFault("getSale", {
      type: "http",
      status: 200,
      body: { unexpected: true },
      remaining: 1,
    });
    await expect(
      client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780"),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof CieloInvalidResponseError && e.retriable === false,
    );

    // Non-JSON response -> non-retriable CieloInvalidResponseError
    mockServer.setFault("getSale", { type: "invalid_json", remaining: 1 });
    await expect(
      client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780"),
    ).rejects.toBeInstanceOf(CieloInvalidResponseError);
  });

  it("AC-4: MerchantKey and MerchantId NEVER appear in captured logs or thrown error messages", async () => {
    const logLines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const capturedLogger = createLogger({ level: "debug", destination });

    const client = new CieloClient({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      timeoutMs: 80,
      logger: capturedLogger,
    });

    const thrownMessages: string[] = [];

    mockServer.setFault("getSale", { type: "http", status: 500, remaining: 1 });
    try {
      await client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780");
    } catch (err) {
      thrownMessages.push(err instanceof Error ? err.message : String(err));
    }

    mockServer.setFault("getSale", { type: "delay", delayMs: 250, remaining: 1 });
    try {
      await client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780");
    } catch (err) {
      thrownMessages.push(err instanceof Error ? err.message : String(err));
    }

    mockServer.setFault("getSale", { type: "invalid_json", remaining: 1 });
    try {
      await client.getSaleByPaymentId("d99bfdb4-241e-45a5-ab11-8f88f399f780");
    } catch (err) {
      thrownMessages.push(err instanceof Error ? err.message : String(err));
    }

    // Also test logger redaction if a caller accidentally passes merchantKey/merchantId
    capturedLogger.info(
      {
        merchantKey: mockServer.merchantKey,
        merchantId: mockServer.merchantId,
        nested: { MerchantKey: mockServer.merchantKey },
      },
      "Synthetic redaction check",
    );

    const allOutput = [...logLines, ...thrownMessages].join("\n");
    expect(allOutput.length).toBeGreaterThan(0);
    expect(allOutput).not.toContain(mockServer.merchantKey);
    expect(allOutput).not.toContain(mockServer.merchantId);
  });

  it("Unit: parses synthetic Cielo JSON fixtures cleanly", () => {
    const createdFixture = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "pix-created.json"), "utf8"),
    );
    const paidFixture = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "pix-paid.json"), "utf8"),
    );
    const now = new Date("2026-12-05T12:00:00.000Z");

    const pendingSnap = mapCieloSaleToSnapshot(createdFixture, now);
    expect(pendingSnap.status).toBe("PENDING");
    expect(pendingSnap.amountCents).toBe(4590);
    expect(pendingSnap.paidAt).toBeNull();

    const paidSnap = mapCieloSaleToSnapshot(paidFixture, now);
    expect(paidSnap.status).toBe("PAID");
    expect(paidSnap.amountCents).toBe(4590);
    expect(paidSnap.paidAt?.toISOString()).toBe("2026-12-05T12:05:00.000Z");

    const provider = new CieloPaymentProvider({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      clock: createFixedClock("2026-12-05T12:00:00.000Z"),
    });

    const validNotif = readFileSync(
      resolve(FIXTURES_DIR, "notification-valid.json"),
      "utf8",
    );
    const invalidNotif = readFileSync(
      resolve(FIXTURES_DIR, "notification-invalid.json"),
      "utf8",
    );

    expect(provider.verifyWebhook(validNotif, {})).toBe(true);
    expect(provider.verifyWebhook(invalidNotif, {})).toBe(false);
    expect(provider.verifyWebhook("not-json", {})).toBe(false);
  });
});

describe("F3c-03 Cielo credit card adapter (AC-2, AC-4, unit)", () => {
  it("AC-2: maps credit card statuses & return codes (approved, denied, in_review, 3DS, fraud_rejected, aborted, unknown)", () => {
    const baseSale = (
      paymentOverrides: Record<string, unknown>,
    ): Parameters<typeof mapCieloCardSaleToOutcome>[0] => ({
      MerchantOrderId: "SL00000000000000000000099",
      Payment: {
        PaymentId: "a1111111-2222-4333-8444-555555555599",
        Type: "CreditCard",
        Amount: 10_000,
        Status: 2,
        ...paymentOverrides,
      },
    });

    // Approved / captured (Status 2)
    expect(mapCieloCardSaleToOutcome(baseSale({ Status: 2, ReturnCode: "6" }))).toMatchObject({
      status: "PAID",
      failureCode: null,
    });

    // Denied (Status 3) with issuer/ABECS ReturnCodes
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({ Status: 3, ReturnCode: "05", ProviderReturnCode: "05" }),
      ),
    ).toMatchObject({ status: "FAILED", failureCode: "cielo_05" });
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({ Status: 3, ReturnCode: "57", ProviderReturnCode: "57" }),
      ),
    ).toMatchObject({ status: "FAILED", failureCode: "cielo_57" });
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({ Status: 3, ReturnCode: "78", ProviderReturnCode: "78" }),
      ),
    ).toMatchObject({ status: "FAILED", failureCode: "cielo_78" });

    // Aborted (Status 13)
    expect(mapCieloCardSaleToOutcome(baseSale({ Status: 13 }))).toMatchObject({
      status: "FAILED",
      failureCode: "cielo_aborted",
    });

    // In Review (antifraud Status 4 Review, or Status 1 Authorized without capture, or Status 12 Pending)
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({ Status: 1, FraudAnalysis: { Status: 4 } }),
      ),
    ).toMatchObject({ status: "IN_REVIEW", failureCode: null });
    expect(
      mapCieloCardSaleToOutcome(baseSale({ Status: 1, ReturnCode: "4" })),
    ).toMatchObject({ status: "IN_REVIEW", failureCode: null });
    expect(mapCieloCardSaleToOutcome(baseSale({ Status: 12 }))).toMatchObject({
      status: "IN_REVIEW",
      failureCode: null,
    });

    // Antifraud high risk reject
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({ Status: 1, FraudAnalysis: { Status: 2 } }),
      ),
    ).toMatchObject({ status: "FAILED", failureCode: "fraud_rejected" });

    // 3DS / authentication required (via AuthenticationUrl or ReturnCode 475 / MPI900)
    expect(
      mapCieloCardSaleToOutcome(
        baseSale({
          Status: 0,
          AuthenticationUrl: "https://3ds.example.test/auth",
        }),
      ),
    ).toMatchObject({ status: "FAILED", failureCode: "authentication_required" });
    expect(
      mapCieloCardSaleToOutcome(baseSale({ Status: 3, ReturnCode: "475" })),
    ).toMatchObject({ status: "FAILED", failureCode: "authentication_required" });
    expect(
      mapCieloCardSaleToOutcome(baseSale({ Status: 3, ReturnCode: "MPI900" })),
    ).toMatchObject({ status: "FAILED", failureCode: "authentication_required" });

    // Unknown status -> controlled error, NEVER PAID
    expect(() =>
      mapCieloCardSaleToOutcome(baseSale({ Status: 99 })),
    ).toThrow(CieloUnknownStatusError);
    expect(() =>
      mapCieloCardSaleToOutcome(baseSale({ Status: -1 })),
    ).toThrow(CieloUnknownStatusError);

    // Void status mapping (same-day 10, next-day 11, partial 2+ReturnCode 0/9, failed)
    expect(mapCieloVoidStatusToRefundStatus({ Status: 10, ReturnCode: "9" })).toBe("done");
    expect(mapCieloVoidStatusToRefundStatus({ Status: 11, ReturnCode: "0" })).toBe("done");
    expect(mapCieloVoidStatusToRefundStatus({ Status: 2, ReturnCode: "0" })).toBe("done");
    expect(mapCieloVoidStatusToRefundStatus({ Status: 2, ReturnCode: "51" })).toBe("failed");
    expect(mapCieloVoidStatusToRefundStatus({ Status: 3, ReturnCode: "51" })).toBe("failed");
    expect(() => mapCieloVoidStatusToRefundStatus({ Status: 77 })).toThrow(
      CieloUnknownStatusError,
    );
  });

  it("Unit: validates, sanitizes, truncates, and rejects invalid SoftDescriptor (<= 13 chars)", () => {
    expect(sanitizeCieloSoftDescriptor("SANTA LUZIA")).toBe("SANTA LUZIA");
    expect(sanitizeCieloSoftDescriptor("Farmácia Santa Luzia")).toBe(
      "Farmacia Sant",
    );
    expect(sanitizeCieloSoftDescriptor("Farmácia Santa Luzia")?.length).toBeLessThanOrEqual(
      13,
    );
    expect(sanitizeCieloSoftDescriptor("  ")).toBeUndefined();
    expect(sanitizeCieloSoftDescriptor(undefined)).toBeUndefined();
    expect(() => sanitizeCieloSoftDescriptor("!!!@@@###")).toThrow(
      CieloInvalidSoftDescriptorError,
    );
  });

  it("Unit: createCardCharge sends zero PII, Capture=true, ByMerchant, SoftDescriptor, and is idempotent by MerchantOrderId", async () => {
    const provider = new CieloPaymentProvider({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      clock: createFixedClock("2026-12-08T12:00:00.000Z"),
    });

    const charge1 = await provider.createCardCharge({
      orderId: "00000000-0000-4000-8000-000000000101",
      orderNumber: "SL-000101",
      amountCents: 12_000,
      installments: 3,
      cardToken: "tok_cielo_approve_idem_0001",
      idempotencyKey: "order:00000000-0000-4000-8000-000000000101:card:1",
      statementDescriptor: "Farmácia Santa Luzia",
    });

    expect(charge1.status).toBe("PAID");
    expect(charge1.amountCents).toBe(12_000);

    const postSale = mockServer.requests.find(
      (r) => r.server === "api" && r.method === "POST" && r.url === "/1/sales",
    );
    expect(postSale).toBeDefined();
    const sent = JSON.parse(postSale!.body) as {
      Customer: Record<string, unknown>;
      Payment: Record<string, unknown>;
    };
    expect(sent.Customer).toEqual({ Name: "Pedido SL-000101" });
    expect("Identity" in sent.Customer).toBe(false);
    expect("Email" in sent.Customer).toBe(false);
    expect("Address" in sent.Customer).toBe(false);
    expect(sent.Payment.Type).toBe("CreditCard");
    expect(sent.Payment.Capture).toBe(true);
    expect(sent.Payment.Interest).toBe("ByMerchant");
    expect(sent.Payment.Installments).toBe(3);
    expect(sent.Payment.SoftDescriptor).toBe("Farmacia Sant");
    expect("FraudAnalysis" in sent.Payment).toBe(false);

    // Retry with same idempotencyKey reuses existing sale via Query API without calling POST /1/sales again
    const postCountBefore = mockServer.requests.filter(
      (r) => r.server === "api" && r.method === "POST",
    ).length;
    const charge2 = await provider.createCardCharge({
      orderId: "00000000-0000-4000-8000-000000000101",
      orderNumber: "SL-000101",
      amountCents: 12_000,
      installments: 3,
      cardToken: "tok_cielo_approve_idem_0001",
      idempotencyKey: "order:00000000-0000-4000-8000-000000000101:card:1",
    });
    const postCountAfter = mockServer.requests.filter(
      (r) => r.server === "api" && r.method === "POST",
    ).length;
    expect(charge2.providerRef).toBe(charge1.providerRef);
    expect(postCountAfter).toBe(postCountBefore);

    // Partial refund + remaining refund = full refund (same-day Voided + idempotent retry)
    mockServer.setVoidSettlementMode("same_day");
    const rPartial = await provider.refund({
      providerRef: charge1.providerRef,
      amountCents: 4_000,
      idempotencyKey: "refund:101:part1",
      reason: "partial_return",
    });
    expect(rPartial.status).toBe("done");
    expect(rPartial.amountCents).toBe(4_000);
    const snapPartial = await provider.getPayment(charge1.providerRef);
    expect(snapPartial.status).toBe("PARTIALLY_REFUNDED");

    const rRest1 = await provider.refund({
      providerRef: charge1.providerRef,
      amountCents: 8_000,
      idempotencyKey: "refund:101:part2",
      reason: "remaining_return",
    });
    const rRest2 = await provider.refund({
      providerRef: charge1.providerRef,
      amountCents: 8_000,
      idempotencyKey: "refund:101:part2",
      reason: "remaining_return",
    });
    expect(rRest1.status).toBe("done");
    expect(rRest2.providerRefundRef).toBe(rRest1.providerRefundRef);
    const snapFull = await provider.getPayment(charge1.providerRef);
    expect(snapFull.status).toBe("CANCELLED");
  });

  it("AC-2 & AC-4: card timeout/5xx/invalid Zod/token reused errors are controlled and NEVER leak PaymentToken or MerchantKey", async () => {
    const logLines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const capturedLogger = createLogger({ level: "debug", destination });

    const provider = new CieloPaymentProvider({
      apiUrl: mockServer.apiUrl,
      queryUrl: mockServer.queryUrl,
      merchantId: mockServer.merchantId,
      merchantKey: mockServer.merchantKey,
      timeoutMs: 80,
      logger: capturedLogger,
    });

    const secretCardToken = "tok_cielo_approve_super_secret_token_987654";
    const thrownMessages: string[] = [];

    // Timeout -> retriable
    mockServer.setFault("createSale", { type: "delay", delayMs: 250, remaining: 1 });
    await expect(
      provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000201",
        orderNumber: "SL-000201",
        amountCents: 5_000,
        installments: 1,
        cardToken: secretCardToken,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000201:card:1",
      }),
    ).rejects.toSatisfy((e: unknown) => {
      thrownMessages.push(e instanceof Error ? e.message : String(e));
      return e instanceof CieloTimeoutError && e.retriable === true;
    });

    // 500 -> retriable
    mockServer.setFault("createSale", { type: "http", status: 500, remaining: 1 });
    await expect(
      provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000202",
        orderNumber: "SL-000202",
        amountCents: 5_000,
        installments: 1,
        cardToken: secretCardToken,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000202:card:1",
      }),
    ).rejects.toSatisfy((e: unknown) => {
      thrownMessages.push(e instanceof Error ? e.message : String(e));
      return e instanceof CieloHttpError && e.retriable === true;
    });

    // Invalid Zod payload -> non-retriable
    mockServer.setFault("createSale", {
      type: "http",
      status: 201,
      body: { broken: true },
      remaining: 1,
    });
    await expect(
      provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000203",
        orderNumber: "SL-000203",
        amountCents: 5_000,
        installments: 1,
        cardToken: secretCardToken,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000203:card:1",
      }),
    ).rejects.toSatisfy((e: unknown) => {
      thrownMessages.push(e instanceof Error ? e.message : String(e));
      return e instanceof CieloInvalidResponseError && e.retriable === false;
    });

    // Consume token once, then reuse with different idempotencyKey -> CieloTokenReusedError
    await provider.createCardCharge({
      orderId: "00000000-0000-4000-8000-000000000204",
      orderNumber: "SL-000204",
      amountCents: 5_000,
      installments: 1,
      cardToken: secretCardToken,
      idempotencyKey: "order:00000000-0000-4000-8000-000000000204:card:1",
    });
    await expect(
      provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000205",
        orderNumber: "SL-000205",
        amountCents: 5_000,
        installments: 1,
        cardToken: secretCardToken,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000205:card:1",
      }),
    ).rejects.toSatisfy((e: unknown) => {
      thrownMessages.push(e instanceof Error ? e.message : String(e));
      return e instanceof CieloTokenReusedError && e.code === "TokenReused";
    });

    // Also test SOP access token issuance and logger redaction of Cielo card fields
    const sopAccessToken = await issueCieloSopAccessToken({
      authUrl: `${mockServer.sopUrl}/oauth2/token`,
      sopUrl: mockServer.sopUrl,
      merchantId: mockServer.merchantId,
      clientId: mockServer.sopClientId,
      clientSecret: mockServer.sopClientSecret,
      logger: capturedLogger,
    });
    expect(sopAccessToken).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
    expect(mockServer.issuedSopAccessTokens).toContain(sopAccessToken);

    capturedLogger.info(
      {
        PaymentToken: secretCardToken,
        AccessToken: sopAccessToken,
        ClientSecret: mockServer.sopClientSecret,
        MerchantKey: mockServer.merchantKey,
      },
      "Synthetic Cielo card redaction check",
    );

    const allOutput = [...logLines, ...thrownMessages].join("\n");
    expect(allOutput).not.toContain(secretCardToken);
    expect(allOutput).not.toContain(sopAccessToken);
    expect(allOutput).not.toContain(mockServer.sopClientSecret);
    expect(allOutput).not.toContain(mockServer.merchantKey);
    expect(allOutput).not.toContain(mockServer.merchantId);
  });

  it("Unit: parses synthetic Cielo credit card JSON fixtures cleanly", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    const approved = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-approved.json"), "utf8"),
    );
    const declined = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-declined.json"), "utf8"),
    );
    const inReview = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-in-review.json"), "utf8"),
    );
    const req3ds = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-3ds-required.json"), "utf8"),
    );
    const voidPartial = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-void-partial.json"), "utf8"),
    );
    const voidFull = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "card-void-full.json"), "utf8"),
    );

    expect(mapCieloSaleToSnapshot(approved, now)).toMatchObject({
      status: "PAID",
      amountCents: 10_000,
    });
    expect(mapCieloSaleToSnapshot(declined, now)).toMatchObject({
      status: "FAILED",
      failureCode: "cielo_05",
    });
    expect(mapCieloSaleToSnapshot(inReview, now)).toMatchObject({
      status: "IN_REVIEW",
      failureCode: null,
    });
    expect(mapCieloSaleToSnapshot(req3ds, now)).toMatchObject({
      status: "FAILED",
      failureCode: "authentication_required",
    });
    expect(mapCieloVoidStatusToRefundStatus(voidPartial)).toBe("done");
    expect(mapCieloVoidStatusToRefundStatus(voidFull)).toBe("done");
  });

  it("REV-3: aborts with retriable CieloTimeoutError when response headers arrive but body stream hangs (CieloClient & issueCieloSopAccessToken)", async () => {
    const sockets = new Set<import("node:net").Socket>();
    const hangingServer = createHttpServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.flushHeaders();
      // Intentionally never ends the response body
    });
    hangingServer.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });

    await new Promise<void>((resolveListen) => {
      hangingServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const port = (hangingServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const client = new CieloClient({
        apiUrl: baseUrl,
        queryUrl: baseUrl,
        merchantId: mockServer.merchantId,
        merchantKey: mockServer.merchantKey,
        timeoutMs: 120,
      });

      const startClient = Date.now();
      await expect(client.getSaleByPaymentId("pay-hanging-body")).rejects.toMatchObject({
        name: "CieloTimeoutError",
        code: "CieloTimeout",
        retriable: true,
      });
      expect(Date.now() - startClient).toBeLessThan(2_000);

      const startSop = Date.now();
      await expect(
        issueCieloSopAccessToken({
          authUrl: `${baseUrl}/oauth2/token`,
          sopUrl: baseUrl,
          merchantId: mockServer.merchantId,
          clientId: mockServer.sopClientId,
          clientSecret: mockServer.sopClientSecret,
          timeoutMs: 120,
        }),
      ).rejects.toMatchObject({
        name: "CieloTimeoutError",
        code: "CieloTimeout",
        retriable: true,
      });
      expect(Date.now() - startSop).toBeLessThan(2_000);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolveClose) => hangingServer.close(() => resolveClose()));
    }
  });

  it("FIX-A: computeCieloSopTtlSeconds and issueCieloSopAccessTokenWithMeta use official Issued/ExpiresIn timestamps with bounds and safe fallback", async () => {
    // Official Cielo SOP doc example (2023-08-05T08:50:04 -> 2023-08-05T09:10:04 = 20 min = 1200 s)
    expect(
      computeCieloSopTtlSeconds("2023-08-05T08:50:04", "2023-08-05T09:10:04"),
    ).toBe(1200);
    // Short valid TTL (5 min = 300 s)
    expect(
      computeCieloSopTtlSeconds("2026-12-10T15:00:00", "2026-12-10T15:05:00"),
    ).toBe(300);
    // Reject missing, inverted, out-of-bounds, and undocumented formats
    expect(
      computeCieloSopTtlSeconds(undefined, "2023-08-05T09:10:04"),
    ).toBeNull();
    expect(
      computeCieloSopTtlSeconds("2023-08-05T09:10:04", "2023-08-05T08:50:04"),
    ).toBeNull();
    expect(
      computeCieloSopTtlSeconds("2023-08-05T09:00:00", "2023-08-05T09:00:30"),
    ).toBeNull(); // < 60 s
    expect(
      computeCieloSopTtlSeconds("2023-08-05T09:00:00", "2023-08-05T10:00:01"),
    ).toBeNull(); // > 3600 s
    expect(computeCieloSopTtlSeconds("2023-08-05T08:50:04", 999999999)).toBeNull();
    expect(computeCieloSopTtlSeconds("2023-08-05T08:50:04", "00:20:00")).toBeNull();
    expect(computeCieloSopTtlSeconds("2023-08-05T08:50:04", 1200)).toBeNull();
    expect(computeCieloSopTtlSeconds("", "")).toBeNull();
    // Fractional seconds and timezone offsets are undocumented -> rejected
    expect(
      computeCieloSopTtlSeconds(
        "2023-08-05T08:50:04.000",
        "2023-08-05T09:10:04.000",
      ),
    ).toBeNull();
    expect(
      computeCieloSopTtlSeconds(
        "2023-08-05T08:50:04Z",
        "2023-08-05T09:10:04Z",
      ),
    ).toBeNull();
    expect(
      computeCieloSopTtlSeconds(
        "2023-08-05T08:50:04-03:00",
        "2023-08-05T09:10:04-03:00",
      ),
    ).toBeNull();

    // Default mock emits official timestamps 20 min apart
    const issuedDefault = await issueCieloSopAccessTokenWithMeta({
      authUrl: `${mockServer.sopUrl}/oauth2/token`,
      sopUrl: mockServer.sopUrl,
      merchantId: mockServer.merchantId,
      clientId: mockServer.sopClientId,
      clientSecret: mockServer.sopClientSecret,
    });
    expect(issuedDefault.accessToken.length).toBeGreaterThanOrEqual(8);
    expect(issuedDefault.ttlSeconds).toBe(1200);

    // Short TTL (5 min) from mock is respected
    mockServer.setSopTokenTiming({ ttlSeconds: 300 });
    const issuedShort = await issueCieloSopAccessTokenWithMeta({
      authUrl: `${mockServer.sopUrl}/oauth2/token`,
      sopUrl: mockServer.sopUrl,
      merchantId: mockServer.merchantId,
      clientId: mockServer.sopClientId,
      clientSecret: mockServer.sopClientSecret,
    });
    expect(issuedShort.ttlSeconds).toBe(300);

    // Invalid / missing formats fall back to 1200 s and log reason WITHOUT leaking AccessToken
    const logLines: string[] = [];
    const capturedLogger = createLogger({
      level: "debug",
      destination: new Writable({
        write(chunk, _enc, cb) {
          logLines.push(chunk.toString("utf8"));
          cb();
        },
      }),
    });

    mockServer.setSopTokenTiming({ rawExpiresIn: "00:20:00" });
    const issuedInvalid = await issueCieloSopAccessTokenWithMeta({
      authUrl: `${mockServer.sopUrl}/oauth2/token`,
      sopUrl: mockServer.sopUrl,
      merchantId: mockServer.merchantId,
      clientId: mockServer.sopClientId,
      clientSecret: mockServer.sopClientSecret,
      logger: capturedLogger,
    });
    expect(issuedInvalid.ttlSeconds).toBe(CIELO_SOP_DEFAULT_TTL_SECONDS);

    mockServer.setSopTokenTiming({ rawIssued: undefined });
    const issuedMissing = await issueCieloSopAccessTokenWithMeta({
      authUrl: `${mockServer.sopUrl}/oauth2/token`,
      sopUrl: mockServer.sopUrl,
      merchantId: mockServer.merchantId,
      clientId: mockServer.sopClientId,
      clientSecret: mockServer.sopClientSecret,
      logger: capturedLogger,
    });
    expect(issuedMissing.ttlSeconds).toBe(CIELO_SOP_DEFAULT_TTL_SECONDS);

    const joinedLogs = logLines.join("\n");
    expect(joinedLogs).toContain('"reason":"ttl_invalid"');
    expect(joinedLogs).toContain('"reason":"ttl_missing"');
    expect(joinedLogs).not.toContain(issuedInvalid.accessToken);
    expect(joinedLogs).not.toContain(issuedMissing.accessToken);
  });
});
