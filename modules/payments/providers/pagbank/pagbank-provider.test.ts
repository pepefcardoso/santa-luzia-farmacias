import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";
import { createFixedClock } from "@/lib/time";
import {
  startMockPagBankServer,
  type MockPagBankServer,
} from "@/tests/fixtures/pagbank/mock-server";
import { computeEffectivePixExpiresAt } from "../../pix-helpers";
import { paymentProviderContract } from "../fake/contract";
import { resolveProviderByName } from "../registry";
import {
  computePagBankAuthenticityToken,
  PAGBANK_WEBHOOK_SIGNATURE_HEADER,
  PagBankClient,
  PagBankHttpError,
  PagBankInvalidResponseError,
  PagBankPayerTaxIdBlockedError,
  PagBankPaymentProvider,
  PagBankTimeoutError,
  PagBankUnknownStatusError,
  formatPagBankExpirationDate,
  mapPagBankChargeStatus,
  mapPagBankOrderToSnapshot,
  mapPagBankStatus,
} from "./index";

const FIXTURES_DIR = resolve(
  import.meta.dirname,
  "../../../../tests/fixtures/pagbank",
);

const SYNTHETIC_TEST_PAYER = {
  name: "Cliente Teste Sintetico",
  email: "cliente.sintetico@example.test",
  tax_id: "11144477735",
} as const;

let mockServer: MockPagBankServer;

beforeAll(async () => {
  mockServer = await startMockPagBankServer();
});

afterAll(async () => {
  await mockServer.close();
});

beforeEach(() => {
  mockServer.reset();
});

// AC-1: Run the shared PaymentProvider contract suite against the local PagBank HTTP mock server
// (injecting synthetic test-only payer data so the HTTP contract is verified end-to-end without
// adding any production workaround for the pending LGPD CPF/CNPJ decision).
paymentProviderContract("pagbank", () => {
  const provider = new PagBankPaymentProvider({
    baseUrl: mockServer.baseUrl,
    token: mockServer.token,
    appUrl: "https://loja.example.test",
    clock: createFixedClock("2026-12-05T12:00:00.000Z"),
    resolvePayer: () => SYNTHETIC_TEST_PAYER,
  });

  return {
    provider,
    simulatePaidWebhook: (providerRef: string) => {
      mockServer.markOrderPaid(providerRef, {
        paidAt: "2026-12-05T12:05:00.000Z",
      });
      return mockServer.buildSignedWebhook(providerRef);
    },
    buildInvalidWebhook: (providerRef: string) => {
      mockServer.markOrderPaid(providerRef);
      return mockServer.buildTamperedWebhook(providerRef);
    },
  };
});

