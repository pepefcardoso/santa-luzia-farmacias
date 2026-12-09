import { describe, expect, it } from "vitest";
import {
  buildDeliveryWhatsAppLink,
  buildGoogleMapsSearchUrl,
  DELIVERY_NOTE_MAX_LENGTH,
  formatDistancePt,
  formatFullDeliveryAddress,
  isReschedulableDeliveryStatus,
  optionalDeliveryNoteSchema,
  requiredDeliveryAttemptNoteSchema,
} from "./delivery-ops";

describe("F3d-04: delivery operations helpers & validation (unit)", () => {
  it("AC-3 / Decision b & d: validates dispatch and failed-attempt notes (trim, max 100, no control chars)", () => {
    expect(optionalDeliveryNoteSchema.parse("  Motoboy Carlos  ")).toBe(
      "Motoboy Carlos",
    );
    expect(optionalDeliveryNoteSchema.parse("   ")).toBeUndefined();
    expect(
      optionalDeliveryNoteSchema.safeParse("a".repeat(DELIVERY_NOTE_MAX_LENGTH))
        .success,
    ).toBe(true);
    expect(
      optionalDeliveryNoteSchema.safeParse(
        "a".repeat(DELIVERY_NOTE_MAX_LENGTH + 1),
      ).success,
    ).toBe(false);
    expect(
      optionalDeliveryNoteSchema.safeParse("Linha 1\nLinha 2").success,
    ).toBe(false);
    expect(
      optionalDeliveryNoteSchema.safeParse("Tab\tproibido").success,
    ).toBe(false);

    expect(
      requiredDeliveryAttemptNoteSchema.parse("  Cliente ausente  "),
    ).toBe("Cliente ausente");
    expect(requiredDeliveryAttemptNoteSchema.safeParse("   ").success).toBe(
      false,
    );
    expect(
      requiredDeliveryAttemptNoteSchema.safeParse("x\r\ny").success,
    ).toBe(false);
    expect(
      requiredDeliveryAttemptNoteSchema.safeParse(
        "x".repeat(DELIVERY_NOTE_MAX_LENGTH + 1),
      ).success,
    ).toBe(false);
  });

  it("AC-2: isReschedulableDeliveryStatus allows only pre-dispatch active statuses", () => {
    expect(isReschedulableDeliveryStatus("PENDING_CONFIRMATION")).toBe(true);
    expect(isReschedulableDeliveryStatus("AWAITING_PAYMENT")).toBe(true);
    expect(isReschedulableDeliveryStatus("PAID")).toBe(true);
    expect(isReschedulableDeliveryStatus("PREPARING")).toBe(true);

    expect(isReschedulableDeliveryStatus("OUT_FOR_DELIVERY")).toBe(false);
    expect(isReschedulableDeliveryStatus("READY")).toBe(false);
    expect(isReschedulableDeliveryStatus("COMPLETED")).toBe(false);
    expect(isReschedulableDeliveryStatus("CANCELLED")).toBe(false);
    expect(isReschedulableDeliveryStatus("EXPIRED")).toBe(false);
    expect(isReschedulableDeliveryStatus("REJECTED")).toBe(false);
    expect(isReschedulableDeliveryStatus("REFUNDED")).toBe(false);
  });

  it("AC-5: builds properly encoded Google Maps search URL and product-free WhatsApp link", () => {
    const address = {
      v: 1 as const,
      cep: "88701000",
      street: "Av. Marcolino Martins Cabral",
      number: "123",
      complement: "Apto 402",
      neighborhood: "Centro",
      city: "Tubarão",
      state: "SC",
      ibgeCode: "4218707",
      reference: "Em frente à praça",
    };

    const formatted = formatFullDeliveryAddress(address);
    expect(formatted).not.toBeNull();
    expect(formatted?.line1).toBe("Av. Marcolino Martins Cabral, 123 (Apto 402)");
    expect(formatted?.line2).toBe("Centro — Tubarão/SC — CEP 88701-000");
    expect(formatted?.reference).toBe("Em frente à praça");

    const mapsUrl = buildGoogleMapsSearchUrl(address);
    expect(mapsUrl).toBe(
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(formatted!.singleLine)}`,
    );

    const waUrl = buildDeliveryWhatsAppLink("(48) 99999-1234", "SL-000123");
    expect(waUrl).toMatch(/^https:\/\/wa\.me\/5548999991234\?text=/);
    const decodedText = decodeURIComponent(waUrl!.split("?text=")[1]!);
    expect(decodedText).toContain("SL-000123");
    expect(decodedText).not.toContain("Shampoo");
    expect(buildDeliveryWhatsAppLink("123", "SL-000123")).toBeNull();
  });

  it("formats distance in meters and kilometers in PT-BR", () => {
    expect(formatDistancePt(850)).toBe("850 m");
    expect(formatDistancePt(2450)).toBe("2,5 km");
    expect(formatDistancePt(null)).toBeNull();
  });
});
