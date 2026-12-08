import { describe, expect, it } from "vitest";
import type { PaymentStatus } from "./schema";
import {
  assertValidPaymentTransition,
  canTransitionPayment,
  InvalidPaymentTransitionError,
  isTerminalPaymentStatus,
  nextPaymentStatuses,
  PAYMENT_STATUSES,
  PAYMENT_TRANSITIONS,
  TERMINAL_PAYMENT_STATUSES,
} from "./state-machine";

describe("F3b-01 AC-2: payment state machine exhaustive matrix", () => {
  const EXPECTED_ALLOWED: Readonly<
    Record<PaymentStatus, readonly PaymentStatus[]>
  > = {
    PENDING: ["IN_REVIEW", "PAID", "FAILED", "EXPIRED", "CANCELLED"],
    IN_REVIEW: ["PAID", "FAILED"],
    PAID: ["PARTIALLY_REFUNDED", "REFUNDED"],
    PARTIALLY_REFUNDED: ["REFUNDED"],
    FAILED: [],
    EXPIRED: [],
    CANCELLED: [],
    REFUNDED: [],
  };

  it("AC-2: validates every (from x to) pair in the 8x8 state matrix", () => {
    expect(PAYMENT_STATUSES).toHaveLength(8);

    for (const from of PAYMENT_STATUSES) {
      const allowed = EXPECTED_ALLOWED[from];
      expect(nextPaymentStatuses(from)).toEqual(allowed);
      expect(PAYMENT_TRANSITIONS[from]).toEqual(allowed);

      for (const to of PAYMENT_STATUSES) {
        const shouldAllow = allowed.includes(to);
        expect(
          canTransitionPayment(from, to),
          `Expected ${from} -> ${to} to be ${shouldAllow}`,
        ).toBe(shouldAllow);

        if (shouldAllow) {
          expect(() => assertValidPaymentTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertValidPaymentTransition(from, to)).toThrow(
            InvalidPaymentTransitionError,
          );
        }
      }
    }
  });

  it("AC-2: terminal states (FAILED, EXPIRED, CANCELLED, REFUNDED) are immutable", () => {
    const terminals: PaymentStatus[] = [
      "FAILED",
      "EXPIRED",
      "CANCELLED",
      "REFUNDED",
    ];
    expect(Array.from(TERMINAL_PAYMENT_STATUSES).sort()).toEqual(
      [...terminals].sort(),
    );

    for (const status of PAYMENT_STATUSES) {
      expect(isTerminalPaymentStatus(status)).toBe(terminals.includes(status));
    }

    for (const terminal of terminals) {
      for (const target of PAYMENT_STATUSES) {
        expect(canTransitionPayment(terminal, target)).toBe(false);
        expect(() => assertValidPaymentTransition(terminal, target)).toThrow(
          InvalidPaymentTransitionError,
        );
      }
    }
  });
});
