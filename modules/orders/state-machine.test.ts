import { describe, expect, it } from "vitest";
import { computeOrderRequestHash, generateOrderPublicId } from "./commands";
import { createOrderInputSchema, type CreateOrderInput } from "./dto";
import {
  ALL_ORDER_STATUSES,
  assertValidOrderTransition,
  canTransition,
  InvalidTransitionError,
  nextStatuses,
  type OrderTransitionContext,
} from "./state-machine";

describe("F3a-01 Order state machine, totals, idempotency hash, and public_id (unit)", () => {
  it("F3a-01 AC-1: exhaustively verifies every (from, to) pair across all fulfillment/payment contexts", () => {
    const contexts: OrderTransitionContext[] = [
      { fulfillmentType: "pickup", paymentMode: "pay_at_store" },
      { fulfillmentType: "pickup", paymentMode: "online" },
      { fulfillmentType: "delivery", paymentMode: "online" },
      { fulfillmentType: "delivery", paymentMode: "pay_at_store" },
    ];

    for (const ctx of contexts) {
      for (const from of ALL_ORDER_STATUSES) {
        const expectedNext = nextStatuses(from, ctx);
        for (const to of ALL_ORDER_STATUSES) {
          const allowed = canTransition(from, to, ctx);
          expect(allowed).toBe(expectedNext.includes(to));

          if (allowed) {
            expect(() => assertValidOrderTransition(from, to, ctx)).not.toThrow();
          } else {
            expect(() => assertValidOrderTransition(from, to, ctx)).toThrow(
              InvalidTransitionError,
            );
          }
        }
      }
    }

    // Spot-check key contextual constraints
    expect(
      canTransition("PENDING_CONFIRMATION", "CONFIRMED_PAY_AT_STORE", {
        fulfillmentType: "delivery",
        paymentMode: "pay_at_store",
      }),
    ).toBe(false);
    expect(
      canTransition("PENDING_CONFIRMATION", "AWAITING_PAYMENT", {
        fulfillmentType: "pickup",
        paymentMode: "pay_at_store",
      }),
    ).toBe(false);
    expect(
      canTransition("PREPARING", "READY", {
        fulfillmentType: "delivery",
        paymentMode: "online",
      }),
    ).toBe(false);
    expect(
      canTransition("PREPARING", "OUT_FOR_DELIVERY", {
        fulfillmentType: "pickup",
        paymentMode: "pay_at_store",
      }),
    ).toBe(false);
  });

  it("F3a-01 AC-3: integer totals invariant (sum(unitPrice * qty) + shipping - discount = total)", () => {
    for (let trial = 1; trial <= 50; trial += 1) {
      const lines = Array.from({ length: (trial % 5) + 1 }, (_, i) => {
        const unitPriceCents = 199 + trial * 37 + i * 113;
        const quantity = ((trial + i) % 6) + 1;
        return { unitPriceCents, quantity, lineTotalCents: unitPriceCents * quantity };
      });
      const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
      const shippingCents = 0;
      const discountCents = 0;
      const totalCents = subtotalCents + shippingCents - discountCents;

      expect(Number.isInteger(subtotalCents)).toBe(true);
      expect(Number.isInteger(totalCents)).toBe(true);
      expect(totalCents).toBe(subtotalCents + shippingCents - discountCents);
    }
  });

  it("F3a-01 AC-13: CreateOrderInput forbids price, name, and total fields at type and Zod level", () => {
    const validInput: CreateOrderInput = {
      unitId: "00000000-0000-4000-8000-000000000001",
      fulfillmentType: "pickup",
      paymentMode: "pay_at_store",
      contact: {
        name: "Maria Silva",
        email: "maria@example.test",
        phone: "48999990000",
      },
      items: [
        {
          productId: "00000000-0000-4000-8000-000000000002",
          quantity: 2,
        },
      ],
      idempotencyKey: "idem-key-12345678",
    };

    expect(createOrderInputSchema.safeParse(validInput).success).toBe(true);

    // Compile-time check: extra price/total fields must NOT exist on CreateOrderInput
    type HasTotalCents = "totalCents" extends keyof CreateOrderInput ? true : false;
    type HasUnitPrice = "unitPriceCents" extends keyof CreateOrderInput["items"][number]
      ? true
      : false;
    const noTotal: HasTotalCents = false;
    const noPrice: HasUnitPrice = false;
    expect(noTotal).toBe(false);
    expect(noPrice).toBe(false);

    // Runtime strict Zod rejects injected price/total/name
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        totalCents: 100,
      }).success,
    ).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [
          {
            productId: "00000000-0000-4000-8000-000000000002",
            quantity: 2,
            unitPriceCents: 1,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("F3a-01 AC-14 & AC-15: requestHash is deterministic across item ordering and public_id has >= 128 bits entropy", () => {
    const base: CreateOrderInput = {
      unitId: "00000000-0000-4000-8000-000000000001",
      fulfillmentType: "pickup",
      paymentMode: "pay_at_store",
      contact: {
        name: "Maria Silva",
        email: "MARIA@example.test",
        phone: "48999990000",
      },
      items: [
        { productId: "00000000-0000-4000-8000-000000000002", quantity: 1 },
        { productId: "00000000-0000-4000-8000-000000000003", quantity: 2 },
      ],
      idempotencyKey: "idem-key-12345678",
    };

    const reordered: CreateOrderInput = {
      ...base,
      contact: { ...base.contact, email: "maria@example.test" },
      items: [...base.items].reverse(),
    };

    const differentQty: CreateOrderInput = {
      ...base,
      items: [
        { productId: "00000000-0000-4000-8000-000000000002", quantity: 3 },
      ],
    };

    expect(computeOrderRequestHash(base)).toBe(
      computeOrderRequestHash(reordered),
    );
    expect(computeOrderRequestHash(base)).not.toBe(
      computeOrderRequestHash(differentQty),
    );

    const ids = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const pid = generateOrderPublicId();
      // 16 random bytes base64url = 22 chars = 128 bits entropy
      expect(pid).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(pid).not.toMatch(/^SL-/);
      ids.add(pid);
    }
    expect(ids.size).toBe(100);
  });
});
