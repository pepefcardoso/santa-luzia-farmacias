import { describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import {
  emailsForTransition,
  ORDER_EMAIL_TEMPLATES,
  shouldEnqueueOrderPush,
  toWhatsAppNumber,
} from "./notifications";
import { ALL_ORDER_STATUSES, ORDER_TRANSITIONS } from "./state-machine";

describe("F3a-02 Order notifications map and WhatsApp helper (unit)", () => {
  it("F3a-02 AC-13: emailsForTransition explicitly covers every transition in ORDER_TRANSITIONS plus creation", () => {
    expect(emailsForTransition(null, "PENDING_CONFIRMATION")).toEqual([
      "order.received",
      "order.staff_new",
    ]);
    // F3d-04 AC-6: delivery dispatch triggers order.out_for_delivery
    expect(emailsForTransition("PREPARING", "OUT_FOR_DELIVERY")).toEqual([
      "order.out_for_delivery",
    ]);
    expect(ORDER_EMAIL_TEMPLATES).toContain("order.out_for_delivery");
    expect(ORDER_EMAIL_TEMPLATES).toContain("order.rescheduled");

    for (const from of ALL_ORDER_STATUSES) {
      for (const to of ORDER_TRANSITIONS[from]) {
        const templates = emailsForTransition(from, to);
        expect(Array.isArray(templates)).toBe(true);
        for (const tpl of templates) {
          expect(ORDER_EMAIL_TEMPLATES).toContain(tpl);
        }
        expect(shouldEnqueueOrderPush(from, to)).toBe(false);
      }
    }
    expect(shouldEnqueueOrderPush(null, "PENDING_CONFIRMATION")).toBe(true);
  });

  it("F3a-02 AC-14: toWhatsAppNumber formats 10-11 digit BR numbers with 55 and rejects invalid phones", () => {
    const mobile = toWhatsAppNumber("(48) 99999-1234");
    expect(isOk(mobile) && mobile.value).toBe("5548999991234");

    const landline = toWhatsAppNumber("(48) 3622-1234");
    expect(isOk(landline) && landline.value).toBe("554836221234");

    const prefixed = toWhatsAppNumber("+55 (48) 99999-1234");
    expect(isOk(prefixed) && prefixed.value).toBe("5548999991234");

    expect(isErr(toWhatsAppNumber("12345"))).toBe(true);
    expect(isErr(toWhatsAppNumber("abc"))).toBe(true);
    expect(isErr(toWhatsAppNumber("123456789012345"))).toBe(true);
  });
});
