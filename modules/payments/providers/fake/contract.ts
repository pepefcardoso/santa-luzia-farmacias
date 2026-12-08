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
  /**
   * Optional card token fixtures for providers with `capabilities.creditCard === true` (F3c-01).
   * Real 3c adapters (PagBank/Cielo) supply their own sandbox/mock tokens here.
   */
  cardTokens?: {
    approve: string;
    decline: string;
    inReview: string;
    requires3ds: string;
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

    it("F3c-01 AC-3 & AC-7: supports createCardCharge (approved, declined, in_review -> PAID, 3DS failure, idempotency, token reuse) when creditCard capability is true", async () => {
      const { provider, simulatePaidWebhook, cardTokens } = createHarness();
      if (!provider.capabilities.creditCard) {
        return;
      }

      const tokens = cardTokens ?? {
        approve: "tok_fake_approve_contract_1",
        decline: "tok_fake_decline_contract_2",
        inReview: "tok_fake_review_contract_3",
        requires3ds: "tok_fake_3ds_contract_4",
      };

      // 1. Approved + idempotent by idempotencyKey + refundable
      const approved1 = await provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000011",
        orderNumber: "SL-000011",
        amountCents: 10_000,
        installments: 3,
        cardToken: tokens.approve,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000011:card:1",
        statementDescriptor: "SANTA LUZIA",
      });
      expect(approved1.status).toBe("PAID");
      expect(approved1.amountCents).toBe(10_000);
      expect(approved1.failureCode).toBeNull();

      const approved2 = await provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000011",
        orderNumber: "SL-000011",
        amountCents: 10_000,
        installments: 3,
        cardToken: tokens.approve,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000011:card:1",
      });
      expect(approved2.providerRef).toBe(approved1.providerRef);

      // Reused token with different idempotencyKey MUST be rejected
      await expect(
        provider.createCardCharge({
          orderId: "00000000-0000-4000-8000-000000000012",
          orderNumber: "SL-000012",
          amountCents: 10_000,
          installments: 1,
          cardToken: tokens.approve,
          idempotencyKey: "order:00000000-0000-4000-8000-000000000012:card:1",
        }),
      ).rejects.toThrow();

      const refunded = await provider.refund({
        providerRef: approved1.providerRef,
        amountCents: 10_000,
        idempotencyKey: "refund:00000000-0000-4000-8000-000000000011:1",
        reason: "order_cancelled",
      });
      expect(refunded.amountCents).toBe(10_000);

      // 2. Declined
      const declined = await provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000013",
        orderNumber: "SL-000013",
        amountCents: 5_000,
        installments: 1,
        cardToken: tokens.decline,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000013:card:1",
      });
      expect(declined.status).toBe("FAILED");
      expect(declined.failureCode).toBeTruthy();

      // 3. IN_REVIEW -> PAID via webhook + getPayment
      const inReview = await provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000014",
        orderNumber: "SL-000014",
        amountCents: 6_000,
        installments: 2,
        cardToken: tokens.inReview,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000014:card:1",
      });
      expect(inReview.status).toBe("IN_REVIEW");

      const paidWebhook = simulatePaidWebhook(inReview.providerRef);
      expect(
        await provider.verifyWebhook(paidWebhook.rawBody, paidWebhook.headers),
      ).toBe(true);
      const confirmed = await provider.getPayment(inReview.providerRef);
      expect(confirmed.status).toBe("PAID");

      // 4. Requires 3DS / authentication -> treated as FAILED
      const authRequired = await provider.createCardCharge({
        orderId: "00000000-0000-4000-8000-000000000015",
        orderNumber: "SL-000015",
        amountCents: 4_000,
        installments: 1,
        cardToken: tokens.requires3ds,
        idempotencyKey: "order:00000000-0000-4000-8000-000000000015:card:1",
      });
      expect(authRequired.status).toBe("FAILED");
      expect(authRequired.failureCode).toBeTruthy();
    });
  });
}
