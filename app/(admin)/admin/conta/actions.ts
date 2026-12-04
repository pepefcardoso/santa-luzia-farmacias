"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  changeOwnStaffPassword,
  regenerateOwnBackupCodes,
  revokeOtherOwnStaffSessions,
  setActiveAdminUnit,
  withStaffAction,
} from "@/modules/identity/commands";
import {
  changeOwnStaffPasswordSchema,
  regenerateBackupCodesSchema,
  selectAdminUnitSchema,
} from "@/modules/identity/dto";

const emptySchema = z.object({});

export const selectUnitAction = withStaffAction(
  "catalog.view_public",
  selectAdminUnitSchema,
  async ({ actor, input }) => {
    const result = await setActiveAdminUnit(actor, input);
    if (isOk(result)) {
      revalidatePath("/admin", "layout");
    }
    return result;
  },
  { audit: false },
);

export const changeOwnPasswordAction = withStaffAction(
  "catalog.view_public",
  changeOwnStaffPasswordSchema,
  async ({ actor, input }) => changeOwnStaffPassword(actor, input),
  { audit: false },
);

export const regenerateBackupCodesAction = withStaffAction(
  "catalog.view_public",
  regenerateBackupCodesSchema,
  async ({ actor, input }) => regenerateOwnBackupCodes(actor, input),
  { audit: false },
);

export const revokeOtherSessionsAction = withStaffAction(
  "catalog.view_public",
  emptySchema,
  async ({ actor }) => revokeOtherOwnStaffSessions(actor),
  { audit: false },
);
