"use server";

import { revalidatePath } from "next/cache";
import {
  processAdminPrivacyErasure,
  processAdminPrivacyExport,
} from "@/app/_composition/privacy";
import { isOk } from "@/lib/result";
import { withStaffAction } from "@/modules/identity/commands";
import { rejectAdminPrivacyRequest } from "@/modules/privacy/commands";
import {
  adminPrivacyProcessSchema,
  adminPrivacyRejectSchema,
} from "@/modules/privacy/dto";

export const generatePrivacyExportAction = withStaffAction(
  "privacy.request_process",
  adminPrivacyProcessSchema,
  async ({ actor, input }) => {
    const res = await processAdminPrivacyExport(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/privacidade");
    }
    return res;
  },
  {
    entityType: "privacy_request",
    getEntityId: (input) => input.requestId,
    // Command already writes domain audit_log inside the transaction
    audit: false,
  },
);

export const executePrivacyErasureAction = withStaffAction(
  "privacy.request_process",
  adminPrivacyProcessSchema,
  async ({ actor, input }) => {
    const res = await processAdminPrivacyErasure(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/privacidade");
    }
    return res;
  },
  {
    entityType: "privacy_request",
    getEntityId: (input) => input.requestId,
    audit: false,
  },
);

export const rejectPrivacyRequestAction = withStaffAction(
  "privacy.request_process",
  adminPrivacyRejectSchema,
  async ({ actor, input }) => {
    const res = await rejectAdminPrivacyRequest(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/privacidade");
    }
    return res;
  },
  {
    entityType: "privacy_request",
    getEntityId: (input) => input.requestId,
    audit: false,
  },
);
