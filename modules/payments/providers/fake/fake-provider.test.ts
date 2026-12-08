import { describe, expect, it } from "vitest";
import { createFixedClock } from "@/lib/time";
import { assertNoPaymentSensitiveData } from "../../dto";
import { paymentProviderContract } from "./contract";
import {
  FAKE_WEBHOOK_SIGNATURE_HEADER,
  FakePaymentProvider,
} from "./fake-provider";

const FIXED_CLOCK = createFixedClock("2026-12-05T12:00:00.000Z");

paymentProviderContract("fake", () => {
  const provider = new FakePaymentProvider({
    webhookSecret: "unit-test-fake-webhook-secret-32chars",
    clock: FIXED_CLOCK,
  });

  return {
    provider,
    simulatePaidWebhook: (providerRef) => {
      provider.simulatePaid(providerRef);
      const env = provider.buildSignedWebhook({
        providerRef,
        status: "PAID",
      });
      return { rawBody: env.rawBody, headers: env.headers };
    },
    buildInvalidWebhook: (providerRef) => {
      const env = provider.buildSignedWebhook({
        providerRef,
        status: "PAID",
      });
      return {
        rawBody: env.rawBody,
        headers: {
          ...env.headers,
          [FAKE_WEBHOOK_SIGNATURE_HEADER]: "0".repeat(64),
        },
      };
    },
  };
});

describe("F3b-01 fake provider parsing, normalization, and AC-10 sensitive guard", () => {
  it("AC-1 & AC-10: parseWebhook drops extra/untrusted fields and returns minimal domain payload", async () => {
    const provider = new FakePaymentProvider({
      webhookSecret: "unit-test-fake-webhook-secret-32chars",
      clock: FIXED_CLOCK,
    });

    const created = await provider.createPix({
      orderId: "00000000-0000-4000-8000-000000000010",
      orderNumber: "SL-000010",
      amountCents: 2500,
      idempotencyKey: "order:00000000-0000-4000-8000-000000000010:pix:1",
      expiresAt: new Date("2026-12-05T12:30:00.000Z"),
    });

    const envelope = provider.buildSignedWebhook({
      eventId: "evt_drop_extra_1",
      providerRef: created.providerRef,
      status: "PAID",
      extraIgnored: {
        card_token: "tok_should_be_dropped",
        cvv: "123",
        customer_email: "leak@example.test",
      },
    });

    expect(provider.verifyWebhook(envelope.rawBody, envelope.headers)).toBe(
      true,
    );

    const parsed = provider.parseWebhook(envelope.rawBody);
    expect(Object.keys(parsed).sort()).toEqual([
      "amountCents",
      "currency",
      "eventId",
      "occurredAt",
      "providerRef",
      "status",
    ]);
    expect(() => assertNoPaymentSensitiveData(parsed)).not.toThrow();
  });

  it("AC-10: assertNoPaymentSensitiveData rejects PAN, CVV, cardToken, and secret keys", () => {
    expect(() =>
      assertNoPaymentSensitiveData({ card_token: "tok_123" }),
    ).toThrow();
    expect(() => assertNoPaymentSensitiveData({ cvv: "987" })).toThrow();
    expect(() =>
      assertNoPaymentSensitiveData({ note: "4111 1111 1111 1111" }),
    ).toThrow();
    expect(() =>
      assertNoPaymentSensitiveData({ apiSecret: "super-secret" }),
    ).toThrow();
    expect(() =>
      assertNoPaymentSensitiveData({
        eventId: "evt_1",
        providerRef: "fake_pix_000001",
        status: "PAID",
        amountCents: 1000,
        currency: "BRL",
        occurredAt: "2026-12-05T12:00:00.000Z",
      }),
    ).not.toThrow();
  });
});
