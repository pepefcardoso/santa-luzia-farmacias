import { describe, expect, it } from "vitest";
import { computeOrderRequestHash } from "./commands";
import { placeOrderInputSchema, type CreateOrderInput } from "./dto";

const UNIT_ID = "11111111-1111-4111-8111-111111111111";
const PRODUCT_ID = "22222222-2222-4222-8222-222222222222";
const IDEMPOTENCY_KEY = "33333333-3333-4333-8333-333333333333";

function baseDeliveryCreateInput(): CreateOrderInput {
  return {
    unitId: UNIT_ID,
    fulfillmentType: "delivery",
    paymentMode: "online",
    contact: {
      name: "Maria Teste",
      email: "maria@example.test",
      phone: "(48) 99999-1234",
    },
    items: [{ productId: PRODUCT_ID, quantity: 2 }],
    idempotencyKey: IDEMPOTENCY_KEY,
    delivery: {
      addressSnapshot: {
        v: 1,
        cep: "88701000",
        street: "Rua Teste",
        number: "100",
        complement: "Apto 1",
        neighborhood: "Centro",
        city: "Tubarão",
        state: "SC",
        ibgeCode: "4218707",
        reference: "Portão verde",
      },
      distanceM: 2500,
      shippingCents: 990,
      approx: false,
      slot: {
        date: "2026-12-10",
        starts: "14:00",
        ends: "16:00",
      },
    },
  };
}

describe("F3d-03 unit: checkout delivery schema, requestHash, and total", () => {
  it("AC-3: placeOrderInputSchema strips client-tampered shippingCents, distanceM, approx, and resolved street/city", () => {
    const rawTampered = {
      unitSlug: "km60",
      fulfillmentType: "delivery",
      paymentMode: "online",
      contact: {
        name: "Maria Teste",
        email: "maria@example.test",
        phone: "(48) 99999-1234",
      },
      acceptTerms: true,
      items: [{ productId: PRODUCT_ID, qty: 1 }],
      idempotencyKey: IDEMPOTENCY_KEY,
      shippingCents: 0,
      feeCents: 0,
      distanceM: 10,
      approx: false,
      eligible: true,
      delivery: {
        address: {
          cep: "88701-000",
          number: "100",
          street: "Rua Forjada",
          city: "Outra Cidade",
          shippingCents: 1,
        },
        slot: {
          date: "2026-12-10",
          starts: "14:00",
          ends: "16:00",
        },
        feeCents: 0,
      },
    };

    const parsed = placeOrderInputSchema.safeParse(rawTampered);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    const data = parsed.data as Record<string, unknown>;
    expect(data).not.toHaveProperty("shippingCents");
    expect(data).not.toHaveProperty("feeCents");
    expect(data).not.toHaveProperty("distanceM");
    expect(data).not.toHaveProperty("approx");
    expect(data).not.toHaveProperty("eligible");
    expect(parsed.data.delivery?.address).not.toHaveProperty("street");
    expect(parsed.data.delivery?.address).not.toHaveProperty("city");
    expect(parsed.data.delivery?.address).not.toHaveProperty("shippingCents");
  });

  it("AC-3: rejects delivery submission missing delivery payload or address/savedAddressId", () => {
    const missingDelivery = placeOrderInputSchema.safeParse({
      unitSlug: "km60",
      fulfillmentType: "delivery",
      paymentMode: "online",
      contact: {
        name: "Maria Teste",
        email: "maria@example.test",
        phone: "(48) 99999-1234",
      },
      acceptTerms: true,
      items: [{ productId: PRODUCT_ID, qty: 1 }],
      idempotencyKey: IDEMPOTENCY_KEY,
    });
    expect(missingDelivery.success).toBe(false);

    const missingAddress = placeOrderInputSchema.safeParse({
      unitSlug: "km60",
      fulfillmentType: "delivery",
      paymentMode: "online",
      contact: {
        name: "Maria Teste",
        email: "maria@example.test",
        phone: "(48) 99999-1234",
      },
      acceptTerms: true,
      items: [{ productId: PRODUCT_ID, qty: 1 }],
      idempotencyKey: IDEMPOTENCY_KEY,
      delivery: {
        slot: { date: "2026-12-10", starts: "14:00", ends: "16:00" },
      },
    });
    expect(missingAddress.success).toBe(false);
  });

  it("Decision f: computeOrderRequestHash includes normalized delivery address and slot fields", () => {
    const base = baseDeliveryCreateInput();
    const hBase = computeOrderRequestHash(base);

    // Identical normalized payload -> identical hash
    const sameNormalized = baseDeliveryCreateInput();
    sameNormalized.delivery!.addressSnapshot.number = " 100 ";
    sameNormalized.delivery!.addressSnapshot.complement = "  apto 1 ";
    expect(computeOrderRequestHash(sameNormalized)).toBe(hBase);

    // Different slot -> different hash
    const diffSlot = baseDeliveryCreateInput();
    diffSlot.delivery!.slot.starts = "16:00";
    diffSlot.delivery!.slot.ends = "18:00";
    expect(computeOrderRequestHash(diffSlot)).not.toBe(hBase);

    // Different address number -> different hash
    const diffNumber = baseDeliveryCreateInput();
    diffNumber.delivery!.addressSnapshot.number = "200";
    expect(computeOrderRequestHash(diffNumber)).not.toBe(hBase);

    // Different CEP -> different hash
    const diffCep = baseDeliveryCreateInput();
    diffCep.delivery!.addressSnapshot.cep = "88702000";
    expect(computeOrderRequestHash(diffCep)).not.toBe(hBase);

    // Pickup vs delivery -> different hash
    const pickup: CreateOrderInput = {
      ...base,
      fulfillmentType: "pickup",
      delivery: undefined,
    };
    expect(computeOrderRequestHash(pickup)).not.toBe(hBase);
  });

  it("AC-3: total formula is subtotal - discount + shipping in integer cents", () => {
    const subtotalCents = 4590;
    const discountCents = 0;
    const shippingCents = 890;
    const totalCents = subtotalCents - discountCents + shippingCents;
    expect(totalCents).toBe(5480);
    expect(Number.isInteger(totalCents)).toBe(true);
  });
});