describe("F3b-03 PagBank Pix provider (unit & local HTTP server)", () => {
  it("Step 0.5 (LGPD guard): default PagBankPaymentProvider and registry block createPix with controlled error (no fake CPF workaround)", async () => {
    const provider = new PagBankPaymentProvider({
      baseUrl: mockServer.baseUrl,
      token: mockServer.token,
      appUrl: "https://loja.example.test",
    });

    await expect(
      provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000010",
        orderNumber: "SL-000010",
        amountCents: 2500,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000010:pix:1",
        expiresAt: new Date("2026-12-05T12:30:00.000Z"),
      }),
    ).rejects.toBeInstanceOf(PagBankPayerTaxIdBlockedError);

    // Zero HTTP requests made when blocked
    expect(mockServer.requests).toHaveLength(0);

    // Registry-instantiated provider MUST also block createPix by default
    const resolved = resolveProviderByName("pagbank", {
      env: {
        NODE_ENV: "development",
        PAGBANK_ENV: "sandbox",
        PAGBANK_BASE_URL: "https://sandbox.api.pagseguro.com",
        PAGBANK_TOKEN: "pb_synthetic_test_token_12345",
        NEXT_PUBLIC_APP_URL: "https://loja.example.test",
      },
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      await expect(
        resolved.value.createPix({
          orderId: "00000000-0000-4000-8000-000000000011",
          orderNumber: "SL-000011",
          amountCents: 2500,
          idempotencyKey: "order:00000000-0000-4000-8000-000000000011:pix:1",
          expiresAt: new Date("2026-12-05T12:30:00.000Z"),
        }),
      ).rejects.toBeInstanceOf(PagBankPayerTaxIdBlockedError);
    }
  });

  it("AC-2: maps every documented PagBank status to domain status and throws on unknown status (never defaults to PAID)", () => {
    const table: ReadonlyArray<readonly [string, string]> = [
      ["WAITING", "PENDING"],
      ["AUTHORIZED", "PENDING"],
      ["PAID", "PAID"],
      ["IN_ANALYSIS", "IN_REVIEW"],
      ["CANCELED", "CANCELLED"],
      ["DECLINED", "FAILED"],
      ["EXPIRED", "EXPIRED"],
    ];

    for (const [raw, expected] of table) {
      expect(mapPagBankStatus(raw)).toBe(expected);
    }

    // Refunded / partially refunded charges via amount.summary.refunded
    expect(
      mapPagBankChargeStatus({
        id: "CHAR_1",
        status: "CANCELED",
        amount: {
          value: 4590,
          currency: "BRL",
          summary: { total: 4590, paid: 4590, refunded: 4590 },
        },
      }),
    ).toBe("REFUNDED");

    expect(
      mapPagBankChargeStatus({
        id: "CHAR_2",
        status: "PAID",
        amount: {
          value: 4590,
          currency: "BRL",
          summary: { total: 4590, paid: 4590, refunded: 1000 },
        },
      }),
    ).toBe("PARTIALLY_REFUNDED");

    // Expired QR with no charges
    const expiredOrder = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "order-pix-created.json"), "utf8"),
    );
    const expiredSnapshot = mapPagBankOrderToSnapshot(
      expiredOrder,
      new Date("2026-12-05T13:00:00.000Z"),
    );
    expect(expiredSnapshot.status).toBe("EXPIRED");

    // Unknown statuses MUST throw controlled error (never PAID)
    expect(() => mapPagBankStatus("MYSTERY_STATUS")).toThrow(
      PagBankUnknownStatusError,
    );
    expect(() => mapPagBankStatus("")).toThrow(PagBankUnknownStatusError);
  });

  it("AC-3: rejects tampered raw webhook body, missing header, malformed hex, and wrong token (fixture)", () => {
    const rawFixture = readFileSync(
      resolve(FIXTURES_DIR, "order-pix-paid.json"),
      "utf8",
    );
    const token = "pb_synthetic_test_token_ac3";
    const provider = new PagBankPaymentProvider({
      baseUrl: mockServer.baseUrl,
      token,
      appUrl: "https://loja.example.test",
    });

    const validSignature = computePagBankAuthenticityToken(rawFixture, token);
    expect(
      provider.verifyWebhook(rawFixture, {
        [PAGBANK_WEBHOOK_SIGNATURE_HEADER]: validSignature,
      }),
    ).toBe(true);

    // Tampered body (even 1 extra space or modified amount) MUST fail
    const tamperedAmount = rawFixture.replace("4590", "4591");
    expect(
      provider.verifyWebhook(tamperedAmount, {
        [PAGBANK_WEBHOOK_SIGNATURE_HEADER]: validSignature,
      }),
    ).toBe(false);

    const tamperedWhitespace = `${rawFixture} `;
    expect(
      provider.verifyWebhook(tamperedWhitespace, {
        [PAGBANK_WEBHOOK_SIGNATURE_HEADER]: validSignature,
      }),
    ).toBe(false);

    // Missing header
    expect(provider.verifyWebhook(rawFixture, {})).toBe(false);

    // Malformed signature
    expect(
      provider.verifyWebhook(rawFixture, {
        [PAGBANK_WEBHOOK_SIGNATURE_HEADER]: "not-a-valid-sha256-hex",
      }),
    ).toBe(false);

    // Signed with wrong token
    const wrongSignature = computePagBankAuthenticityToken(
      rawFixture,
      "pb_wrong_token_99999",
    );
    expect(
      provider.verifyWebhook(rawFixture, {
        [PAGBANK_WEBHOOK_SIGNATURE_HEADER]: wrongSignature,
      }),
    ).toBe(false);
  });

  it("AC-4: distinguishes timeout/5xx (retriable) from 4xx/invalid-Zod-payload (non-retriable) with 1 attempt per call", async () => {
    const client = new PagBankClient({
      baseUrl: mockServer.baseUrl,
      token: mockServer.token,
      timeoutMs: 80,
    });

    // Timeout -> retriable
    mockServer.setFault("getOrder", { type: "delay", delayMs: 250 });
    let caughtTimeout: unknown;
    try {
      await client.getOrder("ORDE_TIMEOUT");
    } catch (e) {
      caughtTimeout = e;
    }
    expect(caughtTimeout).toBeInstanceOf(PagBankTimeoutError);
    expect((caughtTimeout as PagBankTimeoutError).retriable).toBe(true);
    expect(mockServer.requests).toHaveLength(1);

    // 503 -> retriable, 1 attempt
    mockServer.reset();
    mockServer.setFault("getOrder", { type: "http", status: 503 });
    let caught5xx: unknown;
    try {
      await client.getOrder("ORDE_503");
    } catch (e) {
      caught5xx = e;
    }
    expect(caught5xx).toBeInstanceOf(PagBankHttpError);
    expect((caught5xx as PagBankHttpError).retriable).toBe(true);
    expect((caught5xx as PagBankHttpError).httpStatus).toBe(503);
    expect(mockServer.requests).toHaveLength(1);

    // 400 -> non-retriable
    mockServer.reset();
    const error400 = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "error-400.json"), "utf8"),
    );
    mockServer.setFault("getOrder", {
      type: "http",
      status: 400,
      body: error400,
    });
    let caught4xx: unknown;
    try {
      await client.getOrder("ORDE_400");
    } catch (e) {
      caught4xx = e;
    }
    expect(caught4xx).toBeInstanceOf(PagBankHttpError);
    expect((caught4xx as PagBankHttpError).retriable).toBe(false);
    expect((caught4xx as PagBankHttpError).httpStatus).toBe(400);
    expect((caught4xx as PagBankHttpError).providerErrorCode).toBe("40002");

    // Unexpected JSON shape -> Zod fails with PagBankInvalidResponseError (non-retriable)
    mockServer.reset();
    mockServer.setFault("getOrder", {
      type: "http",
      status: 200,
      body: { unexpected: true },
    });
    let caughtZod: unknown;
    try {
      await client.getOrder("ORDE_BAD_SHAPE");
    } catch (e) {
      caughtZod = e;
    }
    expect(caughtZod).toBeInstanceOf(PagBankInvalidResponseError);
    expect((caughtZod as PagBankInvalidResponseError).retriable).toBe(false);
  });

  it("F3b-03: computes Pix expiration as min(pixTtlMinutes, orderLinkExpiresAt) and sends notification_urls to /api/webhooks/pagbank", async () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    const rawPixExpires = new Date(now.getTime() + 30 * 60_000); // 12:30
    const orderLinkExpires = new Date("2026-12-05T12:15:00.000Z"); // 12:15 (earlier!)
    const effective = computeEffectivePixExpiresAt(
      rawPixExpires,
      orderLinkExpires,
    );
    expect(formatPagBankExpirationDate(effective)).toBe(
      "2026-12-05T12:15:00.000Z",
    );

    const provider = new PagBankPaymentProvider({
      baseUrl: mockServer.baseUrl,
      token: mockServer.token,
      appUrl: "https://loja.example.test/",
      clock: createFixedClock(now.toISOString()),
      resolvePayer: () => SYNTHETIC_TEST_PAYER,
    });

    await provider.createPix({
      orderId: "00000000-0000-4000-8000-000000000099",
      orderNumber: "SL-000099",
      amountCents: 1234,
      idempotencyKey: "order:00000000-0000-4000-8000-000000000099:pix:1",
      expiresAt: effective,
    });

    expect(mockServer.requests).toHaveLength(1);
    const req = mockServer.requests[0]!;
    expect(req.headers["x-idempotency-key"]).toBe(
      "order:00000000-0000-4000-8000-000000000099:pix:1",
    );
    const parsedBody = JSON.parse(req.body);
    expect(parsedBody.reference_id).toBe(
      "order:00000000-0000-4000-8000-000000000099:pix:1",
    );
    expect(parsedBody.notification_urls).toEqual([
      "https://loja.example.test/api/webhooks/pagbank",
    ]);
    expect(parsedBody.qr_codes[0].expiration_date).toBe(
      "2026-12-05T12:15:00.000Z",
    );
    expect(parsedBody.qr_codes[0].amount.value).toBe(1234);
  });

  it("AC-5: never leaks PAGBANK_TOKEN or customer PII in logs across success, 4xx, 5xx, and timeout", async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const capturedLogger = createLogger({ level: "trace", destination: sink });

    const provider = new PagBankPaymentProvider({
      baseUrl: mockServer.baseUrl,
      token: mockServer.token,
      appUrl: "https://loja.example.test",
      timeoutMs: 60,
      logger: capturedLogger,
      resolvePayer: () => SYNTHETIC_TEST_PAYER,
    });

    // 1. Success
    const created = await provider.createPix({
      orderId: "00000000-0000-4000-8000-000000000077",
      orderNumber: "SL-000077",
      amountCents: 3000,
      idempotencyKey: "order:00000000-0000-4000-8000-000000000077:pix:1",
      expiresAt: new Date("2026-12-05T12:30:00.000Z"),
    });

    // 2. 500 error
    mockServer.setFault("getOrder", { type: "http", status: 500, remaining: 1 });
    await expect(provider.getPayment(created.providerRef)).rejects.toThrow();

    // 3. Timeout
    mockServer.setFault("getOrder", {
      type: "delay",
      delayMs: 150,
      remaining: 1,
    });
    await expect(provider.getPayment(created.providerRef)).rejects.toThrow();

    // 4. Invalid JSON
    mockServer.setFault("getOrder", { type: "invalid_json", remaining: 1 });
    await expect(provider.getPayment(created.providerRef)).rejects.toThrow();

    const combined = logLines.join("\n");
    expect(combined.length).toBeGreaterThan(0);
    expect(combined).not.toContain(mockServer.token);
    expect(combined).not.toContain("Bearer ");
    expect(combined).not.toContain(SYNTHETIC_TEST_PAYER.name);
    expect(combined).not.toContain(SYNTHETIC_TEST_PAYER.email);
    expect(combined).not.toContain(SYNTHETIC_TEST_PAYER.tax_id);
    expect(combined).not.toContain(created.pixEmv);
  });

  it("REV-3: aborts with retriable PagBankTimeoutError when response headers arrive but body stream hangs", async () => {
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
      const client = new PagBankClient({
        baseUrl,
        token: mockServer.token,
        timeoutMs: 120,
      });

      const startedAt = Date.now();
      await expect(client.getOrder("ORDE_HANGING_BODY")).rejects.toMatchObject({
        name: "PagBankTimeoutError",
        code: "PagBankTimeout",
        retriable: true,
      });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolveClose) => hangingServer.close(() => resolveClose()));
    }
  });
});
