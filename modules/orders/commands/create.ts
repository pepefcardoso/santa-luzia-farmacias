import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { rateLimitIpKey } from "@/lib/client-ip";
import { encrypt } from "@/lib/crypto";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { getOrderAccessCookieSecret, upsertOrderAccessCookie } from "@/lib/signed-cookie";
import { systemClock } from "@/lib/time";
import { getProductsForOrder } from "@/modules/catalog/queries";
import { reserveDeliverySlot } from "@/modules/fulfillment/commands";
import { deliveryAddressSnapshotSchema } from "@/modules/fulfillment/dto";
import { quoteDelivery, type QuoteDeliveryDeps } from "@/modules/fulfillment/queries";
import { authorize, listCustomerAddresses } from "@/modules/identity/queries";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { enqueueOrderEmail, enqueueOrderPush } from "@/modules/notifications/commands";
import { recordConsent } from "@/modules/privacy/commands";
import { getSetting } from "@/modules/settings/queries";
import { createOrderInputSchema, normalizeCpf, placeOrderInputSchema, type CreateOrderInput, type OrderDto, type OrderError, type PlaceOrderResultDto } from "../dto";
import { emitOrderEvent } from "../events";
import { emailsForTransition, shouldEnqueueOrderPush } from "../notifications";
import { getOrderActorMeta, type OrderActor } from "../policies";
import { quoteCart, resolveCheckoutActor } from "../queries";
import { order, orderItem, orderStatusHistory } from "../schema";
import { mintAccessToken, VIEW_TOKEN_TTL_MS } from "../tokens";
import { type OrderCommandDeps, OPEN_ORDER_STATUSES, SlotReservationAbortError, isAnyOnlinePaymentAvailable, generateOrderPublicId, computeOrderRequestHash, hashesMatch, mapOrder, loadOrderItems } from "./shared";

/**
 * Creates a new order in `PENDING_CONFIRMATION` (no stock reservation yet, F3a-01).
 * Prices, names, EANs, and totals are ALWAYS loaded from the database inside the transaction.
 */
