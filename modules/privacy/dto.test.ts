import { describe, expect, it } from "vitest";
import { privacyExportPayloadSchema } from "./dto";

const VALID_REQUEST_ID = "11111111-1111-4111-8111-111111111111";

describe("F3a-07 AC-3: LGPD export payload Zod schema", () => {
  it("accepts a complete customer export payload", () => {
    const parsed = privacyExportPayloadSchema.safeParse({
      schemaVersion: "1.0",
      exportedAt: "2026-12-04T12:00:00.000Z",
      requestId: VALID_REQUEST_ID,
      subjectType: "customer",
      account: {
        id: "cust-1",
        name: "Maria Silva",
        email: "maria@example.test",
        phone: "48999991234",
        emailVerified: true,
        createdAt: "2026-12-01T10:00:00.000Z",
        anonymizedAt: null,
      },
      addresses: [
        {
          id: "addr-1",
          label: "Casa",
          cep: "88701-000",
          street: "Rua Teste",
          number: "100",
          complement: null,
          neighborhood: "Centro",
          city: "Tubarão",
          reference: null,
          isDefault: true,
          createdAt: "2026-12-01T10:05:00.000Z",
        },
      ],
      consents: [
        {
          id: "consent-1",
          subjectType: "customer",
          purpose: "privacy",
          granted: true,
          documentVersion: "1.0",
          createdAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      orders: [
        {
          id: "ord-1",
          number: "SL-000001",
          status: "COMPLETED",
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contactName: "Maria Silva",
          contactEmail: "maria@example.test",
          contactPhone: "48999991234",
          customerNote: null,
          deliveryAddress: null,
          subtotalCents: 2990,
          discountCents: 0,
          shippingCents: 0,
          totalCents: 2990,
          refundedCents: 0,
          createdAt: "2026-12-02T14:00:00.000Z",
          items: [
            {
              id: "item-1",
              nameSnapshot: "Shampoo Neutro 200ml",
              eanSnapshot: "7891234567890",
              unitPriceCents: 2990,
              originalQuantity: 1,
              quantity: 1,
              lineTotalCents: 2990,
              unavailableReason: null,
            },
          ],
        },
      ],
    });

    expect(parsed.success).toBe(true);
  });

  it("accepts a guest export payload with account: null and empty addresses", () => {
    const parsed = privacyExportPayloadSchema.safeParse({
      schemaVersion: "1.0",
      exportedAt: "2026-12-04T12:00:00.000Z",
      requestId: VALID_REQUEST_ID,
      subjectType: "guest",
      account: null,
      addresses: [],
      consents: [],
      orders: [],
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects sensitive or unexpected fields in account and order objects", () => {
    const withPassword = privacyExportPayloadSchema.safeParse({
      schemaVersion: "1.0",
      exportedAt: "2026-12-04T12:00:00.000Z",
      requestId: VALID_REQUEST_ID,
      subjectType: "customer",
      account: {
        id: "cust-1",
        name: "Maria",
        email: "maria@example.test",
        phone: null,
        emailVerified: true,
        createdAt: "2026-12-01T10:00:00.000Z",
        anonymizedAt: null,
        password: "hashed-password",
      },
      addresses: [],
      consents: [],
      orders: [],
    });
    expect(withPassword.success).toBe(false);

    const withInvoiceCpf = privacyExportPayloadSchema.safeParse({
      schemaVersion: "1.0",
      exportedAt: "2026-12-04T12:00:00.000Z",
      requestId: VALID_REQUEST_ID,
      subjectType: "guest",
      account: null,
      addresses: [],
      consents: [],
      orders: [
        {
          id: "ord-1",
          number: "SL-000001",
          status: "COMPLETED",
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contactName: "Guest",
          contactEmail: "guest@example.test",
          contactPhone: "48999990000",
          customerNote: null,
          deliveryAddress: null,
          subtotalCents: 1000,
          discountCents: 0,
          shippingCents: 0,
          totalCents: 1000,
          refundedCents: 0,
          createdAt: "2026-12-02T14:00:00.000Z",
          invoiceCpfEnc: "v1:secret",
          items: [],
        },
      ],
    });
    expect(withInvoiceCpf.success).toBe(false);
  });
});
