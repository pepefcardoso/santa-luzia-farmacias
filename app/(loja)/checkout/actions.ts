"use server";

import { isOk, ok, err } from "@/lib/result";
import {
  availableDeliverySlotsInputSchema,
  quoteDeliveryInputSchema,
} from "@/modules/fulfillment/dto";
import {
  getAvailableDeliverySlots,
  quoteDelivery,
} from "@/modules/fulfillment/queries";
import { withPublicAction } from "@/modules/identity/commands";
import { placeOrder } from "@/modules/orders/commands";
import {
  placeOrderInputSchema,
  quoteCartInputSchema,
} from "@/modules/orders/dto";
import { quoteCart } from "@/modules/orders/queries";

export const quoteCartAction = withPublicAction(
  quoteCartInputSchema,
  async ({ input }) => {
    const res = await quoteCart(input);
    if (isOk(res)) {
      return ok(res.value);
    }
    return err({
      code: res.error.code,
      message: res.error.message,
    });
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `quote_cart:${clientIp}`,
      limit: 60,
      windowSeconds: 60,
    },
  },
);

export const quoteDeliveryAction = withPublicAction(
  quoteDeliveryInputSchema,
  async ({ input }) => {
    const result = await quoteDelivery(input);
    return ok(result);
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `quote_delivery:${clientIp}`,
      limit: 20,
      windowSeconds: 600,
    },
  },
);

export const getDeliverySlotsAction = withPublicAction(
  availableDeliverySlotsInputSchema,
  async ({ input }) => {
    const result = await getAvailableDeliverySlots(input.unitId);
    return ok({
      deliveryEnabled: result.deliveryEnabled,
      slots: result.slots.map((s) => ({
        date: s.date,
        starts: s.starts,
        ends: s.ends,
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
        capacity: s.capacity,
        bookedCount: s.bookedCount,
        remainingCapacity: s.remainingCapacity,
      })),
    });
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `delivery_slots:${clientIp}`,
      limit: 60,
      windowSeconds: 60,
    },
  },
);

export const placeOrderAction = withPublicAction(
  placeOrderInputSchema,
  async ({ input }) => {
    const res = await placeOrder(input);
    if (isOk(res)) {
      return ok(res.value);
    }
    return err({
      code: res.error.code === "RateLimited" ? "RATE_LIMITED" : res.error.code,
      message: res.error.message,
      retryAfterSeconds: res.error.retryAfterSeconds,
    });
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `checkout_ip:${clientIp}`,
      limit: 5,
      windowSeconds: 600,
    },
  },
);
