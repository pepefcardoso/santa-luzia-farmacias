import "server-only";
import { isOpenAt, nextOpening } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { getPublicProductsForCart } from "@/modules/catalog/queries";
import { isDeliveryOptionAvailable } from "@/modules/fulfillment/dto";
import type { CustomerActor, CustomerAddressDto } from "@/modules/identity/dto";
import { ANON_ACTOR, getCustomerActor, getCustomerProfile, listCustomerAddresses, type AnonActor } from "@/modules/identity/queries";
import type { AvailabilityStatus } from "@/modules/inventory/dto";
import { getCartAvailabilityMap } from "@/modules/inventory/queries";
import { isOnlineCardAvailable, isOnlinePixAvailable } from "@/modules/payments/queries";
import { getSetting, getUnitHours, listUnitClosures, listUnitProfiles } from "@/modules/settings/queries";
import { quoteCartInputSchema, type CartQuoteDto, type CartQuoteLineDto, type CartQuoteWarningDto, type CartUnitSlug, type CheckoutPageDataDto, type CheckoutPageUnitDto, type OrderError, type QuoteCartInput } from "../dto";

const CART_AVAILABILITY_LABELS_PT: Record<AvailabilityStatus, string> = {
  available: "Disponível",
  low: "Últimas unidades",
  out: "Indisponível",
};

/**
 * Resolves the actor for guest or authenticated customer checkout (F3a-03).
 * Follows the same pattern as `getOrderViewer`: returns `CustomerActor` when a verified
 * customer session exists, otherwise `ANON_ACTOR`. Server Actions in `app/` call this
 * helper instead of reading the session directly.
 */
export async function resolveCheckoutActor(deps?: {
  headers?: Headers;
  db?: DbExecutor;
}): Promise<CustomerActor | AnonActor> {
  const customer = await getCustomerActor(deps);
  return customer ?? ANON_ACTOR;
}

/**
 * Server-side cart quotation (F3a-03, ADR-011):
 * Always computes prices, promotions, availability, `maxQty = min(available, max_per_cart)`,
 * warnings, totals, unit status, and `nextOpening` from authoritative DB state.
 * Every blocking setting is read with `{ fresh: true }`.
 */
