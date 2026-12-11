import "server-only";
import { and, eq } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { canTransitionFiscalStatus, formatCpf, getPreviousFiscalStatus, markOrderEnteredInputSchema, markOrderInvoicedInputSchema, normalizeNfeAccessKey, revealOrderCpfInputSchema, revertOrderFiscalInputSchema, type MarkOrderEnteredInput, type MarkOrderInvoicedInput, type OrderError, type OrderFiscalDto, type RevealOrderCpfInput, type RevealedOrderCpfDto, type RevertOrderFiscalInput } from "../dto";
import { emitOrderEvent } from "../events";
import { authorizeStaffOrderAction, getOrderActorMeta, type OrderActor } from "../policies";
import { order } from "../schema";
import { type OrderCommandDeps, lockOrderForUpdate } from "./shared";

// ---------------------------------------------------------------------------
// Trier Fiscal Track & Audited CPF Reveal Commands (F3a-05)
// ---------------------------------------------------------------------------

/**
 * Marks an order as entered in Trier (`not_entered` -> `entered`, F3a-05 AC-5).
 * Independent of fulfillment track (AC-8). Cross-unit staff receive `NotFound` (AC-7).
 */
export async function markOrderEnteredInTrier(
  actor: OrderActor,
  rawInput: MarkOrderEnteredInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = markOrderEnteredInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados do lançamento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!canTransitionFiscalStatus(current.fiscalStatus, "entered")) {
      return err({
        code: "InvalidTransition",
        message:
          current.fiscalStatus === "entered"
            ? "Este pedido já está marcado como lançado no Trier."
            : "Não é possível marcar como lançado no Trier a partir do status fiscal atual.",
      });
    }

    const [updated] = await tx
      .update(order)
      .set({
        fiscalStatus: "entered",
        trierSaleNumber: input.trierSaleNumber,
        updatedAt: now,
      })
      .where(
        and(eq(order.id, current.id), eq(order.fiscalStatus, "not_entered")),
      )
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_updated",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: "not_entered",
        toFiscalStatus: "entered",
        trierSaleNumber: input.trierSaleNumber,
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: "not_entered",
        toFiscalStatus: "entered",
        hasSaleNumber: true,
        hasInvoiceNumber: Boolean(updated.trierInvoiceNumber),
        hasInvoiceKey: Boolean(updated.trierInvoiceKey),
        reverted: false,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Marks an order as invoiced (`entered` -> `invoiced`, F3a-05 AC-4, AC-5).
 * Requires `entered` status first and validates optional 44-digit NF-e access key.
 */
export async function markOrderInvoicedInTrier(
  actor: OrderActor,
  rawInput: MarkOrderInvoicedInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = markOrderInvoicedInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados da nota fiscal inválidos.",
    });
  }

  const input = parsed.data;
  const normalizedKey = input.trierInvoiceKey
    ? normalizeNfeAccessKey(input.trierInvoiceKey)
    : null;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!canTransitionFiscalStatus(current.fiscalStatus, "invoiced")) {
      return err({
        code: "InvalidTransition",
        message:
          current.fiscalStatus === "not_entered"
            ? "Lance a venda no Trier antes de registrar a nota fiscal."
            : "Este pedido já possui nota fiscal registrada.",
      });
    }

    const [updated] = await tx
      .update(order)
      .set({
        fiscalStatus: "invoiced",
        trierInvoiceNumber: input.trierInvoiceNumber,
        trierInvoiceKey: normalizedKey,
        updatedAt: now,
      })
      .where(and(eq(order.id, current.id), eq(order.fiscalStatus, "entered")))
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_updated",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: "entered",
        toFiscalStatus: "invoiced",
        trierInvoiceNumber: input.trierInvoiceNumber,
        hasInvoiceKey: Boolean(normalizedKey),
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: "entered",
        toFiscalStatus: "invoiced",
        hasSaleNumber: Boolean(updated.trierSaleNumber),
        hasInvoiceNumber: true,
        hasInvoiceKey: Boolean(normalizedKey),
        reverted: false,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Reverts fiscal status by one step (`invoiced` -> `entered`, or `entered` -> `not_entered`, F3a-05 AC-5).
 * Requires a mandatory reason and records an `audit_log` entry.
 */
export async function revertOrderFiscalStatus(
  actor: OrderActor,
  rawInput: RevertOrderFiscalInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = revertOrderFiscalInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Informe um motivo válido para voltar o status fiscal.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    const targetStatus = getPreviousFiscalStatus(current.fiscalStatus);
    if (!targetStatus) {
      return err({
        code: "InvalidTransition",
        message: "O pedido já está com status fiscal pendente.",
      });
    }

    const patch =
      targetStatus === "not_entered"
        ? {
            fiscalStatus: targetStatus,
            trierSaleNumber: null,
            trierInvoiceNumber: null,
            trierInvoiceKey: null,
            updatedAt: now,
          }
        : {
            fiscalStatus: targetStatus,
            trierInvoiceNumber: null,
            trierInvoiceKey: null,
            updatedAt: now,
          };

    const [updated] = await tx
      .update(order)
      .set(patch)
      .where(
        and(
          eq(order.id, current.id),
          eq(order.fiscalStatus, current.fiscalStatus),
        ),
      )
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_reverted",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: current.fiscalStatus,
        toFiscalStatus: targetStatus,
        reason: input.reason,
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: current.fiscalStatus,
        toFiscalStatus: targetStatus,
        hasSaleNumber: Boolean(updated.trierSaleNumber),
        hasInvoiceNumber: Boolean(updated.trierInvoiceNumber),
        hasInvoiceKey: Boolean(updated.trierInvoiceKey),
        reverted: true,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Decrypts and reveals the customer's optional invoice CPF on demand (F3a-05 AC-2, AC-3, AC-7).
 * Records an `audit_log` entry (`order.cpf_revealed`) with actor and order ID, NEVER the CPF value.
 */
export async function revealOrderCpf(
  actor: OrderActor,
  rawInput: RevealOrderCpfInput,
  deps?: OrderCommandDeps,
): Promise<Result<RevealedOrderCpfDto, OrderError>> {
  const parsed = revealOrderCpfInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Pedido inválido.",
    });
  }

  const db = deps?.db ?? getDb();

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        id: order.id,
        number: order.number,
        unitId: order.unitId,
        invoiceCpfEnc: order.invoiceCpfEnc,
      })
      .from(order)
      .where(eq(order.id, parsed.data.orderId))
      .limit(1);

    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!current.invoiceCpfEnc) {
      return err({
        code: "NotFound",
        message: "Este pedido não possui CPF na nota.",
      });
    }

    let cpfDigits: string;
    try {
      cpfDigits = decrypt(current.invoiceCpfEnc, deps?.encryptionKey);
    } catch {
      return err({
        code: "ValidationError",
        message: "Não foi possível decifrar o CPF deste pedido.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.cpf_revealed",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        orderNumber: current.number,
      },
    });

    return ok({
      orderId: current.id,
      cpfFormatted: formatCpf(cpfDigits),
      cpfDigits,
    });
  });
}
