"use server";

import { revalidatePath } from "next/cache";
import { isOk } from "@/lib/result";
import {
  changeCustomerPassword,
  revokeCustomerSessionById,
  updateCustomerProfile,
  withCustomerAction,
} from "@/modules/identity/commands";
import {
  customerChangePasswordSchema,
  customerProfileUpdateSchema,
  customerSessionIdSchema,
} from "@/modules/identity/dto";

export const updateProfileAction = withCustomerAction(
  customerProfileUpdateSchema,
  async ({ actor, input }) => {
    const res = await updateCustomerProfile(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/perfil");
      revalidatePath("/conta");
    }
    return res;
  },
);

export const changeCustomerPasswordAction = withCustomerAction(
  customerChangePasswordSchema,
  async ({ actor, input }) => changeCustomerPassword(actor, input),
);

export const revokeCustomerSessionAction = withCustomerAction(
  customerSessionIdSchema,
  async ({ actor, input }) => {
    const res = await revokeCustomerSessionById(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/perfil");
    }
    return res;
  },
);
