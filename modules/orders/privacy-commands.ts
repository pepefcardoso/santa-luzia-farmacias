import "server-only";
import { eq } from "drizzle-orm";
import type { DbExecutor } from "@/lib/db/types";
import type { PrivacyEraser } from "@/modules/privacy/dto";
import {
  ANONYMIZED_CONTACT_EMAIL,
  ANONYMIZED_CONTACT_NAME,
} from "./customer-contacts";
import {
  buildOrderSubjectMatchClause,
  type OrderSubjectRef,
} from "./customer-queries";
import { order } from "./schema";
import { revokeAccessTokens } from "./tokens";

/**
 * Anonymizes PII on all orders matching a data subject (`customerId` and/or normalized `contactEmail`)
 * and revokes active order access tokens (F3a-07 AC-4).
 *
 * - Anonymizes: `contact_name`, `contact_email`, `contact_phone`, `delivery_address`, `customer_note`, `invoice_cpf_enc`.
 * - Preserves: totals, items, status, fiscal numbers, and audit/revision/status history.
 * - Idempotent: already-anonymized orders are skipped without error or mutation.
 */
export async function eraseOrderSubjectData(
  tx: DbExecutor,
  subject: OrderSubjectRef,
  now: Date,
): Promise<{ anonymizedCount: number }> {
  const matchClause = buildOrderSubjectMatchClause(subject);
  if (!matchClause) {
    return { anonymizedCount: 0 };
  }

  const rows = await tx
    .select({
      id: order.id,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      contactPhone: order.contactPhone,
      deliveryAddress: order.deliveryAddress,
      customerNote: order.customerNote,
      invoiceCpfEnc: order.invoiceCpfEnc,
    })
    .from(order)
    .where(matchClause);

  let anonymizedCount = 0;

  for (const row of rows) {
    const alreadyAnonymized =
      row.contactName === ANONYMIZED_CONTACT_NAME &&
      row.contactEmail === ANONYMIZED_CONTACT_EMAIL &&
      row.contactPhone === "" &&
      row.deliveryAddress === null &&
      row.customerNote === null &&
      row.invoiceCpfEnc === null;

    if (!alreadyAnonymized) {
      await tx
        .update(order)
        .set({
          contactName: ANONYMIZED_CONTACT_NAME,
          contactEmail: ANONYMIZED_CONTACT_EMAIL,
          contactPhone: "",
          deliveryAddress: null,
          customerNote: null,
          invoiceCpfEnc: null,
          updatedAt: now,
        })
        .where(eq(order.id, row.id));
      anonymizedCount += 1;
    }

    await revokeAccessTokens(tx, row.id, undefined, now);
  }

  return { anonymizedCount };
}

/**
 * Orders domain LGPD eraser for `PrivacyEraser` composition (F3a-07 AC-4, F1-08 self-service).
 */
export const ordersPrivacyEraser: PrivacyEraser = {
  domain: "orders",
  async eraseCustomerData(tx, customerId, now) {
    await eraseOrderSubjectData(tx, { customerId }, now);
  },
};
