import { describe, expect, it } from "vitest";
import {
  assertNoPaymentSensitiveData,
  paymentEventMinimalPayloadSchema,
} from "../../dto";
import {
  ProviderMethodNotSupportedError,
  type PaymentProvider,
  type WebhookHeaders,
} from "../../provider";

export interface PaymentProviderContractHarness {
  provider: PaymentProvider;
  /**
   * True when provider webhooks are minimal hints without status/amount (e.g. Cielo),
   * so `parseWebhook` is only expected to return valid minimal payload + `providerRef`
   * while `getPayment` confirms authoritative `PAID` status and amount.
   */
  webhookIsMinimalHint?: boolean;
  /** Transitions a created payment on the provider side to PAID and returns a valid signed webhook. */
  simulatePaidWebhook: (providerRef: string) => {
    rawBody: string;
    headers: WebhookHeaders;
  };
  /** Returns a webhook with an intentionally tampered/invalid signature. */
  buildInvalidWebhook: (providerRef: string) => {
    rawBody: string;
    headers: WebhookHeaders;
  };
}

/**
 * Reusable contract test suite that EVERY `PaymentProvider` adapter (fake, PagBank, Cielo)
 * MUST pass (F3b-01 AC-1, ADR-004).
 */
export function paymentProviderContract(
  suiteName: string,
  createHarness: () => PaymentProviderContractHarness,
): void {
  describe(`paymentProviderContract(${suiteName})`, () => {
    it("AC-1: exposes capabilities and creates a Pix payment idempotently", async () => {
      const { provider } = createHarness();
      expect(provider.capabilities.pix).toBe(true);

      const expiresAt = new Date("2026-12-05T12:30:00.000Z");
      const first = await provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000001",
        orderNumber: "SL-000001",
        amountCents: 4590,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000001:pix:1",
        expiresAt,
      });

      expect(first.providerRef.length).toBeGreaterThan(0);
      expect(first.status).toBe("PENDING");
      expect(first.pixEmv.length).toBeGreaterThan(10);
      expect(first.amountCents).toBe(4590);

      const second = await provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000001",
        orderNumber: "SL-000001",
        amountCents: 4590,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000001:pix:1",
        expiresAt,
      });

      expect(second.providerRef).toBe(first.providerRef);
      expect(second.pixEmv).toBe(first.pixEmv);
    });

    it("AC-1: getPayment returns normalized snapshot matching created Pix", async () => {
      const { provider } = createHarness();
      const created = await provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000002",
        orderNumber: "SL-000002",
        amountCents: 1990,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000002:pix:1",
        expiresAt: new Date("2026-12-05T12:30:00.000Z"),
      });

      const snapshot = await provider.getPayment(created.providerRef);
      expect(snapshot.providerRef).toBe(created.providerRef);
      expect(snapshot.status).toBe("PENDING");
      expect(snapshot.amountCents).toBe(1990);
      expect(snapshot.currency).toBe("BRL");
    });

    it("AC-1: verifies valid webhook signature, rejects invalid signature, and parses minimal payload without sensitive fields", async () => {
      const {
        provider,
        webhookIsMinimalHint,
        simulatePaidWebhook,
        buildInvalidWebhook,
      } = createHarness();

      const created = await provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000003",
        orderNumber: "SL-000003",
        amountCents: 3500,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000003:pix:1",
        expiresAt: new Date("2026-12-05T12:30:00.000Z"),
      });

      const invalid = buildInvalidWebhook(created.providerRef);
      expect(
        await provider.verifyWebhook(invalid.rawBody, invalid.headers),
      ).toBe(false);

      const valid = simulatePaidWebhook(created.providerRef);
      expect(await provider.verifyWebhook(valid.rawBody, valid.headers)).toBe(
        true,
      );

      const parsed = provider.parseWebhook(valid.rawBody);
      expect(() => paymentEventMinimalPayloadSchema.parse(parsed)).not.toThrow();
      expect(() => assertNoPaymentSensitiveData(parsed)).not.toThrow();
      expect(parsed.providerRef).toBe(created.providerRef);
      if (!webhookIsMinimalHint) {
        expect(parsed.status).toBe("PAID");
        expect(parsed.amountCents).toBe(3500);
      }

      const confirmed = await provider.getPayment(created.providerRef);
      expect(confirmed.status).toBe("PAID");
      expect(confirmed.amountCents).toBe(3500);
    });

    it("AC-1: supports refund idempotently after PAID", async () => {
      const { provider, simulatePaidWebhook } = createHarness();
      const created = await provider.createPix({
        orderId: "00000000-0000-4000-8000-000000000004",
        orderNumber: "SL-000004",
        amountCents: 5000,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000004:pix:1",
        expiresAt: new Date("2026-12-05T12:30:00.000Z"),
      });

      simulatePaidWebhook(created.providerRef);

      const r1 = await provider.refund({
        providerRef: created.providerRef,
        amountCents: 5000,
        idempotencyKey: "refund:00000000-0000-4000-8000-000000000004:1",
        reason: "order_cancelled",
      });
      const r2 = await provider.refund({
        providerRef: created.providerRef,
        amountCents: 5000,
        idempotencyKey: "refund:00000000-0000-4000-8000-000000000004:1",
        reason: "order_cancelled",
      });

      expect(r1.providerRefundRef).toBe(r2.providerRefundRef);
      expect(r1.amountCents).toBe(5000);
    });

    it("AC-1: rejects createCardCharge with ProviderMethodNotSupportedError when creditCard capability is false", async () => {
      const { provider } = createHarness();
      if (!provider.capabilities.creditCard) {
        await expect(
          provider.createCardCharge({
            orderId: "00000000-0000-4000-8000-000000000005",
            orderNumber: "SL-000005",
            amountCents: 2000,
            installments: 1,
            cardToken: "tok_opaque_test",
            idempotencyKey: "order:00000000-0000-4000-8000-000000000005:card:1",
          }),
        ).rejects.toBeInstanceOf(ProviderMethodNotSupportedError);
      }
    });
  });
}
