"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isErr, isOk } from "@/lib/result";
import {
  acceptStaffInvitation,
  confirmStaffTotpSetup,
  hashRateLimitKeyPart,
  requestStaffPasswordReset,
  resetStaffPassword,
  signInStaff,
  signOutStaff,
  startStaffTotpSetup,
  verifyStaffTwoFactor,
  withPublicAction,
  withStaffAction,
} from "@/modules/identity/commands";
import {
  staffAcceptInviteSchema,
  staffForgotPasswordSchema,
  staffResetPasswordSchema,
  staffSignInSchema,
  staffStartTotpSchema,
  staffTotpCodeSchema,
} from "@/modules/identity/dto";
import { toggleUnitTemporarilyClosed } from "@/modules/settings/commands";

const emptySchema = z.object({});

const verifyTwoFactorFormSchema = z.object({
  mode: z.enum(["totp", "backup"]).default("totp"),
  code: z.string().trim().min(1, "Informe o código."),
});

export const staffSignInAction = withPublicAction(
  staffSignInSchema,
  async ({ input }) => {
    const result = await signInStaff(input);
    if (isErr(result)) {
      return result;
    }
    if (result.value.step === "verify_2fa") {
      redirect("/admin/2fa/verificar");
    }
    redirect("/admin/2fa/setup");
  },
  {
    rateLimit: {
      key: ({ input, clientIp }) =>
        `rl:staff:login:${hashRateLimitKeyPart(clientIp)}:${hashRateLimitKeyPart(input.email)}`,
      limit: 5,
      windowSeconds: 900,
    },
  },
);

export const staffAcceptInviteAction = withPublicAction(
  staffAcceptInviteSchema,
  async ({ input }) => {
    const result = await acceptStaffInvitation(input);
    if (isErr(result)) {
      return result;
    }
    redirect("/admin/2fa/setup");
  },
  {
    rateLimit: {
      key: ({ clientIp }) =>
        `rl:staff:invite:${hashRateLimitKeyPart(clientIp)}`,
      limit: 10,
      windowSeconds: 900,
    },
  },
);

export const staffStartTotpAction = withPublicAction(
  staffStartTotpSchema,
  async ({ input }) => startStaffTotpSetup(input),
);

export const staffConfirmTotpAction = withPublicAction(
  staffTotpCodeSchema,
  async ({ input }) => {
    const result = await confirmStaffTotpSetup(input);
    if (isErr(result)) {
      return result;
    }
    redirect("/admin");
  },
);

export const staffVerifyTwoFactorAction = withPublicAction(
  verifyTwoFactorFormSchema,
  async ({ input }) => {
    const result = await verifyStaffTwoFactor(input);
    if (isErr(result)) {
      return result;
    }
    redirect("/admin");
  },
);

export const staffSignOutAction = withPublicAction(emptySchema, async () => {
  await signOutStaff();
  redirect("/admin/login");
});

export const staffForgotPasswordAction = withPublicAction(
  staffForgotPasswordSchema,
  async ({ input }) => requestStaffPasswordReset(input),
  {
    rateLimit: {
      key: ({ input }) =>
        `rl:staff:forgot:${hashRateLimitKeyPart(input.email)}`,
      limit: 3,
      windowSeconds: 3600,
    },
  },
);

export const staffResetPasswordAction = withPublicAction(
  staffResetPasswordSchema,
  async ({ input }) => resetStaffPassword(input),
  {
    rateLimit: {
      key: ({ clientIp }) => `rl:staff:reset:${hashRateLimitKeyPart(clientIp)}`,
      limit: 5,
      windowSeconds: 3600,
    },
  },
);

const killSwitchFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  temporarilyClosed: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true"),
  reason: z.string().trim().max(200).optional(),
});

export const toggleUnitKillSwitchAction = withStaffAction(
  "settings.unit_kill_switch",
  killSwitchFormSchema,
  async ({ actor, input }) => {
    const result = await toggleUnitTemporarilyClosed(actor, {
      unitId: input.unitId,
      temporarilyClosed: input.temporarilyClosed,
      reason: input.reason,
    });
    if (isOk(result)) {
      revalidatePath("/admin");
      revalidatePath("/admin/configuracoes");
    }
    return result;
  },
  {
    entityType: "unit_profile",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
