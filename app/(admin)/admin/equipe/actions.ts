"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  createStaffInvitation,
  deactivateStaffUser,
  reactivateStaffUser,
  resendStaffInvitation,
  revokeStaffInvitation,
  revokeStaffSessions,
  updateStaffRoleAndUnits,
  withStaffAction,
} from "@/modules/identity/commands";
import {
  invitationIdSchema,
  STAFF_ROLES,
  staffIdSchema,
} from "@/modules/identity/dto";

const inviteFormSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido.")),
  role: z.enum(STAFF_ROLES),
  unitIdsCsv: z.string().optional().default(""),
});

const updateRoleUnitsFormSchema = z.object({
  staffId: z.string().min(1),
  role: z.enum(STAFF_ROLES),
  unitIdsCsv: z.string().optional().default(""),
});

function parseUnitIdsCsv(csv: string): string[] {
  return csv
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const inviteStaffAction = withStaffAction(
  "staff.manage",
  inviteFormSchema,
  async ({ actor, input }) => {
    const result = await createStaffInvitation(actor, {
      email: input.email,
      role: input.role,
      unitIds: parseUnitIdsCsv(input.unitIdsCsv),
    });
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_invitation", audit: false },
);

export const resendInviteAction = withStaffAction(
  "staff.manage",
  invitationIdSchema,
  async ({ actor, input }) => {
    const result = await resendStaffInvitation(actor, input.invitationId);
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_invitation", audit: false },
);

export const revokeInviteAction = withStaffAction(
  "staff.manage",
  invitationIdSchema,
  async ({ actor, input }) => {
    const result = await revokeStaffInvitation(actor, input.invitationId);
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_invitation", audit: false },
);

export const updateStaffAction = withStaffAction(
  "staff.manage",
  updateRoleUnitsFormSchema,
  async ({ actor, input }) => {
    const result = await updateStaffRoleAndUnits(actor, {
      staffId: input.staffId,
      role: input.role,
      unitIds: parseUnitIdsCsv(input.unitIdsCsv),
    });
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_user", audit: false },
);

export const deactivateStaffAction = withStaffAction(
  "staff.manage",
  staffIdSchema,
  async ({ actor, input }) => {
    const result = await deactivateStaffUser(actor, input.staffId);
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_user", audit: false },
);

export const reactivateStaffAction = withStaffAction(
  "staff.manage",
  staffIdSchema,
  async ({ actor, input }) => {
    const result = await reactivateStaffUser(actor, input.staffId);
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_user", audit: false },
);

export const revokeStaffSessionsAction = withStaffAction(
  "staff.manage",
  staffIdSchema,
  async ({ actor, input }) => {
    const result = await revokeStaffSessions(actor, input.staffId);
    if (isOk(result)) {
      revalidatePath("/admin/equipe");
    }
    return result;
  },
  { entityType: "staff_user", audit: false },
);
