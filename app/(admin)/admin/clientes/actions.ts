"use server";

import { withStaffAction } from "@/modules/identity/commands";
import { adminCustomerSearchSchema } from "@/modules/orders/dto";
import { listAdminCustomers } from "@/modules/orders/queries";

export const searchAdminCustomersAction = withStaffAction(
  "customer.list_view",
  adminCustomerSearchSchema,
  async ({ actor, input }) => listAdminCustomers(actor, input),
  {
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
