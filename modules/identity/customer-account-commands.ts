import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { headers as nextHeaders } from "next/headers";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { AppDatabase, DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import type { PrivacyEraser, PrivacyExporter } from "@/modules/privacy/dto";
import {
  getCustomerAuth,
  type CustomerAuthInstance,
} from "./customer-auth";
import {
  customerAddressCreateSchema,
  customerAddressIdSchema,
  customerAddressUpdateSchema,
  customerChangePasswordSchema,
  customerProfileUpdateSchema,
  customerSessionIdSchema,
  type CustomerActor,
  type CustomerAddressDto,
  type CustomerAuthError,
  type CustomerSessionSummaryDto,
} from "./dto";
import { authorize, type Actor, type ForbiddenError } from "./policies";
import {
  customerAccount,
  customerAddress,
  customerSession,
  customerUser,
  customerVerification,
} from "./schema";

const MAX_ADDRESSES_PER_CUSTOMER = 5;

export interface CustomerAccountDeps {
  auth?: CustomerAuthInstance;
  db?: AppDatabase;
  headers?: Headers;
  clock?: Clock;
}

export async function getCustomerProfile(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<
  Result<
    { id: string; name: string; email: string; phone: string | null },
    CustomerAuthError
  >
> {
  const authz = authorize(actor, "customer.account_manage", { ownerId });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: customerUser.id,
      name: customerUser.name,
      email: customerUser.email,
      phone: customerUser.phone,
    })
    .from(customerUser)
    .where(eq(customerUser.id, ownerId))
    .limit(1);

  if (!row) {
    return err({ code: "INVALID_INPUT", message: "Conta não encontrada." });
  }

  return ok(row);
}

export async function updateCustomerProfile(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: Pick<CustomerAccountDeps, "db" | "clock">,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerProfileUpdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  await db.transaction(async (tx) => {
    await tx
      .update(customerUser)
      .set({
        name: parsed.data.name,
        phone: parsed.data.phone ?? null,
        updatedAt: clock.now(),
      })
      .where(eq(customerUser.id, actor.id));

    await recordAudit(tx, {
      actor: { id: actor.id, role: "customer" },
      action: "customer.profile_updated",
      entityType: "customer_user",
      entityId: actor.id,
      payload: { realm: "customer" },
    });
  });

  return ok({ message: "Perfil atualizado com sucesso." });
}

export async function changeCustomerPassword(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: CustomerAccountDeps,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerChangePasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  try {
    await auth.api.changePassword({
      headers: reqHeaders,
      body: {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        revokeOtherSessions: true,
      },
    });

    await recordAudit(db, {
      actor: { id: actor.id, role: "customer" },
      action: "customer.password_changed",
      entityType: "customer_user",
      entityId: actor.id,
      payload: { revokedOtherSessions: true },
    });

    return ok({
      message: "Senha alterada com sucesso. Outras sessões foram encerradas.",
    });
  } catch {
    return err({
      code: "INVALID_CREDENTIALS",
      message: "Senha atual incorreta.",
    });
  }
}

/**
 * Lists active customer sessions by their own IDs (NEVER exposes session `token`, F1-08).
 */
export async function listCustomerSessions(
  actor: CustomerActor,
  deps?: CustomerAccountDeps,
): Promise<Result<CustomerSessionSummaryDto[], CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getCustomerAuth();
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  let currentSessionId: string | null = null;
  try {
    const current = await auth.api.getSession({ headers: reqHeaders });
    currentSessionId = current?.session?.id ?? null;
  } catch {
    currentSessionId = null;
  }

  const rows = await db
    .select({
      id: customerSession.id,
      createdAt: customerSession.createdAt,
      expiresAt: customerSession.expiresAt,
      userAgent: customerSession.userAgent,
    })
    .from(customerSession)
    .where(eq(customerSession.userId, actor.id))
    .orderBy(desc(customerSession.createdAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      userAgent: r.userAgent,
      isCurrent: r.id === currentSessionId,
    })),
  );
}

