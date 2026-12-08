"use server";

import { isOk, ok, err } from "@/lib/result";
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
