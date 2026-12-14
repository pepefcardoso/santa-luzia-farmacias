import { describe, expect, it } from "vitest";
import { ALL_ORDER_STATUSES } from "./state-machine";
import {
  ADMIN_ORDER_TABS,
  ADMIN_TAB_STATUSES,
  computeOrderSlaStatus,
  extractCustomerFirstName,
  getAdminTabForStatus,
  parseOrderSoundPreference,
  serializeOrderSoundPreference,
} from "./admin-helpers";

describe("F3a-04 admin-helpers: status group mapping", () => {
  it("maps every OrderStatus exhaustively to exactly one admin tab", () => {
    const covered = new Set<string>();
    for (const tab of ADMIN_ORDER_TABS) {
      for (const status of ADMIN_TAB_STATUSES[tab]) {
        expect(covered.has(status)).toBe(false);
        covered.add(status);
      }
    }
    expect(covered.size).toBe(ALL_ORDER_STATUSES.length);
    for (const status of ALL_ORDER_STATUSES) {
      expect(covered.has(status)).toBe(true);
    }
  });

  it("routes each status to the expected tab", () => {
    expect(getAdminTabForStatus("PENDING_CONFIRMATION")).toBe("pending");
    expect(getAdminTabForStatus("AWAITING_PAYMENT")).toBe("awaiting_payment");
    expect(getAdminTabForStatus("CONFIRMED_PAY_AT_STORE")).toBe("preparing");
    expect(getAdminTabForStatus("PAID")).toBe("preparing");
    expect(getAdminTabForStatus("PREPARING")).toBe("preparing");
    expect(getAdminTabForStatus("READY")).toBe("ready");
    expect(getAdminTabForStatus("OUT_FOR_DELIVERY")).toBe("ready");
    expect(getAdminTabForStatus("COMPLETED")).toBe("completed");
    expect(getAdminTabForStatus("REJECTED")).toBe("cancelled");
    expect(getAdminTabForStatus("EXPIRED")).toBe("cancelled");
    expect(getAdminTabForStatus("CANCELLED")).toBe("cancelled");
    expect(getAdminTabForStatus("REFUNDED")).toBe("cancelled");
  });
});

describe("F3a-04 AC-5: SLA badge computation", () => {
  it("marks PENDING_CONFIRMATION as ok, warning, or breached against slaMinutes", () => {
    expect(computeOrderSlaStatus(10, 30, "PENDING_CONFIRMATION").level).toBe(
      "ok",
    );
    expect(computeOrderSlaStatus(21, 30, "PENDING_CONFIRMATION").level).toBe(
      "warning",
    );
    expect(computeOrderSlaStatus(29, 30, "PENDING_CONFIRMATION").level).toBe(
      "warning",
    );
    expect(computeOrderSlaStatus(30, 30, "PENDING_CONFIRMATION").level).toBe(
      "breached",
    );
  });

  it("WS3: respects explicit 30/60 business min warning/escalation thresholds for pending-time badge", () => {
    expect(computeOrderSlaStatus(29, 60, "PENDING_CONFIRMATION", 30).level).toBe(
      "ok",
    );
    expect(computeOrderSlaStatus(30, 60, "PENDING_CONFIRMATION", 30).level).toBe(
      "warning",
    );
    expect(computeOrderSlaStatus(59, 60, "PENDING_CONFIRMATION", 30).level).toBe(
      "warning",
    );
    expect(computeOrderSlaStatus(60, 60, "PENDING_CONFIRMATION", 30).level).toBe(
      "breached",
    );
  });

  it("marks non-pending orders as level none while preserving elapsed business minutes", () => {
    const res = computeOrderSlaStatus(45, 30, "PREPARING");
    expect(res.level).toBe("none");
    expect(res.businessMinutes).toBe(45);
  });
});

describe("F3a-04 sound preference Zod validation", () => {
  it("parses valid serialized preferences and defaults to false on invalid/corrupt values", () => {
    expect(parseOrderSoundPreference(null)).toBe(false);
    expect(parseOrderSoundPreference("")).toBe(false);
    expect(parseOrderSoundPreference("not-json")).toBe(false);
    expect(parseOrderSoundPreference('{"enabled":"yes"}')).toBe(false);
    expect(parseOrderSoundPreference('{"enabled":true,"extra":1}')).toBe(false);
    expect(parseOrderSoundPreference(serializeOrderSoundPreference(false))).toBe(
      false,
    );
    expect(parseOrderSoundPreference(serializeOrderSoundPreference(true))).toBe(
      true,
    );
  });
});

describe("F3a-04 AC-10: customer first name extraction", () => {
  it("returns only the first name token", () => {
    expect(extractCustomerFirstName("Maria Silva Oliveira")).toBe("Maria");
    expect(extractCustomerFirstName("  João  ")).toBe("João");
    expect(extractCustomerFirstName("")).toBe("Cliente");
  });
});
