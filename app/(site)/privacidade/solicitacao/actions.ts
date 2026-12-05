"use server";

import { err, isOk, ok } from "@/lib/result";
import {
  hashRateLimitKeyPart,
  withPublicAction,
} from "@/modules/identity/commands";
import {
  confirmPublicPrivacyRequest,
  submitPublicPrivacyRequest,
} from "@/modules/privacy/commands";
import {
  confirmPublicPrivacyRequestSchema,
  publicPrivacyRequestSchema,
} from "@/modules/privacy/dto";

export const submitPublicPrivacyRequestAction = withPublicAction(
  publicPrivacyRequestSchema,
  async ({ input }) => {
    const res = await submitPublicPrivacyRequest(input);
    if (isOk(res)) {
      return ok({ message: res.value.message });
    }
    return err({ code: res.error.code, message: res.error.message });
  },
  {
    rateLimit: {
      key: ({ input, clientIp }) =>
        `pub_privacy:${clientIp}:${hashRateLimitKeyPart(input.email)}`,
      limit: 5,
      windowSeconds: 3600,
    },
  },
);

export const confirmPublicPrivacyRequestAction = withPublicAction(
  confirmPublicPrivacyRequestSchema,
  async ({ input }) => {
    const res = await confirmPublicPrivacyRequest(input);
    if (isOk(res)) {
      return ok({ message: res.value.message });
    }
    return err({ code: res.error.code, message: res.error.message });
  },
  {
    rateLimit: {
      key: ({ clientIp }) => `pub_privacy_confirm:${clientIp}`,
      limit: 10,
      windowSeconds: 900,
    },
  },
);