export async function quoteCart(
  rawInput: QuoteCartInput,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<CartQuoteDto, OrderError>> {
  const parsed = quoteCartInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados do carrinho inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const profiles = await listUnitProfiles({ db });
  const unitProfile = profiles.find(
    (p) => p.active && p.slug === input.unitSlug,
  );
  if (!unitProfile) {
    return err({
      code: "NotFound",
      message: "Unidade não encontrada.",
    });
  }

  const [
    storeEnabled,
    checkoutEnabled,
    temporarilyClosed,
    minAmountCents,
    maxItemsPerOrder,
    hours,
    closures,
  ] = await Promise.all([
    getSetting("store.enabled", { fresh: true, db }),
    getSetting("checkout.enabled", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("unit.temporarilyClosed", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("orders.minAmountCents", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("orders.maxItemsPerOrder", { fresh: true, db }),
    getUnitHours(unitProfile.unitId, { db }),
    listUnitClosures({ unitId: unitProfile.unitId, includeGlobal: true, db }),
  ]);

  const isOpenNow =
    !temporarilyClosed && isOpenAt(hours, closures, now);
  const nextOpeningDate = isOpenNow
    ? null
    : nextOpening(hours, closures, now);

  // Merge duplicate productIds while preserving first-seen order
  const mergedItems = new Map<
    string,
    { qty: number; knownUnitPriceCents?: number }
  >();
  for (const item of input.items) {
    const prev = mergedItems.get(item.productId);
    mergedItems.set(item.productId, {
      qty: Math.min((prev?.qty ?? 0) + item.qty, 999),
      knownUnitPriceCents:
        item.knownUnitPriceCents ?? prev?.knownUnitPriceCents,
    });
  }

  const requestedIds = Array.from(mergedItems.keys());
  const productsMap = await getPublicProductsForCart(requestedIds, {
    db,
    clock,
  });

  const visibleItemsForStock = Array.from(productsMap.values()).map((p) => ({
    productId: p.id,
    maxPerCart: p.maxPerCart,
  }));
  const availabilityMap = await getCartAvailabilityMap(
    unitProfile.unitId,
    visibleItemsForStock,
    { db, clock },
  );

  const lines: CartQuoteLineDto[] = [];
  const warnings: CartQuoteWarningDto[] = [];

  if (!storeEnabled) {
    warnings.push({
      code: "STORE_DISABLED",
      message: "A loja online está temporariamente indisponível.",
      blocking: true,
    });
  } else if (temporarilyClosed) {
    warnings.push({
      code: "UNIT_TEMPORARILY_CLOSED",
      message:
        "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento.",
      blocking: true,
    });
  } else if (!checkoutEnabled) {
    warnings.push({
      code: "CHECKOUT_DISABLED",
      message:
        "Os pedidos online estão temporariamente desativados nesta unidade.",
      blocking: true,
    });
  }

  let subtotalCents = 0;

  for (const productId of requestedIds) {
    const req = mergedItems.get(productId)!;
    const prod = productsMap.get(productId);

    if (!prod) {
      warnings.push({
        code: "PRODUCT_REMOVED",
        productId,
        message:
          "Um produto do seu carrinho não está mais disponível no catálogo e precisa ser removido.",
        blocking: true,
      });
      continue;
    }

    const avail = availabilityMap[productId] ?? {
      status: "out" as AvailabilityStatus,
      maxQty: 0,
    };
    const priceChanged =
      req.knownUnitPriceCents !== undefined &&
      req.knownUnitPriceCents !== prod.effectivePriceCents;

    if (priceChanged) {
      warnings.push({
        code: "PRICE_CHANGED",
        productId,
        message: `O preço de "${prod.name}" foi atualizado.`,
        blocking: false,
      });
    }

    if (avail.status === "out" || avail.maxQty <= 0) {
      warnings.push({
        code: "OUT_OF_STOCK",
        productId,
        message: `"${prod.name}" está indisponível nesta unidade.`,
        blocking: true,
      });
    } else if (req.qty > avail.maxQty) {
      warnings.push({
        code: "MAX_QTY_EXCEEDED",
        productId,
        message: `A quantidade máxima disponível para "${prod.name}" nesta unidade é ${avail.maxQty}.`,
        blocking: true,
      });
    }

    const effectiveQty = avail.maxQty > 0 ? Math.min(req.qty, avail.maxQty) : 0;
    const lineTotalCents = prod.effectivePriceCents * effectiveQty;
    subtotalCents += lineTotalCents;

    lines.push({
      productId: prod.id,
      slug: prod.slug,
      name: prod.name,
      primaryImage: prod.primaryImage,
      priceCents: prod.priceCents,
      effectivePriceCents: prod.effectivePriceCents,
      hasActivePromo: prod.hasActivePromo,
      requestedQty: req.qty,
      maxQty: avail.maxQty,
      availability: avail.status,
      availabilityLabel: CART_AVAILABILITY_LABELS_PT[avail.status],
      lineTotalCents,
      priceChanged,
    });
  }

  const distinctItemCount = lines.length;
  if (distinctItemCount > maxItemsPerOrder) {
    warnings.push({
      code: "MAX_ITEMS_EXCEEDED",
      message: `O limite máximo é de ${maxItemsPerOrder} itens distintos por pedido.`,
      blocking: true,
    });
  }

  const totalCents = subtotalCents;
  if (lines.length > 0 && totalCents < minAmountCents) {
    warnings.push({
      code: "MIN_AMOUNT_NOT_MET",
      message: "O valor total do pedido está abaixo do mínimo para esta unidade.",
      blocking: true,
    });
  }

  const hasBlockingWarning = warnings.some((w) => w.blocking);
  const canCheckout =
    storeEnabled &&
    checkoutEnabled &&
    !temporarilyClosed &&
    lines.length > 0 &&
    !hasBlockingWarning;

  return ok({
    unit: {
      unitId: unitProfile.unitId,
      unitSlug: unitProfile.slug as CartUnitSlug,
      unitName: unitProfile.name,
      unitShortName: unitProfile.shortName,
      addressLine: unitProfile.addressLine,
      neighborhood: unitProfile.neighborhood,
      city: unitProfile.city,
      state: unitProfile.state,
      phone: unitProfile.phone,
      whatsapp: unitProfile.whatsapp,
      storeEnabled,
      checkoutEnabled,
      temporarilyClosed,
      isOpenNow,
      nextOpening: nextOpeningDate ? nextOpeningDate.toISOString() : null,
    },
    lines,
    warnings,
    subtotalCents,
    totalCents,
    minAmountCents,
    maxItemsPerOrder,
    distinctItemCount,
    canCheckout,
  });
}

/**
 * Loads initial server-side data for `/checkout` (F3a-03):
 * active units with checkout status/hours/`nextOpening`, legal versions, and logged-in prefill.
 */
export async function getCheckoutPageData(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  headers?: Headers;
}): Promise<CheckoutPageDataDto> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [
    storeEnabled,
    payAtStoreEnabled,
    onlinePixEnabled,
    onlineCardEnabled,
    termsVersion,
    privacyVersion,
    cpfRetentionDays,
    profiles,
    customer,
  ] = await Promise.all([
    getSetting("store.enabled", { fresh: true, db }),
    getSetting("payment.payAtStoreEnabled", { fresh: true, db }),
    isOnlinePixAvailable({ db, clock: deps?.clock }),
    isOnlineCardAvailable({ db, clock: deps?.clock }),
    getSetting("legal.termsVersion", { fresh: true, db }),
    getSetting("legal.privacyVersion", { fresh: true, db }),
    getSetting("privacy.cpfRetentionDays", { fresh: true, db }),
    listUnitProfiles({ db }),
    getCustomerActor({ db, headers: deps?.headers }),
  ]);

  const onlinePaymentEnabled = onlinePixEnabled || onlineCardEnabled;

  let prefill: CheckoutPageDataDto["prefill"] = null;
  let savedAddresses: CustomerAddressDto[] = [];
  if (customer) {
    const [profileRes, addressesRes] = await Promise.all([
      getCustomerProfile(customer, customer.id, {
        db: deps?.db as Parameters<typeof getCustomerProfile>[2] extends
          | { db?: infer D }
          | undefined
          ? D
          : never,
      }),
      listCustomerAddresses(customer, customer.id, { db }),
    ]);
    if (!isErr(profileRes)) {
      prefill = {
        name: profileRes.value.name,
        email: profileRes.value.email,
        phone: profileRes.value.phone ?? "",
      };
    } else {
      prefill = {
        name: customer.name,
        email: customer.email,
        phone: "",
      };
    }
    if (!isErr(addressesRes)) {
      savedAddresses = addressesRes.value;
    }
  }

  const activeProfiles = profiles.filter(
    (p) => p.active && (p.slug === "km60" || p.slug === "morrotes"),
  );

  const units: CheckoutPageUnitDto[] = await Promise.all(
    activeProfiles.map(async (p) => {
      const [
        checkoutEnabled,
        temporarilyClosed,
        minAmountCents,
        unitDeliveryEnabled,
        hours,
        closures,
      ] = await Promise.all([
        getSetting("checkout.enabled", { unitId: p.unitId, fresh: true, db }),
        getSetting("unit.temporarilyClosed", {
          unitId: p.unitId,
          fresh: true,
          db,
        }),
        getSetting("orders.minAmountCents", {
          unitId: p.unitId,
          fresh: true,
          db,
        }),
        getSetting("delivery.enabled", { unitId: p.unitId, fresh: true, db }),
        getUnitHours(p.unitId, { db }),
        listUnitClosures({ unitId: p.unitId, includeGlobal: true, db }),
      ]);

      const isOpenNow = !temporarilyClosed && isOpenAt(hours, closures, now);
      const nextOpen = isOpenNow ? null : nextOpening(hours, closures, now);
      const hasUnitCoordinates =
        p.lat !== null &&
        p.lng !== null &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lng);

      return {
        id: p.unitId,
        slug: p.slug as CartUnitSlug,
        name: p.name,
        shortName: p.shortName,
        addressLine: p.addressLine,
        neighborhood: p.neighborhood,
        city: p.city,
        state: p.state,
        phone: p.phone,
        whatsapp: p.whatsapp,
        checkoutEnabled,
        temporarilyClosed,
        isOpenNow,
        nextOpening: nextOpen ? nextOpen.toISOString() : null,
        minAmountCents,
        deliveryEnabled: isDeliveryOptionAvailable({
          deliveryEnabled: unitDeliveryEnabled,
          hasUnitCoordinates,
          onlinePaymentAvailable: onlinePaymentEnabled,
        }),
      };
    }),
  );

  return {
    storeEnabled,
    payAtStoreEnabled,
    onlinePixEnabled,
    onlinePaymentEnabled,
    units,
    prefill,
    savedAddresses,
    legalVersions: {
      termsVersion,
      privacyVersion,
    },
    cpfRetentionDays,
  };
}
