import { describe, expect, it } from "vitest";
import {
  addCartItem,
  countCartItems,
  createEmptyCart,
  mergeCartItems,
  parseCartJson,
  removeCartItem,
  serializeCart,
  switchCartUnit,
  updateCartItemQty,
} from "./cart";
import { isValidBrazilPhone, placeOrderInputSchema } from "./dto";

const PROD_A = "11111111-1111-4111-8111-111111111111";
const PROD_B = "22222222-2222-4222-8222-222222222222";

describe("F3a-03 cart parser, merge, and limit logic (unit)", () => {
  it("parses valid sl_cart_v1 JSON, strips tampered price fields, and merges duplicates", () => {
    const raw = JSON.stringify({
      unitSlug: "morrotes",
      items: [
        { productId: PROD_A, qty: 2, priceCents: 1 },
        { productId: PROD_B, qty: 1, unitPrice: 0 },
        { productId: PROD_A, qty: 3, totalCents: 1 },
      ],
      totalCents: 1,
    });

    const parsed = parseCartJson(raw);
    expect(parsed).toEqual({
      unitSlug: "morrotes",
      items: [
        { productId: PROD_A, qty: 5 },
        { productId: PROD_B, qty: 1 },
      ],
    });

    const serialized = serializeCart(parsed);
    expect(serialized).not.toContain("priceCents");
    expect(serialized).not.toContain("totalCents");
  });

  it("falls back to empty cart on corrupted or untrusted localStorage JSON", () => {
    expect(parseCartJson(null, "km60")).toEqual(createEmptyCart("km60"));
    expect(parseCartJson("{not-json", "morrotes")).toEqual(
      createEmptyCart("morrotes"),
    );
    expect(
      parseCartJson(JSON.stringify({ unitSlug: "invalid", items: [] })),
    ).toEqual(createEmptyCart("km60"));
    expect(
      parseCartJson(
        JSON.stringify({
          unitSlug: "km60",
          items: [{ productId: "not-a-uuid", qty: 1 }],
        }),
      ),
    ).toEqual(createEmptyCart("km60"));
    expect(
      parseCartJson(
        JSON.stringify({
          unitSlug: "km60",
          items: [{ productId: PROD_A, qty: -2 }],
        }),
      ),
    ).toEqual(createEmptyCart("km60"));
  });

  it("merges duplicate items and respects per-product maxQty limits", () => {
    const limits = new Map<string, number>([
      [PROD_A, 4],
      [PROD_B, 0],
    ]);
    const merged = mergeCartItems(
      [
        { productId: PROD_A, qty: 3 },
        { productId: PROD_A, qty: 5 },
        { productId: PROD_B, qty: 2 },
      ],
      limits,
    );

    expect(merged).toEqual([{ productId: PROD_A, qty: 4 }]);
  });

  it("adds items, enforces maxQty, and requests confirmation when switching units with items", () => {
    const empty = createEmptyCart("km60");
    const first = addCartItem(empty, "km60", PROD_A, 2, 3);
    expect(first.requiresUnitSwitchConfirm).toBe(false);
    expect(first.next.items).toEqual([{ productId: PROD_A, qty: 2 }]);

    const capped = addCartItem(first.next, "km60", PROD_A, 5, 3);
    expect(capped.next.items).toEqual([{ productId: PROD_A, qty: 3 }]);
    expect(countCartItems(capped.next)).toBe(3);

    // Adding an item from another unit while cart has items asks for confirmation
    const crossUnit = addCartItem(capped.next, "morrotes", PROD_B, 1);
    expect(crossUnit.requiresUnitSwitchConfirm).toBe(true);
    expect(crossUnit.next).toEqual(capped.next);

    // Confirming unit switch empties cart
    const switched = switchCartUnit(capped.next, "morrotes");
    expect(switched).toEqual({ unitSlug: "morrotes", items: [] });
  });

  it("updates and removes items cleanly", () => {
    const initial = {
      unitSlug: "km60" as const,
      items: [
        { productId: PROD_A, qty: 2 },
        { productId: PROD_B, qty: 1 },
      ],
    };

    const updated = updateCartItemQty(initial, PROD_A, 10, 4);
    expect(updated.items).toEqual([
      { productId: PROD_A, qty: 4 },
      { productId: PROD_B, qty: 1 },
    ]);

    const removedByZero = updateCartItemQty(updated, PROD_A, 0);
    expect(removedByZero.items).toEqual([{ productId: PROD_B, qty: 1 }]);

    const removedExplicit = removeCartItem(removedByZero, PROD_B);
    expect(removedExplicit.items).toEqual([]);
  });

  it("validates BR phone numbers and strips tampered prices in placeOrderInputSchema", () => {
    expect(isValidBrazilPhone("(48) 99999-1234")).toBe(true);
    expect(isValidBrazilPhone("4836221234")).toBe(true);
    expect(isValidBrazilPhone("+55 48 99999-1234")).toBe(true);
    expect(isValidBrazilPhone("12345")).toBe(false);

    const parsed = placeOrderInputSchema.safeParse({
      unitSlug: "km60",
      fulfillmentType: "pickup",
      paymentMode: "pay_at_store",
      contact: {
        name: "Maria Silva",
        email: "maria@example.test",
        phone: "(48) 99999-1234",
      },
      note: "Retiro amanhã",
      acceptTerms: true,
      items: [{ productId: PROD_A, qty: 2, priceCents: 1 }],
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      totalCents: 1,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.items[0]).toEqual({ productId: PROD_A, qty: 2 });
      expect("totalCents" in parsed.data).toBe(false);
    }

    const rejectedTerms = placeOrderInputSchema.safeParse({
      unitSlug: "km60",
      fulfillmentType: "pickup",
      paymentMode: "pay_at_store",
      contact: {
        name: "Maria Silva",
        email: "maria@example.test",
        phone: "(48) 99999-1234",
      },
      acceptTerms: false,
      items: [{ productId: PROD_A, qty: 1 }],
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
    });
    expect(rejectedTerms.success).toBe(false);
  });
});
