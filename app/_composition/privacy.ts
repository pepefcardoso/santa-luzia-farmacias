import "server-only";
import type { AppDatabase } from "@/lib/db/types";
import type { Clock } from "@/lib/time";
import {
  customerIdentityEraser,
  parseCustomerAuthEnv,
  verifyCustomerCurrentPassword,
} from "@/modules/identity/commands";
import type { CustomerActor } from "@/modules/identity/dto";
import { executeCustomerErasure } from "@/modules/privacy/commands";
import type { CanEraseCustomerHook, PrivacyEraser } from "@/modules/privacy/dto";

/**
 * Composition root for LGPD erasers (F1-08).
 * Lives in `app/_composition/` so `modules/privacy` never imports other domain modules directly.
 * `canErase` returns `{ allowed: true }` until F3a-07 wires open-order checks.
 */
export const PRIVACY_ERASERS: readonly PrivacyEraser[] = [
  customerIdentityEraser,
];

export const canEraseCustomer: CanEraseCustomerHook = async () => ({
  allowed: true,
});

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
