"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { sanitizeNextPath } from "@/lib/auth-constants";
import { isErr, ok } from "@/lib/result";
import {
  hashRateLimitKeyPart,
  requestCustomerPasswordReset,
  resetCustomerPassword,
  signInCustomer,
  signOutCustomer,
  signUpCustomer,
  withCustomerAction,
  withPublicAction,
} from "@/modules/identity/commands";
import {
  customerForgotPasswordSchema,
  customerResetPasswordSchema,
  customerSignInSchema,
  customerSignUpSchema,
} from "@/modules/identity/dto";

const signInFormSchema = customerSignInSchema.extend({
  next: z.string().optional(),
});

const emptySchema = z.object({});

export const signUpAction = withPublicAction(
  customerSignUpSchema,
  async ({ input }) => signUpCustomer(input),
  {
    rateLimit: {
      key: ({ clientIp }) => `rl:cust:signup:${hashRateLimitKeyPart(clientIp)}`,
      limit: 3,
      windowSeconds: 60,
    },
  },
);

export const signInAction = withPublicAction(
  signInFormSchema,
  async ({ input }) => {
    const safeNext = sanitizeNextPath(input.next, "/conta");
    const result = await signInCustomer({
      email: input.email,
      password: input.password,
    });
    if (isErr(result)) {
      return result;
    }
    redirect(safeNext);
  },
  {
    rateLimit: {
      key: ({ input, clientIp }) =>
        `rl:cust:login:${hashRateLimitKeyPart(clientIp)}:${hashRateLimitKeyPart(input.email)}`,
      limit: 5,
      windowSeconds: 60,
    },
  },
);

export const signOutAction = withCustomerAction(emptySchema, async () => {
  await signOutCustomer();
  redirect("/conta/entrar");
});

export const forgotPasswordAction = withPublicAction(
  customerForgotPasswordSchema,
  async ({ input }) => requestCustomerPasswordReset(input),
  {
    rateLimit: {
      key: ({ input }) =>
        `rl:cust:forgot:${hashRateLimitKeyPart(input.email)}`,
      limit: 3,
      windowSeconds: 3600,
    },
  },
);

export const resetPasswordAction = withPublicAction(
  customerResetPasswordSchema,
  async ({ input }) => {
    const result = await resetCustomerPassword(input);
    if (isErr(result)) {
      return result;
    }
    return ok(result.value);
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `rl:cust:reset:${hashRateLimitKeyPart(clientIp)}`,
      limit: 5,
      windowSeconds: 3600,
    },
  },
);
