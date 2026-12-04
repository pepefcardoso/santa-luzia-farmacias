"use server";

import { revalidatePath } from "next/cache";
import { isOk } from "@/lib/result";
import {
  createCustomerAddress,
  deleteCustomerAddress,
  updateCustomerAddress,
  withCustomerAction,
} from "@/modules/identity/commands";
import {
  customerAddressCreateSchema,
  customerAddressIdSchema,
  customerAddressUpdateSchema,
} from "@/modules/identity/dto";

export const createAddressAction = withCustomerAction(
  customerAddressCreateSchema,
  async ({ actor, input }) => {
    const res = await createCustomerAddress(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/enderecos");
    }
    return res;
  },
);

export const updateAddressAction = withCustomerAction(
  customerAddressUpdateSchema,
  async ({ actor, input }) => {
    const res = await updateCustomerAddress(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/enderecos");
    }
    return res;
  },
);

export const deleteAddressAction = withCustomerAction(
  customerAddressIdSchema,
  async ({ actor, input }) => {
    const res = await deleteCustomerAddress(actor, input);
    if (isOk(res)) {
      revalidatePath("/conta/enderecos");
    }
    return res;
  },
);