export async function revokeCustomerSessionById(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: Pick<CustomerAccountDeps, "db">,
): Promise<Result<{ ok: true }, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerSessionIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Sessão inválida." });
  }

  const db = deps?.db ?? getDb();
  const deleted = await db
    .delete(customerSession)
    .where(
      and(
        eq(customerSession.id, parsed.data.sessionId),
        eq(customerSession.userId, actor.id),
      ),
    )
    .returning({ id: customerSession.id });

  if (deleted.length === 0) {
    return err({ code: "INVALID_INPUT", message: "Sessão não encontrada." });
  }

  await recordAudit(db, {
    actor: { id: actor.id, role: "customer" },
    action: "customer.session_revoked",
    entityType: "customer_session",
    entityId: parsed.data.sessionId,
    payload: { realm: "customer" },
  });

  return ok({ ok: true });
}

export async function listCustomerAddresses(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<CustomerAddressDto[], CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", { ownerId });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(customerAddress)
    .where(eq(customerAddress.customerId, ownerId))
    .orderBy(desc(customerAddress.isDefault), desc(customerAddress.createdAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      label: r.label,
      cep: r.cep,
      street: r.street,
      number: r.number,
      complement: r.complement,
      neighborhood: r.neighborhood,
      city: r.city,
      reference: r.reference,
      isDefault: r.isDefault,
    })),
  );
}

export async function createCustomerAddress(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: Pick<CustomerAccountDeps, "db">,
): Promise<Result<CustomerAddressDto, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerAddressCreateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: parsed.error.issues[0]?.message ?? "Endereço inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const data = parsed.data;

  const result = await db.transaction(
    async (tx): Promise<Result<CustomerAddressDto, CustomerAuthError>> => {
      const existing = await tx
        .select({ id: customerAddress.id })
        .from(customerAddress)
        .where(eq(customerAddress.customerId, actor.id));

      if (existing.length >= MAX_ADDRESSES_PER_CUSTOMER) {
        return err({
          code: "INVALID_INPUT",
          message: `Você pode cadastrar no máximo ${MAX_ADDRESSES_PER_CUSTOMER} endereços.`,
        });
      }

      const makeDefault = data.isDefault || existing.length === 0;
      if (makeDefault) {
        await tx
          .update(customerAddress)
          .set({ isDefault: false })
          .where(
            and(
              eq(customerAddress.customerId, actor.id),
              eq(customerAddress.isDefault, true),
            ),
          );
      }

      const [inserted] = await tx
        .insert(customerAddress)
        .values({
          customerId: actor.id,
          label: data.label,
          cep: data.cep,
          street: data.street,
          number: data.number,
          complement: data.complement ?? null,
          neighborhood: data.neighborhood,
          city: data.city,
          reference: data.reference ?? null,
          isDefault: makeDefault,
        })
        .returning();

      if (!inserted) {
        return err({
          code: "INTERNAL_ERROR",
          message: "Não foi possível salvar o endereço.",
        });
      }

      // AC-6: Only IDs in audit payload, never address/CEP
      await recordAudit(tx, {
        actor: { id: actor.id, role: "customer" },
        action: "customer.address_created",
        entityType: "customer_address",
        entityId: inserted.id,
        payload: { isDefault: inserted.isDefault },
      });

      return ok({
        id: inserted.id,
        label: inserted.label,
        cep: inserted.cep,
        street: inserted.street,
        number: inserted.number,
        complement: inserted.complement,
        neighborhood: inserted.neighborhood,
        city: inserted.city,
        reference: inserted.reference,
        isDefault: inserted.isDefault,
      });
    },
  );

  return result;
}

