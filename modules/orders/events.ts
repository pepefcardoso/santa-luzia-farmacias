import "server-only";
import { emitDomainEvent } from "@/lib/db/audit";
import type { DbExecutor } from "@/lib/db/types";
import type {
  FiscalStatus,
  FulfillmentType,
  OrderReasonCode,
  OrderStatus,
  PaymentMode,
} from "./dto";

/**
 * Typed, PII-free domain events for orders (docs/design/order-lifecycle.md, F3a-01 AC-24).
 * Never include customer name, email, phone, address, or free-text notes in any event payload.
 */
export type OrderDomainEvent =
  | {
      type: "order.created";
      orderId: string;
      payload: {
        unitId: string;
        fulfillmentType: FulfillmentType;
        paymentMode: PaymentMode;
        totalCents: number;
        itemCount: number;
      };
    }
  | {
      type: "order.confirmed";
      orderId: string;
      payload: {
        unitId: string;
        toStatus: OrderStatus;
        totalCents: number;
        expiresAt: string;
      };
    }
  | {
      type: "order.rejected";
      orderId: string;
      payload: {
        unitId: string;
        reasonCode: OrderReasonCode;
      };
    }
  | {
      type: "order.revised";
      orderId: string;
      payload: {
        unitId: string;
        revision: number;
        reasonCode: OrderReasonCode;
        totalBeforeCents: number;
        totalAfterCents: number;
        refundDeltaCents: number;
      };
    }
  | {
      type: "order.paid";
      orderId: string;
      payload: {
        unitId: string;
        totalCents: number;
      };
    }
  | {
      type: "order.status_changed";
      orderId: string;
      payload: {
        unitId: string;
        fromStatus: OrderStatus;
        toStatus: OrderStatus;
        hasShortfall?: boolean;
      };
    }
  | {
      type: "order.cancelled";
      orderId: string;
      payload: {
        unitId: string;
        fromStatus: OrderStatus;
        reasonCode: OrderReasonCode;
        returnStock: boolean;
      };
    }
  | {
      type: "order.refunded";
      orderId: string;
      payload: {
        unitId: string;
        refundedCents: number;
        totalCents: number;
      };
    }
  | {
      type: "order.expired";
      orderId: string;
      payload: {
        unitId: string;
        fromStatus: OrderStatus;
      };
    }
  | {
      type: "order.sla_warned";
      orderId: string;
      payload: {
        unitId: string;
        businessMinutes: number;
        alertMinutes: number;
      };
    }
  | {
      type: "order.sla_breached";
      orderId: string;
      payload: {
        unitId: string;
        businessMinutes: number;
        slaMinutes: number;
      };
    }
  | {
      type: "order.pickup_hold_alerted";
      orderId: string;
      payload: {
        unitId: string;
        pickupHoldHours: number;
      };
    }
  | {
      type: "order.fiscal_updated";
      orderId: string;
      payload: {
        unitId: string;
        fromFiscalStatus: FiscalStatus;
        toFiscalStatus: FiscalStatus;
        hasSaleNumber: boolean;
        hasInvoiceNumber: boolean;
        hasInvoiceKey: boolean;
        reverted: boolean;
      };
    }
  | {
      type: "order.delivery_attempt_failed";
      orderId: string;
      payload: {
        unitId: string;
        attemptCount: number;
      };
    }
  | {
      type: "order.rescheduled";
      orderId: string;
      payload: {
        unitId: string;
        fromSlotStart: string | null;
        fromSlotEnd: string | null;
        toSlotStart: string;
        toSlotEnd: string;
      };
    };

export async function emitOrderEvent(
  exec: DbExecutor,
  event: OrderDomainEvent,
): Promise<void> {
  await emitDomainEvent(exec, {
    type: event.type,
    aggregateType: "order",
    aggregateId: event.orderId,
    payload: event.payload,
  });
}
