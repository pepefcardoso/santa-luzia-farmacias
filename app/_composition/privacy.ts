import "server-only";
import type { AppDatabase, DbExecutor } from "@/lib/db/types";
import { isOk } from "@/lib/result";
import type { Clock } from "@/lib/time";
import {
  customerIdentityEraser,
  parseCustomerAuthEnv,
  verifyCustomerCurrentPassword,
} from "@/modules/identity/commands";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import {
  customerIdentityExporter,
  findCustomerIdByEmail,
} from "@/modules/identity/queries";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  eraseOrderSubjectData,
  ordersPrivacyEraser,
} from "@/modules/orders/commands";
import {
  exportOrderSubjectData,
  hasOpenOrdersForSubject,
} from "@/modules/orders/queries";
import {
  executeAdminPrivacyErasure,
  executeAdminPrivacyExport,
  executeCustomerErasure,
} from "@/modules/privacy/commands";
import type {
  CanEraseCustomerHook,
  PrivacyEraser,
  PrivacyExportPayloadDto,
} from "@/modules/privacy/dto";
import { exportSubjectConsents } from "@/modules/privacy/queries";

/**
 * Composition root for LGPD erasers and exporters (F1-08 & F3a-07).
 * Lives in `app/_composition/` so `modules/privacy` never imports other domain modules directly.
 */
export const PRIVACY_ERASERS: readonly PrivacyEraser[] = [
  customerIdentityEraser,
  ordersPrivacyEraser,
];

export const OPEN_ORDERS_ERASURE_REASON =
  "Não é possível excluir os dados enquanto houver pedidos em aberto. Aguarde a conclusão ou o cancelamento definitivo dos pedidos.";

export async function canEraseSubject(
  db: DbExecutor,
  subject: { customerId?: string | null; contactEmail?: string | null },
): Promise<{ allowed: boolean; reason?: string }> {
  const { hasOpenOrders } = await hasOpenOrdersForSubject(db, subject);
  if (hasOpenOrders) {
    return {
      allowed: false,
      reason: OPEN_ORDERS_ERASURE_REASON,
    };
  }
  return { allowed: true };
}

/**
 * Shared precondition used by BOTH F1-08 self-service erasure and F3a-07 admin erasure (AC-5).
 */
export const canEraseCustomer: CanEraseCustomerHook = async (
  db,
  customerId,
) => canEraseSubject(db, { customerId });

export async function eraseCustomerAccount(
  actor: CustomerActor,
  input: unknown,
  deps?: { db?: AppDatabase; clock?: Clock; secret?: string },
) {
  const pseudonymSecret = deps?.secret ?? parseCustomerAuthEnv().secret;
  return executeCustomerErasure(actor, input, {
    db: deps?.db,
    clock: deps?.clock,
    pseudonymSecret,
    verifyPassword: (customerId, password) =>
      verifyCustomerCurrentPassword(customerId, password, { db: deps?.db }),
    canErase: canEraseCustomer,
    erasers: PRIVACY_ERASERS,
  });
}

async function resolvePrivacyRequestSubject(
  actor: StaffActor,
  tx: DbExecutor,
  req: { customerId: string | null; contactEmail: string },
): Promise<{ customerId: string | null; contactEmail: string }> {
  if (req.customerId) {
    return {
      customerId: req.customerId,
      contactEmail: req.contactEmail,
    };
  }

  const lookup = await findCustomerIdByEmail(actor, req.contactEmail, {
    db: tx,
  });
  return {
    customerId: isOk(lookup) ? lookup.value : null,
    contactEmail: req.contactEmail,
  };
}

/**
 * Admin-only LGPD export composition (F3a-07 AC-3, AC-6, AC-7).
 * Aggregates `identity` (account + addresses), `privacy` (consents), and `orders` (with items).
 */
export async function processAdminPrivacyExport(
  actor: StaffActor,
  input: unknown,
  deps?: { db?: AppDatabase; clock?: Clock; jobQueue?: JobQueue },
) {
  return executeAdminPrivacyExport(actor, input, {
    db: deps?.db,
    clock: deps?.clock,
    jobQueue: deps?.jobQueue,
    buildExportPayload: async (tx, req, now) => {
      const subject = await resolvePrivacyRequestSubject(actor, tx, req);

      let account: PrivacyExportPayloadDto["account"] = null;
      let addresses: PrivacyExportPayloadDto["addresses"] = [];

      if (subject.customerId) {
        const identityData = await customerIdentityExporter.exportCustomerData(
          tx,
          subject.customerId,
        );
        account =
          (identityData.account as PrivacyExportPayloadDto["account"]) ?? null;
        addresses =
          (identityData.addresses as PrivacyExportPayloadDto["addresses"]) ?? [];
      }

      const orders = await exportOrderSubjectData(tx, subject);
      const guestOrderIds = orders.map((o) => o.id);
      const consents = await exportSubjectConsents(tx, {
        customerId: subject.customerId,
        guestOrderIds,
      });

      return {
        schemaVersion: "1.0" as const,
        exportedAt: now.toISOString(),
        requestId: req.id,
        subjectType: subject.customerId ? ("customer" as const) : ("guest" as const),
        account,
        addresses,
        consents,
        orders,
      };
    },
  });
}

/**
 * Admin-only LGPD erasure composition (F3a-07 AC-4, AC-5, AC-6, AC-7).
 * Runs identity eraser (when account exists) + orders eraser (by `customerId` and normalized `contactEmail`);
 * privacy consents remain untouched as legal proof.
 */
export async function processAdminPrivacyErasure(
  actor: StaffActor,
  input: unknown,
  deps?: { db?: AppDatabase; clock?: Clock; secret?: string },
) {
  const pseudonymSecret = deps?.secret ?? parseCustomerAuthEnv().secret;
  return executeAdminPrivacyErasure(actor, input, {
    db: deps?.db,
    clock: deps?.clock,
    pseudonymSecret,
    resolveSubject: (tx, req) => resolvePrivacyRequestSubject(actor, tx, req),
    canEraseSubject,
    runErasers: async (tx, subject, now) => {
      const domains: string[] = [];
      if (subject.customerId) {
        await customerIdentityEraser.eraseCustomerData(
          tx,
          subject.customerId,
          now,
        );
        domains.push(customerIdentityEraser.domain);
      }
      await eraseOrderSubjectData(tx, subject, now);
      domains.push(ordersPrivacyEraser.domain);
      return domains;
    },
  });
}