export async function updateCustomerAddress(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: Pick<CustomerAccountDeps, "db">,
): Promise<Result<CustomerAddressDto, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerAddressUpdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: parsed.error.issues[0]?.message ?? "Endereço inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const data = parsed.data;

  return db.transaction(
    async (tx): Promise<Result<CustomerAddressDto, CustomerAuthError>> => {
      const [owned] = await tx
        .select({ id: customerAddress.id })
        .from(customerAddress)
        .where(
          and(
            eq(customerAddress.id, data.addressId),
            eq(customerAddress.customerId, actor.id),
          ),
        )
        .limit(1);

      if (!owned) {
        return err({
          code: "INVALID_CREDENTIALS",
          message: "Acesso negado.",
        });
      }

      if (data.isDefault) {
        await tx
          .update(customerAddress)
          .set({ isDefault: false })
          .where(
            and(
              eq(customerAddress.customerId, actor.id),
              eq(customerAddress.isDefault, true),
            ),
          );
      }

      const [updated] = await tx
        .update(customerAddress)
        .set({
          label: data.label,
          cep: data.cep,
          street: data.street,
          number: data.number,
          complement: data.complement ?? null,
          neighborhood: data.neighborhood,
          city: data.city,
          reference: data.reference ?? null,
          isDefault: data.isDefault,
        })
        .where(
          and(
            eq(customerAddress.id, data.addressId),
            eq(customerAddress.customerId, actor.id),
          ),
        )
        .returning();

      if (!updated) {
        return err({
          code: "INTERNAL_ERROR",
          message: "Não foi possível atualizar o endereço.",
        });
      }

      await recordAudit(tx, {
        actor: { id: actor.id, role: "customer" },
        action: "customer.address_updated",
        entityType: "customer_address",
        entityId: updated.id,
        payload: { isDefault: updated.isDefault },
      });

      return ok({
        id: updated.id,
        label: updated.label,
        cep: updated.cep,
        street: updated.street,
        number: updated.number,
        complement: updated.complement,
        neighborhood: updated.neighborhood,
        city: updated.city,
        reference: updated.reference,
        isDefault: updated.isDefault,
      });
    },
  );
}

export async function deleteCustomerAddress(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: Pick<CustomerAccountDeps, "db">,
): Promise<Result<{ ok: true }, CustomerAuthError>> {
  const authz = authorize(actor, "customer.account_manage", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "INVALID_CREDENTIALS", message: authz.error.message });
  }

  const parsed = customerAddressIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Endereço inválido." });
  }

  const db = deps?.db ?? getDb();
  const deleted = await db
    .delete(customerAddress)
    .where(
      and(
        eq(customerAddress.id, parsed.data.addressId),
        eq(customerAddress.customerId, actor.id),
      ),
    )
    .returning({ id: customerAddress.id });

  if (deleted.length === 0) {
    return err({ code: "INVALID_CREDENTIALS", message: "Acesso negado." });
  }

  await recordAudit(db, {
    actor: { id: actor.id, role: "customer" },
    action: "customer.address_deleted",
    entityType: "customer_address",
    entityId: parsed.data.addressId,
    payload: { realm: "customer" },
  });

  return ok({ ok: true });
}

export async function verifyCustomerCurrentPassword(
  customerId: string,
  currentPassword: string,
  deps?: { auth?: CustomerAuthInstance; db?: DbExecutor },
): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getCustomerAuth();

  const [account] = await db
    .select({ password: customerAccount.password })
    .from(customerAccount)
    .where(
      and(
        eq(customerAccount.userId, customerId),
        eq(customerAccount.providerId, "credential"),
      ),
    )
    .limit(1);

  if (!account?.password) {
    return false;
  }

  const authCtx = await auth.$context;
  return authCtx.password.verify({
    hash: account.password,
    password: currentPassword,
  });
}

/**
 * Identity domain LGPD eraser (F1-08 AC-4):
 * Anonymizes `customer_user`, deletes `customer_account` (password hash),
 * `customer_verification`, `customer_session`, and `customer_address` inside the caller's transaction.
 */