export async function createOrder(
  actor: OrderActor,
  rawInput: CreateOrderInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  if (actor.realm !== "system") {
    const authz = authorize(actor, "order.create");
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  }

  const parsed = createOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados do pedido inválidos.",
    });
  }

  const input = parsed.data;

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  // F3d-03 AC-4 & AC-5: check delivery enabled first, then require online payment & delivery payload
  if (input.fulfillmentType === "delivery") {
    const deliveryEnabled = await getSetting("delivery.enabled", {
      unitId: input.unitId,
      fresh: true,
      db,
    });
    if (!deliveryEnabled) {
      return err({
        code: "FulfillmentUnavailable",
        message: "A entrega não está disponível para esta unidade no momento.",
      });
    }
    if (input.paymentMode !== "online") {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pedidos para entrega exigem pagamento online.",
      });
    }
    if (!input.delivery) {
      return err({
        code: "ValidationError",
        message: "Informe o endereço e a janela de entrega.",
      });
    }
  }

  if (input.paymentMode === "online") {
    const onlineAvailable = await isAnyOnlinePaymentAvailable({
      db,
      clock,
      env: deps?.env,
    });
    if (!onlineAvailable) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pagamento online não está disponível no momento.",
      });
    }
  }

  const requestHash = computeOrderRequestHash(input);

  try {
    return await db.transaction(async (tx) => {
    // 1. Scoped idempotency check (F3a-01 AC-2, AC-14)
    const [existingByKey] = await tx
      .select()
      .from(order)
      .where(eq(order.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingByKey) {
      if (!hashesMatch(existingByKey.requestHash, requestHash)) {
        return err({
          code: "IdempotencyConflict",
          message:
            "Chave de idempotência já utilizada com dados diferentes.",
        });
      }
      const existingItems = await loadOrderItems(tx, existingByKey.id);
      return ok(mapOrder(existingByKey, existingItems));
    }

    // 2. Blocking settings read with `fresh: true` (AGENTS.md / F2-01 / F3a-01 / F3a-03)
    const [
      storeEnabled,
      checkoutEnabled,
      unitClosed,
      payAtStoreEnabled,
      minAmountCents,
      maxItemsPerOrder,
      maxOpenPerCustomer,
    ] = await Promise.all([
      getSetting("store.enabled", { fresh: true, db: tx }),
      getSetting("checkout.enabled", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("unit.temporarilyClosed", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("payment.payAtStoreEnabled", { fresh: true, db: tx }),
      getSetting("orders.minAmountCents", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("orders.maxItemsPerOrder", { fresh: true, db: tx }),
      getSetting("orders.maxOpenPerCustomer", { fresh: true, db: tx }),
    ]);

    if (!storeEnabled || !checkoutEnabled || unitClosed) {
      return err({
        code: "CheckoutDisabled",
        message: !storeEnabled
          ? "A loja online está temporariamente indisponível."
          : unitClosed
            ? "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento."
            : "Esta unidade não está recebendo pedidos no momento.",
      });
    }

    if (input.paymentMode === "pay_at_store" && !payAtStoreEnabled) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pagamento na retirada na loja não está disponível no momento.",
      });
    }

    // 3. Open-orders limit per customer / email (serialized per contact via advisory xact lock)
    const customerId = actor.realm === "customer" ? actor.id : null;
    const normalizedEmail = input.contact.email.trim().toLowerCase();
    const lockKey = customerId
      ? `order_open:customer:${customerId}`
      : `order_open:email:${normalizedEmail}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [openCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(order)
      .where(
        and(
          customerId
            ? eq(order.customerId, customerId)
            : eq(order.contactEmail, normalizedEmail),
          inArray(order.status, [...OPEN_ORDER_STATUSES]),
        ),
      );
    if (Number(openCountRow?.count ?? 0) >= maxOpenPerCustomer) {
      return err({
        code: "ValidationError",
        message: "Limite de pedidos em aberto atingido.",
      });
    }

    // 4. Merge duplicate productIds and validate count
    const qtyByProduct = new Map<string, number>();
    for (const item of input.items) {
      qtyByProduct.set(
        item.productId,
        (qtyByProduct.get(item.productId) ?? 0) + item.quantity,
      );
    }

    const productIds = Array.from(qtyByProduct.keys()).sort();
    if (productIds.length > maxItemsPerOrder) {
      return err({
        code: "ValidationError",
        message: `Máximo de ${maxItemsPerOrder} itens distintos por pedido.`,
      });
    }

    // 5. Authoritative catalog lookup inside transaction (AGENTS.md Invariant 8)
    const productsMap = await getProductsForOrder(productIds, now, { db: tx });
    const availabilityMap = await getAvailabilityMap(input.unitId, productIds, {
      db: tx,
      clock,
    });

    const itemInserts: Array<Omit<typeof orderItem.$inferInsert, "orderId">> =
      [];
    let subtotalCents = 0;

    for (const productId of productIds) {
      const prod = productsMap.get(productId);
      const quantity = qtyByProduct.get(productId)!;

      if (!prod || prod.status !== "published" || !prod.categorySellable) {
        return err({
          code: "ValidationError",
          message: "Um ou mais produtos não estão disponíveis para venda.",
        });
      }
      if (quantity < 1 || quantity > prod.maxPerCart) {
        return err({
          code: "ValidationError",
          message: `Quantidade inválida para o produto selecionado (máximo ${prod.maxPerCart}).`,
        });
      }
      if (availabilityMap[productId] === "out") {
        return err({
          code: "InsufficientStock",
          message: "Um ou mais produtos estão sem estoque na unidade escolhida.",
        });
      }

      const lineTotalCents = prod.effectivePriceCents * quantity;
      subtotalCents += lineTotalCents;

      itemInserts.push({
        productId: prod.id,
        nameSnapshot: prod.name,
        eanSnapshot: prod.ean,
        trierCodeSnapshot: prod.trierCode,
        unitPriceCents: prod.effectivePriceCents,
        originalQuantity: quantity,
        quantity,
        lineTotalCents,
        unavailableReason: null,
      });
    }

    const discountCents = 0;
    const shippingCents =
      input.fulfillmentType === "delivery" && input.delivery
        ? input.delivery.shippingCents
        : 0;
    const totalCents = subtotalCents + shippingCents - discountCents;

    if (totalCents < minAmountCents) {
      return err({
        code: "ValidationError",
        message: "O valor total do pedido está abaixo do mínimo configurado.",
      });
    }

    // 6. Generate sequential display number (`SL-000001`) and 128-bit random `public_id`
    const seqRes = await tx.execute(
      sql`SELECT nextval('public.order_number_seq')::text AS seq`,
    );
    const seqNum = String(
      (seqRes.rows[0] as { seq?: string } | undefined)?.seq ?? "1",
    );
    const orderNumber = `SL-${seqNum.padStart(6, "0")}`;
    const publicId = generateOrderPublicId();

    // F3a-05 AC-2: encrypt optional CPF before persisting; never store or log in clear
    const invoiceCpfEnc = input.invoiceCpf
      ? encrypt(normalizeCpf(input.invoiceCpf), deps?.encryptionKey)
      : null;

    const [createdInitial] = await tx
      .insert(order)
      .values({
        number: orderNumber,
        publicId,
        unitId: input.unitId,
        customerId,
        contactName: input.contact.name.trim(),
        contactEmail: normalizedEmail,
        contactPhone: input.contact.phone.trim(),
        fulfillmentType: input.fulfillmentType,
        paymentMode: input.paymentMode,
        status: "PENDING_CONFIRMATION",
        fiscalStatus: "not_entered",
        subtotalCents,
        discountCents,
        shippingCents,
        totalCents,
        refundedCents: 0,
        customerNote: input.note?.trim() || null,
        deliveryAddress:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.addressSnapshot
            : null,
        deliveryDistanceM:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.distanceM
            : null,
        deliveryApprox:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.approx
            : false,
        invoiceCpfEnc,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!createdInitial) {
      throw new Error("Failed to insert order");
    }

    let created = createdInitial;

    // F3d-03 AC-1 & AC-8: reserve delivery slot under pg_advisory_xact_lock in the SAME transaction
    if (input.fulfillmentType === "delivery" && input.delivery) {
      const slotRes = await reserveDeliverySlot(
        tx,
        {
          orderId: created.id,
          unitId: input.unitId,
          slotDate: input.delivery.slot.date,
          starts: input.delivery.slot.starts,
          ends: input.delivery.slot.ends,
        },
        { clock },
      );

      if (isErr(slotRes)) {
        const errorCode =
          slotRes.error.code === "DELIVERY_DISABLED"
            ? "FulfillmentUnavailable"
            : "SlotUnavailable";
        throw new SlotReservationAbortError({
          code: errorCode,
          message: slotRes.error.message,
        });
      }

      const [updatedWithSlot] = await tx
        .update(order)
        .set({
          deliverySlotStart: slotRes.value.startsAt,
          deliverySlotEnd: slotRes.value.endsAt,
        })
        .where(eq(order.id, created.id))
        .returning();

      if (updatedWithSlot) {
        created = updatedWithSlot;
      }
    }

    const insertedItems = await tx
      .insert(orderItem)
      .values(itemInserts.map((item) => ({ ...item, orderId: created.id })))
      .returning();

    const meta = getOrderActorMeta(actor);
    await tx.insert(orderStatusHistory).values({
      orderId: created.id,
      fromStatus: null,
      toStatus: "PENDING_CONFIRMATION",
      actorType: meta.actorType,
      actorId: meta.actorId,
      note: null,
      createdAt: now,
    });

    await emitOrderEvent(tx, {
      type: "order.created",
      orderId: created.id,
      payload: {
        unitId: created.unitId,
        fulfillmentType: created.fulfillmentType,
        paymentMode: created.paymentMode,
        totalCents: created.totalCents,
        itemCount: insertedItems.length,
      },
    });

    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.create",
      entityType: "order",
      entityId: created.id,
      unitId: created.unitId,
      payload: {
        fulfillmentType: created.fulfillmentType,
        paymentMode: created.paymentMode,
        totalCents: created.totalCents,
        itemCount: insertedItems.length,
      },
    });

    // F3a-02 AC-15: enqueue transactional emails inside the order transaction
    for (const template of emailsForTransition(null, "PENDING_CONFIRMATION")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: created.id, revision: 0 },
        deps?.jobQueue,
      );
    }

    // F3a-08: enqueue optional staff Web Push inside the same transaction (no PII in job payload)
    if (shouldEnqueueOrderPush(null, "PENDING_CONFIRMATION")) {
      await enqueueOrderPush(
        tx,
        { orderId: created.id, unitId: created.unitId },
        deps?.jobQueue,
      );
    }

    return ok(mapOrder(created, insertedItems));
    });
  } catch (error) {
    if (error instanceof SlotReservationAbortError) {
      return err(error.orderError);
    }
    throw error;
  }
}

export interface PlaceOrderDeps extends OrderCommandDeps {
  actor?: OrderActor;
  env?: Record<string, string | undefined>;
  /**
   * Optional client IP for enforcing the 5/10 min IP rate limit when `placeOrder`
   * is called directly (e.g. integration tests). When invoked via `withPublicAction`,
   * the wrapper enforces the IP rate limit before calling `placeOrder`.
   */
  clientIp?: string;
  cookieSecret?: string;
  /** Optional test hook to capture the signed `sl_oa` cookie value outside Next.js request context. */
  onSetAccessCookie?: (signedCookieValue: string) => void;
  /** Optional fulfillment provider overrides (tests only). */
  fulfillmentProviders?: QuoteDeliveryDeps["providers"];
  /** Optional fulfillment quota overrides (tests only). */
  fulfillmentQuotaConfig?: QuoteDeliveryDeps["quotaConfig"];
}

const CHECKOUT_IP_RATE_LIMIT = {
  limit: 5,
  windowSeconds: 600, // 10 minutes (F3a-03 AC-5)
} as const;

const CHECKOUT_EMAIL_RATE_LIMIT = {
  limit: 10,
  windowSeconds: 86_400, // 24 hours (F3a-03)
} as const;

const VIEW_COOKIE_TTL_S = 7 * 24 * 60 * 60; // 7 days (matches /acesso/[token])

function hashEmailForRateLimit(email: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase(), "utf8")
    .digest("hex")
    .slice(0, 24);
}

/**
 * Checkout orchestrator (F3a-03):
 * Zod validation -> rate limiting -> honeypot -> server-side requoting -> `createOrder`
 * -> versioned consent -> `view` access token & signed `sl_oa` cookie.
 *
 * Never duplicates `maxOpenPerCustomer` lock or `requestHash` logic (owned by `createOrder`).
 * Never reserves inventory (ADR-011). Never logs PII or customer notes (AC-9).
 */
export async function placeOrder(
  rawInput: unknown,
  deps?: PlaceOrderDeps,
): Promise<Result<PlaceOrderResultDto, OrderError>> {
  const parsed = placeOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Verifique os dados informados no checkout.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  // 1. Rate limiting (IP 5/10 min if provided directly + Email 10/day always)
  if (deps?.clientIp) {
    const ipRl = await consume(
      `checkout_ip:${rateLimitIpKey(deps.clientIp)}`,
      CHECKOUT_IP_RATE_LIMIT,
      { db, clock },
    );
    if (!ipRl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((ipRl.resetAt.getTime() - now.getTime()) / 1_000),
      );
      return err({
        code: "RateLimited",
        message:
          "Muitas tentativas de envio de pedido. Aguarde alguns minutos e tente novamente.",
        retryAfterSeconds,
      });
    }
  }

  const emailRl = await consume(
    `checkout_email:${hashEmailForRateLimit(input.contact.email)}`,
    CHECKOUT_EMAIL_RATE_LIMIT,
    { db, clock },
  );
  if (!emailRl.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((emailRl.resetAt.getTime() - now.getTime()) / 1_000),
    );
    return err({
      code: "RateLimited",
      message:
        "Limite diário de pedidos para este e-mail atingido. Tente novamente amanhã.",
      retryAfterSeconds,
    });
  }

  // 2. Honeypot check (AC-7: reject silently with generic message, no clue to bots)
  if (input.website && input.website.trim().length > 0) {
    return err({
      code: "ValidationError",
      message: "Não foi possível concluir seu pedido. Tente novamente.",
    });
  }

  // Check whether this idempotency key already committed before enforcing mutable payment flags
  const [preExisting] = await db
    .select({ id: order.id })
    .from(order)
    .where(eq(order.idempotencyKey, input.idempotencyKey))
    .limit(1);

  // 3. Fulfillment & payment mode guards (F3d-03 AC-5)
  if (input.fulfillmentType === "delivery") {
    if (input.paymentMode !== "online") {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pedidos para entrega exigem pagamento online.",
      });
    }
    if (!input.delivery) {
      return err({
        code: "ValidationError",
        message: "Informe o endereço e a janela de entrega.",
      });
    }
  }
  if (input.paymentMode === "pay_at_store" && !preExisting) {
    const payAtStoreEnabled = await getSetting("payment.payAtStoreEnabled", {
      fresh: true,
      db,
    });
    if (!payAtStoreEnabled) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pagamento na retirada na loja não está disponível no momento.",
      });
    }
  }

  if (input.paymentMode === "online") {
    const onlineAvailable = await isAnyOnlinePaymentAvailable({
      db,
      clock,
      env: deps?.env,
    });
    if (!onlineAvailable) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "O pagamento online não está disponível no momento.",
      });
    }
  }

  // 4. Server-side requote (AC-1, AC-3, AC-6)
  const quoted = await quoteCart(
    {
      unitSlug: input.unitSlug,
      items: input.items.map((i) => ({ productId: i.productId, qty: i.qty })),
    },
    { db, clock },
  );
  if (isErr(quoted)) {
    return quoted;
  }

  const quote = quoted.value;
  if (
    !quote.unit.storeEnabled ||
    !quote.unit.checkoutEnabled ||
    quote.unit.temporarilyClosed
  ) {
    return err({
      code: "CheckoutDisabled",
      message: !quote.unit.storeEnabled
        ? "A loja online está temporariamente indisponível."
        : quote.unit.temporarilyClosed
          ? "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento."
          : "Os pedidos online estão temporariamente desativados nesta unidade.",
    });
  }

  const blockingItemWarning = quote.warnings.find(
    (w) =>
      w.blocking &&
      (w.code === "PRODUCT_REMOVED" ||
        w.code === "OUT_OF_STOCK" ||
        w.code === "MAX_QTY_EXCEEDED"),
  );
  if (blockingItemWarning) {
    return err({
      code: "CartChanged",
      message: blockingItemWarning.message,
    });
  }

  const blockingOrderWarning = quote.warnings.find((w) => w.blocking);
  if (blockingOrderWarning) {
    return err({
      code: "ValidationError",
      message: blockingOrderWarning.message,
    });
  }

  // 5. Resolve actor (CustomerActor | ANON_ACTOR), requote delivery on server (F3d-03), and delegate to `createOrder`
  const actor = deps?.actor ?? (await resolveCheckoutActor({ db }));

  let deliveryForCreate: CreateOrderInput["delivery"] = undefined;

  if (input.fulfillmentType === "delivery" && input.delivery) {
    let cep: string;
    let streetHint: string | undefined;
    let number: string;
    let complement: string | null = null;
    let reference: string | null = null;

    if (input.delivery.savedAddressId) {
      // AC-7: savedAddressId is strictly scoped to the authenticated session customer
      if (actor.realm !== "customer") {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      const addrListRes = await listCustomerAddresses(actor, actor.id, { db });
      if (isErr(addrListRes)) {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      const saved = addrListRes.value.find(
        (a) => a.id === input.delivery!.savedAddressId,
      );
      if (!saved) {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      cep = saved.cep;
      streetHint = saved.street || undefined;
      number = saved.number;
      complement = saved.complement ?? null;
      reference = saved.reference ?? null;
    } else if (input.delivery.address) {
      cep = input.delivery.address.cep;
      number = input.delivery.address.number;
      complement = input.delivery.address.complement ?? null;
      reference = input.delivery.address.reference ?? null;
    } else {
      return err({
        code: "ValidationError",
        message: "Selecione um endereço salvo ou informe o CEP e número.",
      });
    }

    // AC-3, AC-4: ALWAYS requote on server, ignoring any client-supplied fee/distance/approx
    const deliveryQuote = await quoteDelivery(
      {
        unitId: quote.unit.unitId,
        cep,
        street: streetHint,
        number,
        subtotalCents: quote.subtotalCents,
      },
      {
        db,
        clock,
        providers: deps?.fulfillmentProviders,
        quotaConfig: deps?.fulfillmentQuotaConfig,
      },
    );

    if (!deliveryQuote.eligible) {
      return err({
        code: "FulfillmentUnavailable",
        message: deliveryQuote.message,
      });
    }

    const snapshotParsed = deliveryAddressSnapshotSchema.safeParse({
      v: 1,
      cep: deliveryQuote.resolvedAddress.cep,
      street: deliveryQuote.resolvedAddress.street,
      number,
      complement,
      neighborhood: deliveryQuote.resolvedAddress.neighborhood,
      city: deliveryQuote.resolvedAddress.city,
      state: deliveryQuote.resolvedAddress.state.toUpperCase(),
      ibgeCode: deliveryQuote.resolvedAddress.ibgeCode,
      reference,
    });

    if (!snapshotParsed.success) {
      return err({
        code: "ValidationError",
        message: "Não foi possível validar o endereço de entrega informado.",
      });
    }

    deliveryForCreate = {
      addressSnapshot: snapshotParsed.data,
      distanceM: deliveryQuote.distanceM,
      shippingCents: deliveryQuote.feeCents,
      approx: deliveryQuote.approx,
      slot: input.delivery.slot,
      ...(input.delivery.savedAddressId
        ? { savedAddressId: input.delivery.savedAddressId }
        : {}),
    };
  }

  const created = await createOrder(
    actor,
    {
      unitId: quote.unit.unitId,
      fulfillmentType: input.fulfillmentType,
      paymentMode: input.paymentMode,
      contact: {
        name: input.contact.name,
        email: input.contact.email,
        phone: input.contact.phone,
      },
      note: input.note,
      invoiceCpf: input.invoiceCpf,
      items: quote.lines.map((line) => ({
        productId: line.productId,
        quantity: line.requestedQty,
      })),
      idempotencyKey: input.idempotencyKey,
      ...(deliveryForCreate ? { delivery: deliveryForCreate } : {}),
    },
    {
      db,
      clock,
      jobQueue: deps?.jobQueue,
      baseUrl: deps?.baseUrl,
      encryptionKey: deps?.encryptionKey,
      env: deps?.env,
    },
  );

  if (isErr(created)) {
    return created;
  }

  const createdOrder = created.value;
  const isFreshOrder = !preExisting;

  // 6. Record versioned consent (terms + privacy) for fresh orders (AC-4)
  if (isFreshOrder) {
    const [termsVersion, privacyVersion] = await Promise.all([
      getSetting("legal.termsVersion", { fresh: true, db }),
      getSetting("legal.privacyVersion", { fresh: true, db }),
    ]);

    const subjectType = actor.realm === "customer" ? "customer" : "guest";
    const subjectRef = actor.realm === "customer" ? actor.id : createdOrder.id;

    await recordConsent(db, {
      subjectType,
      subjectRef,
      purpose: "terms",
      granted: true,
      documentVersion: termsVersion,
    });
    await recordConsent(db, {
      subjectType,
      subjectRef,
      purpose: "privacy",
      granted: true,
      documentVersion: privacyVersion,
    });
    if (input.invoiceCpf && input.acceptInvoiceCpfConsent) {
      await recordConsent(db, {
        subjectType,
        subjectRef,
        purpose: "invoice_cpf",
        granted: true,
        documentVersion: privacyVersion,
      });
    }
  }

  // 7. Mint `view` access token & set signed `sl_oa` cookie (ADR-010, F3a-02/F3a-03)
  await mintAccessToken(db, createdOrder.id, {
    scopes: ["view"],
    ttlMs: VIEW_TOKEN_TTL_MS,
    label: "checkout",
    clock,
  });

  let secret = deps?.cookieSecret;
  if (!secret) {
    try {
      secret = getOrderAccessCookieSecret();
    } catch {
      secret = undefined;
    }
  }

  if (secret) {
    const expiresUnix = Math.floor(now.getTime() / 1_000) + VIEW_COOKIE_TTL_S;
    if (deps?.onSetAccessCookie) {
      const signed = upsertOrderAccessCookie(
        null,
        { p: createdOrder.publicId, s: "v", e: expiresUnix },
        secret,
        now,
      );
      deps.onSetAccessCookie(signed);
    } else {
      try {
        const cookieStore = await nextCookies();
        const existing = cookieStore.get(ORDER_ACCESS_COOKIE_NAME)?.value ?? null;
        const signed = upsertOrderAccessCookie(
          existing,
          { p: createdOrder.publicId, s: "v", e: expiresUnix },
          secret,
          now,
        );
        cookieStore.set({
          name: ORDER_ACCESS_COOKIE_NAME,
          value: signed,
          httpOnly: true,
          sameSite: "lax",
          secure: getEnv().NODE_ENV === "production",
          path: "/",
          maxAge: VIEW_COOKIE_TTL_S,
        });
      } catch {
        // Outside Next.js request lifecycle (e.g. direct integration test without hook)
      }
    }
  }

  return ok({
    orderId: createdOrder.id,
    orderNumber: createdOrder.number,
    publicId: createdOrder.publicId,
    redirectTo: `/pedido/${createdOrder.publicId}`,
  });
}

