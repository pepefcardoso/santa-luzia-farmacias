import { describe, expect, it } from "vitest";
import {
  computeDoneRefundedCents,
  computePendingRefundedCents,
  computeReconcileBackoffMs,
  computeRefundableBalanceCents,
  isPaymentDueForReconcile,
  sanitizeFailureCode,
  selectPaymentsDueForReconcile,
} from "./refund-helpers";
import {
  assertValidRefundTransition,
  canTransitionRefund,
  InvalidRefundTransitionError,
  isTerminalRefundStatus,
  nextPaymentRefundStatus,
  REFUND_STATUSES,
  REFUND_TRANSITIONS,
} from "./state-machine";

describe("F3b-05 unit: refundable balance calculation (AC-3)", () => {
  it("computes remaining balance excluding failed refunds and never goes negative", () => {
    expect(computeRefundableBalanceCents(10_000, [])).toBe(10_000);
    expect(
      computeRefundableBalanceCents(10_000, [
        { amountCents: 3_000, status: "done" },
        { amountCents: 2_000, status: "requested" },
        { amountCents: 1_500, status: "pending" },
        { amountCents: 9_000, status: "failed" },
      ]),
    ).toBe(3_500);
    expect(
      computeRefundableBalanceCents(5_000, [
        { amountCents: 6_000, status: "done" },
      ]),
    ).toBe(0);
  });

  it("separates done and pending refund totals accurately", () => {
    const items = [
      { amountCents: 1_000, status: "done" as const },
      { amountCents: 500, status: "requested" as const },
      { amountCents: 700, status: "pending" as const },
      { amountCents: 2_000, status: "failed" as const },
    ];
    expect(computeDoneRefundedCents(items)).toBe(1_000);
    expect(computePendingRefundedCents(items)).toBe(1_200);
  });
});

describe("F3b-05 unit: refund & payment refund status transitions (AC-3, AC-8)", () => {
  it("enforces exact refund transition table and terminal done immutability", () => {
    for (const from of REFUND_STATUSES) {
      const allowed = new Set(REFUND_TRANSITIONS[from]);
      for (const to of REFUND_STATUSES) {
        if (allowed.has(to)) {
          expect(canTransitionRefund(from, to)).toBe(true);
          expect(() => assertValidRefundTransition(from, to)).not.toThrow();
        } else {
          expect(canTransitionRefund(from, to)).toBe(false);
          expect(() => assertValidRefundTransition(from, to)).toThrow(
            InvalidRefundTransitionError,
          );
        }
      }
    }
    expect(isTerminalRefundStatus("done")).toBe(true);
    expect(isTerminalRefundStatus("failed")).toBe(false);
    expect(canTransitionRefund("failed", "requested")).toBe(true);
    expect(canTransitionRefund("done", "requested")).toBe(false);
  });

  it("computes next payment refund status (PAID -> PARTIALLY_REFUNDED -> REFUNDED)", () => {
    expect(nextPaymentRefundStatus(5_000, 0)).toBe("PAID");
    expect(nextPaymentRefundStatus(5_000, 1_000)).toBe("PARTIALLY_REFUNDED");
    expect(nextPaymentRefundStatus(5_000, 5_000)).toBe("REFUNDED");
    expect(nextPaymentRefundStatus(5_000, 5_500)).toBe("REFUNDED");
  });
});

describe("F3b-05 unit: reconciliation selection and backoff (AC-1)", () => {
  const now = new Date("2026-12-05T12:10:00.000Z");

  it("selects only PENDING/IN_REVIEW older than 2 min respecting reconcileNextAttemptAt, oldest first", () => {
    const candidates = [
      {
        id: "too-new",
        status: "PENDING" as const,
        updatedAt: new Date("2026-12-05T12:09:00.000Z"), // 1m ago
        reconcileNextAttemptAt: null,
      },
      {
        id: "due-in-review",
        status: "IN_REVIEW" as const,
        updatedAt: new Date("2026-12-05T12:05:00.000Z"), // 5m ago
        reconcileNextAttemptAt: null,
      },
      {
        id: "due-oldest",
        status: "PENDING" as const,
        updatedAt: new Date("2026-12-05T12:01:00.000Z"), // 9m ago
        reconcileNextAttemptAt: new Date("2026-12-05T12:09:00.000Z"),
      },
      {
        id: "backed-off",
        status: "PENDING" as const,
        updatedAt: new Date("2026-12-05T12:00:00.000Z"),
        reconcileNextAttemptAt: new Date("2026-12-05T12:15:00.000Z"),
      },
      {
        id: "already-paid",
        status: "PAID" as const,
        updatedAt: new Date("2026-12-05T12:00:00.000Z"),
        reconcileNextAttemptAt: null,
      },
    ];

    expect(isPaymentDueForReconcile(candidates[0]!, now)).toBe(false);
    expect(isPaymentDueForReconcile(candidates[3]!, now)).toBe(false);
    expect(isPaymentDueForReconcile(candidates[4]!, now)).toBe(false);

    const selected = selectPaymentsDueForReconcile(candidates, now, {
      batchSize: 10,
    });
    expect(selected.map((c) => c.id)).toEqual(["due-oldest", "due-in-review"]);
  });

  it("applies capped exponential backoff for repeated provider failures", () => {
    expect(computeReconcileBackoffMs(1)).toBe(2 * 60_000);
    expect(computeReconcileBackoffMs(2)).toBe(4 * 60_000);
    expect(computeReconcileBackoffMs(3)).toBe(8 * 60_000);
    expect(computeReconcileBackoffMs(4)).toBe(16 * 60_000);
    expect(computeReconcileBackoffMs(5)).toBe(30 * 60_000);
    expect(computeReconcileBackoffMs(10)).toBe(30 * 60_000);
  });

  it("sanitizes failure codes without leaking PII", () => {
    expect(sanitizeFailureCode({ code: "UPSTREAM_503" })).toBe("UPSTREAM_503");
    expect(sanitizeFailureCode(new Error("user@example.com failed"))).toBe(
      "Error",
    );
  });
});
