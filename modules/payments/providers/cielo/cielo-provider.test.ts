import { readFileSync } from "node:fs";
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
  CIELO_STATUS_MAP,
  CieloClient,
  CieloHttpError,
  CieloInvalidResponseError,
  CieloPaymentProvider,
  CieloTimeoutError,
  CieloUnknownStatusError,
  computeCieloQrCodeExpirationSeconds,
  deriveCieloMerchantOrderId,
  mapCieloSaleToSnapshot,
  mapCieloStatus,
  parseCieloDateOrNull,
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