export const customerIdentityEraser: PrivacyEraser = {
  domain: "identity",
  async eraseCustomerData(tx, customerId, now) {
    const [existing] = await tx
      .select({ email: customerUser.email })
      .from(customerUser)
      .where(eq(customerUser.id, customerId))
      .limit(1);

    await tx
      .delete(customerAddress)
      .where(eq(customerAddress.customerId, customerId));
    await tx
      .delete(customerSession)
      .where(eq(customerSession.userId, customerId));
    await tx
      .delete(customerAccount)
      .where(eq(customerAccount.userId, customerId));
    if (existing?.email) {
      await tx
        .delete(customerVerification)
        .where(eq(customerVerification.identifier, existing.email));
    }

    await tx
      .update(customerUser)
      .set({
        name: "Cliente removido",
        email: `deleted+${customerId}@invalid`,
        emailVerified: false,
        image: null,
        phone: null,
        anonymizedAt: now,
        updatedAt: now,
      })
      .where(eq(customerUser.id, customerId));
  },
};

/**
 * Identity domain LGPD exporter (F3a-07 AC-3):
 * Mirrors `customerIdentityEraser`. Called strictly from `app/_composition/privacy.ts`
 * behind `withStaffAction("privacy.request_process")`.
 * Returns ONLY subject profile + addresses — never password hashes, sessions, tokens,
 * 2FA secrets, IP addresses, or user agents.
 */
export const customerIdentityExporter: PrivacyExporter = {
  domain: "identity",
  async exportCustomerData(db, customerId) {
    const [userRow] = await db
      .select({
        id: customerUser.id,
        name: customerUser.name,
        email: customerUser.email,
        phone: customerUser.phone,
        emailVerified: customerUser.emailVerified,
        createdAt: customerUser.createdAt,
        anonymizedAt: customerUser.anonymizedAt,
      })
      .from(customerUser)
      .where(eq(customerUser.id, customerId))
      .limit(1);

    const addressRows = await db
      .select({
        id: customerAddress.id,
        label: customerAddress.label,
        cep: customerAddress.cep,
        street: customerAddress.street,
        number: customerAddress.number,
        complement: customerAddress.complement,
        neighborhood: customerAddress.neighborhood,
        city: customerAddress.city,
        reference: customerAddress.reference,
        isDefault: customerAddress.isDefault,
        createdAt: customerAddress.createdAt,
      })
      .from(customerAddress)
      .where(eq(customerAddress.customerId, customerId))
      .orderBy(desc(customerAddress.isDefault), desc(customerAddress.createdAt));

    return {
      account: userRow
        ? {
            id: userRow.id,
            name: userRow.name,
            email: userRow.email,
            phone: userRow.phone,
            emailVerified: userRow.emailVerified,
            createdAt: userRow.createdAt.toISOString(),
            anonymizedAt: userRow.anonymizedAt
              ? userRow.anonymizedAt.toISOString()
              : null,
          }
        : null,
      addresses: addressRows.map((a) => ({
        id: a.id,
        label: a.label,
        cep: a.cep,
        street: a.street,
        number: a.number,
        complement: a.complement,
        neighborhood: a.neighborhood,
        city: a.city,
        reference: a.reference,
        isDefault: a.isDefault,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  },
};

/**
 * Admin-only lookup of a customer account ID by normalized e-mail for LGPD processing (F3a-07).
 * Authorized via `privacy.request_process` (admin only); returns ONLY `customerId | null`.
 */
export async function findCustomerIdByEmail(
  actor: Actor,
  rawEmail: string,
  deps?: { db?: DbExecutor },
): Promise<Result<string | null, ForbiddenError>> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err(authz.error);
  }

  const normalized = rawEmail.trim().toLowerCase();
  if (!normalized) {
    return ok(null);
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({ id: customerUser.id })
    .from(customerUser)
    .where(
      and(
        eq(customerUser.email, normalized),
        isNull(customerUser.anonymizedAt),
      ),
    )
    .limit(1);

  return ok(row?.id ?? null);
}
