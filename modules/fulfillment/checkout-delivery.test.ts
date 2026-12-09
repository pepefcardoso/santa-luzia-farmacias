import { describe, expect, it } from "vitest";
import {
  deliveryAddressSnapshotSchema,
  formatDeliverySlotLabel,
  isDeliveryOptionAvailable,
  maskDeliveryAddress,
} from "./address";
import { deriveSlotLockKeys } from "./slot-lock";

describe("F3d-03 unit: slot lock keys, address snapshot, masking, and eligibility", () => {
  describe("F3d-03 AC-1: deriveSlotLockKeys", () => {
    it("is deterministic and produces valid signed 32-bit integer pairs", () => {
      const unitId = "11111111-1111-4111-8111-111111111111";
      const k1 = deriveSlotLockKeys(unitId, "2026-12-10", "14:00", "16:00");
      const k2 = deriveSlotLockKeys(unitId, "2026-12-10", "14:00:00", "16:00:00");

      expect(k1).toEqual(k2);
      expect(Number.isInteger(k1[0])).toBe(true);
      expect(Number.isInteger(k1[1])).toBe(true);
      expect(k1[0]).toBeGreaterThanOrEqual(-2_147_483_648);
      expect(k1[0]).toBeLessThanOrEqual(2_147_483_647);
      expect(k1[1]).toBeGreaterThanOrEqual(-2_147_483_648);
      expect(k1[1]).toBeLessThanOrEqual(2_147_483_647);
    });

    it("produces distinct keys across different units, dates, and time windows", () => {
      const u1 = "11111111-1111-4111-8111-111111111111";
      const u2 = "22222222-2222-4222-8222-222222222222";

      const tuples = [
        deriveSlotLockKeys(u1, "2026-12-10", "14:00", "16:00"),
        deriveSlotLockKeys(u2, "2026-12-10", "14:00", "16:00"),
        deriveSlotLockKeys(u1, "2026-12-11", "14:00", "16:00"),
        deriveSlotLockKeys(u1, "2026-12-10", "16:00", "18:00"),
        deriveSlotLockKeys(u1, "2026-12-10", "14:00", "15:00"),
      ].map(([a, b]) => `${a}:${b}`);

      expect(new Set(tuples).size).toBe(tuples.length);
    });
  });

  describe("F3d-03 AC-6: deliveryAddressSnapshotSchema (versioned v1)", () => {
    it("accepts a valid v1 delivery address snapshot", () => {
      const parsed = deliveryAddressSnapshotSchema.safeParse({
        v: 1,
        cep: "88701000",
        street: "Avenida Marcolino Martins Cabral",
        number: "1234",
        complement: "Apto 302",
        neighborhood: "Centro",
        city: "Tubarão",
        state: "SC",
        ibgeCode: "4218707",
        reference: "Ao lado da praça",
      });
      expect(parsed.success).toBe(true);
    });

    it("rejects invalid CEP, unknown version, or extra client-tampered keys", () => {
      expect(
        deliveryAddressSnapshotSchema.safeParse({
          v: 2,
          cep: "88701000",
          street: "Rua A",
          number: "10",
          complement: null,
          neighborhood: "Centro",
          city: "Tubarão",
          state: "SC",
          ibgeCode: "4218707",
          reference: null,
        }).success,
      ).toBe(false);

      expect(
        deliveryAddressSnapshotSchema.safeParse({
          v: 1,
          cep: "88701-000", // not 8 digits
          street: "Rua A",
          number: "10",
          complement: null,
          neighborhood: "Centro",
          city: "Tubarão",
          state: "SC",
          ibgeCode: "4218707",
          reference: null,
        }).success,
      ).toBe(false);

      expect(
        deliveryAddressSnapshotSchema.safeParse({
          v: 1,
          cep: "88701000",
          street: "Rua A",
          number: "10",
          complement: null,
          neighborhood: "Centro",
          city: "Tubarão",
          state: "SC",
          ibgeCode: "4218707",
          reference: null,
          shippingCents: 0, // disallowed extra key
        }).success,
      ).toBe(false);
    });
  });

  describe("F3d-03 Decision h: maskDeliveryAddress", () => {
    it("shows only street, neighborhood, and city/state while hiding number, complement, CEP, and reference", () => {
      const masked = maskDeliveryAddress({
        v: 1,
        cep: "88701000",
        street: "Rua das Palmeiras",
        number: "456",
        complement: "Bloco B Apto 12",
        neighborhood: "Vila Moema",
        city: "Tubarão",
        state: "SC",
        ibgeCode: "4218707",
        reference: "Portão azul",
      });

      expect(masked).toBe("Rua das Palmeiras — Vila Moema, Tubarão/SC");
      expect(masked).not.toContain("456");
      expect(masked).not.toContain("Bloco B");
      expect(masked).not.toContain("88701");
      expect(masked).not.toContain("Portão azul");
    });

    it("handles partial or null address inputs gracefully", () => {
      expect(maskDeliveryAddress(null)).toBeNull();
      expect(maskDeliveryAddress(undefined)).toBeNull();
      expect(
        maskDeliveryAddress({
          street: "Rua Central",
          neighborhood: "",
          city: "Tubarão",
          state: "SC",
        }),
      ).toBe("Rua Central, Tubarão/SC");
      expect(
        maskDeliveryAddress({
          neighborhood: "Oficinas",
          city: "Tubarão",
          state: "SC",
        }),
      ).toBe("Oficinas, Tubarão/SC");
    });
  });

  describe("F3d-03: formatDeliverySlotLabel", () => {
    it("formats UTC timestamps in America/Sao_Paulo", () => {
      const label = formatDeliverySlotLabel(
        "2026-12-10T17:00:00.000Z", // 14:00 BRT
        "2026-12-10T19:00:00.000Z", // 16:00 BRT
      );
      expect(label).toBe("10/12/2026, 14:00–16:00");
    });
  });

  describe("F3d-03 AC-4 & AC-5: isDeliveryOptionAvailable", () => {
    it("requires deliveryEnabled, unit coordinates, and at least one online payment method", () => {
      expect(
        isDeliveryOptionAvailable({
          deliveryEnabled: true,
          hasUnitCoordinates: true,
          onlinePaymentAvailable: true,
        }),
      ).toBe(true);

      expect(
        isDeliveryOptionAvailable({
          deliveryEnabled: false,
          hasUnitCoordinates: true,
          onlinePaymentAvailable: true,
        }),
      ).toBe(false);

      expect(
        isDeliveryOptionAvailable({
          deliveryEnabled: true,
          hasUnitCoordinates: false,
          onlinePaymentAvailable: true,
        }),
      ).toBe(false);

      expect(
        isDeliveryOptionAvailable({
          deliveryEnabled: true,
          hasUnitCoordinates: true,
          onlinePaymentAvailable: false,
        }),
      ).toBe(false);
    });
  });
});
