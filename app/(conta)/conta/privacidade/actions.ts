"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { eraseCustomerAccount } from "@/app/_composition/privacy";
import { isOk } from "@/lib/result";
import { withCustomerAction } from "@/modules/identity/commands";
import {
  submitPrivacyRequest,
  updateMarketingConsent,
} from "@/modules/privacy/commands";
import {
  deleteCustomerAccountSchema,
  submitPrivacyRequestSchema,
} from "@/modules/privacy/dto";

const marketingFormSchema = z.object({
  granted: z.preprocess(
    (v) => v === true || v === "true" || v === "on",
    z.boolean(),
  ),
});

export const updateMarketingConsentAction = withCustomerAction(
  marketingFormSchema,
  async ({ actor, input }) => {
    const res = await updateMarketingConsent(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/privacidade");
    }
    return res;
  },
);

export const submitPrivacyRequestAction = withCustomerAction(
  submitPrivacyRequestSchema,
  async ({ actor, input }) => {
    const res = await submitPrivacyRequest(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/privacidade");
    }
    return res;
  },
);

export const deleteAccountAction = withCustomerAction(
  deleteCustomerAccountSchema,
  async ({ actor, input }) => {
    const res = await eraseCustomerAccount(actor, input);
    if (isOk(res)) {
      redirect("/conta/entrar");
    }
    return res;
  },
);
