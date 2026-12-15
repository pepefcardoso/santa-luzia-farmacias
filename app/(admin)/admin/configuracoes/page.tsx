import { redirect } from "next/navigation";
import {
  getStoreReadinessReport,
  getUnitCheckoutReadinessReport,
} from "@/app/_composition/readiness";
import { isOk } from "@/lib/result";
import type { UnitDeliveryConfigDto } from "@/modules/fulfillment/dto";
import { getUnitDeliveryConfig } from "@/modules/fulfillment/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import type { ProviderCredentialsStatusDto } from "@/modules/payments/dto";
import { getPaymentCredentialsSummary } from "@/modules/payments/queries";
import type {
  SettingRecordDto,
  UnitCheckoutReadinessReport,
  UnitHourIntervalDto,
} from "@/modules/settings/dto";
import {
  getSettingWithMeta,
  getUnitHours,
  listUnitClosures,
  listUnitProfiles,
} from "@/modules/settings/queries";
import { AdminShell } from "../AdminShell";
import type { UnitDeliverySettingsBundle } from "./DeliverySettingsTab";
import {
  SettingsConsole,
  type GlobalOrderSettingsBundle,
  type PaymentSettingsBundle,
  type StockSettingsBundle,
  type StoreLegalSettingsBundle,
  type UnitOrderSettingsBundle,
} from "./SettingsConsole";
import { parseSettingsTab } from "./tabs";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fconfiguracoes");
  }

  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const rawParams = await searchParams;
  const initialTab = parseSettingsTab(rawParams.aba);
  const unitState = await resolveActiveAdminUnit(actor);
  const allowedUnitIds = unitState.units.map((u) => u.id);

  const canManageLegal = isOk(authorize(actor, "settings.legal_manage"));
  const canManageUnits =
    actor.isAdmin ||
    allowedUnitIds.some((unitId) =>
      isOk(authorize(actor, "settings.units_manage", { unitId })),
    );
  const canManageStoreEnabled = isOk(
    authorize(actor, "settings.store_enabled"),
  );
  const canManageCheckoutEnabled =
    actor.isAdmin ||
    allowedUnitIds.some((unitId) =>
      isOk(authorize(actor, "settings.checkout_enabled", { unitId })),
    );
  const canManageStockSettings = isOk(
    authorize(actor, "catalog.manage_taxonomy"),
  );
  const canManageOrderPolicy =
    actor.isAdmin ||
    allowedUnitIds.some((unitId) =>
      isOk(authorize(actor, "settings.order_policy_manage", { unitId })),
    );
  const canManageConfirmationMode = isOk(
    authorize(actor, "settings.confirmation_mode_manage"),
  );
  const canManageOrderNotifications =
    actor.isAdmin ||
    allowedUnitIds.some((unitId) =>
      isOk(authorize(actor, "settings.notification_manage", { unitId })),
    );
  const canManagePayments = isOk(authorize(actor, "settings.payment_manage"));
  const canManageDelivery =
    actor.isAdmin ||
    allowedUnitIds.some((unitId) =>
      isOk(authorize(actor, "settings.delivery_manage", { unitId })),
    );

  if (
    !canManageLegal &&
    !canManageUnits &&
    !canManageStoreEnabled &&
    !canManageCheckoutEnabled &&
    !canManageStockSettings &&
    !canManageOrderPolicy &&
    !canManagePayments &&
    !canManageDelivery
  ) {
    redirect("/admin");
  }

  const [
    noticeBanner,
    legalName,
    cnpj,
    afe,
    sanitaryLicense,
    rtName,
    rtCrf,
    dpoEmail,
    termsVersion,
    privacyVersion,
    returnsVersion,
    cpfRetentionDays,
    indexingEnabled,
    storeEnabled,
    stockLowThreshold,
    stockSafetyMargin,
    stockReviewStaleDays,
    stockBigChangeConfirmPct,
    units,
    closures,
    readiness,
  ] = await Promise.all([
    getSettingWithMeta("store.noticeBanner", { fresh: true }),
    getSettingWithMeta("store.legal.legalName", { fresh: true }),
    getSettingWithMeta("store.legal.cnpj", { fresh: true }),
    getSettingWithMeta("store.legal.afe", { fresh: true }),
    getSettingWithMeta("store.legal.sanitaryLicense", { fresh: true }),
    getSettingWithMeta("store.legal.rtName", { fresh: true }),
    getSettingWithMeta("store.legal.rtCrf", { fresh: true }),
    getSettingWithMeta("store.legal.dpoEmail", { fresh: true }),
    getSettingWithMeta("legal.termsVersion", { fresh: true }),
    getSettingWithMeta("legal.privacyVersion", { fresh: true }),
    getSettingWithMeta("legal.returnsVersion", { fresh: true }),
    getSettingWithMeta("privacy.cpfRetentionDays", { fresh: true }),
    getSettingWithMeta("store.indexingEnabled", { fresh: true }),
    getSettingWithMeta("store.enabled", { fresh: true }),
    getSettingWithMeta("stock.lowThreshold", { fresh: true }),
    getSettingWithMeta("stock.safetyMargin", { fresh: true }),
    getSettingWithMeta("stock.reviewStaleDays", { fresh: true }),
    getSettingWithMeta("stock.bigChangeConfirmPct", { fresh: true }),
    listUnitProfiles({ unitIds: allowedUnitIds }),
    listUnitClosures(),
    canManageStoreEnabled || canManageLegal
      ? getStoreReadinessReport()
      : Promise.resolve(null),
  ]);

  const hoursEntries = await Promise.all(
    units.map(async (u) => [u.unitId, await getUnitHours(u.unitId)] as const),
  );
  const hoursByUnit: Record<string, UnitHourIntervalDto[]> =
    Object.fromEntries(hoursEntries);

  const [
    maxItemsPerOrder,
    maxOpenPerCustomer,
    confirmationMode,
    payAtStoreEnabled,
    pixEnabled,
    cardEnabled,
    pixProvider,
    cardProvider,
    pixTtlMinutes,
    cardMaxInstallments,
    cardMinInstallmentCents,
    cardStatementDescriptor,
  ] = await Promise.all([
    getSettingWithMeta("orders.maxItemsPerOrder", { fresh: true }),
    getSettingWithMeta("orders.maxOpenPerCustomer", { fresh: true }),
    getSettingWithMeta("orders.confirmationMode", { fresh: true }),
    getSettingWithMeta("payment.payAtStoreEnabled", { fresh: true }),
    getSettingWithMeta("payments.pix.enabled", { fresh: true }),
    getSettingWithMeta("payments.card.enabled", { fresh: true }),
    getSettingWithMeta("payments.pix.provider", { fresh: true }),
    getSettingWithMeta("payments.card.provider", { fresh: true }),
    getSettingWithMeta("payments.pixTtlMinutes", { fresh: true }),
    getSettingWithMeta("payments.card.maxInstallments", { fresh: true }),
    getSettingWithMeta("payments.card.minInstallmentCents", { fresh: true }),
    getSettingWithMeta("payments.card.statementDescriptor", { fresh: true }),
  ]);

  const paymentSettings: PaymentSettingsBundle = {
    payAtStoreEnabled,
    pixEnabled,
    cardEnabled,
    pixProvider,
    cardProvider,
    pixTtlMinutes,
    cardMaxInstallments,
    cardMinInstallmentCents,
    cardStatementDescriptor,
  };
  const paymentCredentials: ProviderCredentialsStatusDto =
    getPaymentCredentialsSummary();

  const checkoutEntries = await Promise.all(
    units.map(
      async (u) =>
        [
          u.unitId,
          await getSettingWithMeta("checkout.enabled", {
            unitId: u.unitId,
            fresh: true,
          }),
        ] as const,
    ),
  );
  const checkoutByUnit: Record<string, SettingRecordDto<boolean>> =
    Object.fromEntries(checkoutEntries);

  const checkoutReadinessEntries = await Promise.all(
    units.map(
      async (u) =>
        [u.unitId, await getUnitCheckoutReadinessReport(u.unitId)] as const,
    ),
  );
  const checkoutReadinessByUnit: Record<string, UnitCheckoutReadinessReport> =
    Object.fromEntries(checkoutReadinessEntries);

  const unitOrderEntries = await Promise.all(
    units.map(async (u) => {
      const [
        minAmountCents,
        confirmSlaMinutes,
        pendingExpiryHours,
        pickupHoldHours,
        paymentLinkTtlMinutes,
        notifyEmails,
      ] = await Promise.all([
        getSettingWithMeta("orders.minAmountCents", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("orders.confirmSlaMinutes", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("orders.pendingExpiryHours", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("orders.pickupHoldHours", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("orders.paymentLinkTtlMinutes", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("orders.notifyEmails", {
          unitId: u.unitId,
          fresh: true,
        }),
      ]);
      const bundle: UnitOrderSettingsBundle = {
        minAmountCents,
        confirmSlaMinutes,
        pendingExpiryHours,
        pickupHoldHours,
        paymentLinkTtlMinutes,
        notifyEmails,
      };
      return [u.unitId, bundle] as const;
    }),
  );
  const orderSettingsByUnit: Record<string, UnitOrderSettingsBundle> =
    Object.fromEntries(unitOrderEntries);

  const globalOrderSettings: GlobalOrderSettingsBundle = {
    maxItemsPerOrder,
    maxOpenPerCustomer,
    confirmationMode,
  };

  const deliveryAllowedIbgeCodes = await getSettingWithMeta(
    "delivery.allowedIbgeCodes",
    { fresh: true },
  );

  const deliveryEntries = await Promise.all(
    units.map(async (u) => {
      const [
        enabled,
        maxDistanceM,
        minFeeCents,
        freeAboveCents,
        leadTimeMinutes,
        cutoffMinutes,
      ] = await Promise.all([
        getSettingWithMeta("delivery.enabled", { unitId: u.unitId, fresh: true }),
        getSettingWithMeta("delivery.maxDistanceM", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("delivery.minFeeCents", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("delivery.freeAboveCents", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("delivery.leadTimeMinutes", {
          unitId: u.unitId,
          fresh: true,
        }),
        getSettingWithMeta("delivery.cutoffMinutes", {
          unitId: u.unitId,
          fresh: true,
        }),
      ]);
      const bundle: UnitDeliverySettingsBundle = {
        enabled,
        maxDistanceM,
        minFeeCents,
        freeAboveCents,
        leadTimeMinutes,
        cutoffMinutes,
      };
      return [u.unitId, bundle] as const;
    }),
  );
  const deliverySettingsByUnit: Record<string, UnitDeliverySettingsBundle> =
    Object.fromEntries(deliveryEntries);

  const deliveryConfigEntries = await Promise.all(
    units.map(async (u) => {
      if (!canManageDelivery) {
        return [u.unitId, { bands: [], rules: [] } as UnitDeliveryConfigDto] as const;
      }
      const res = await getUnitDeliveryConfig(actor, u.unitId);
      return [
        u.unitId,
        isOk(res) ? res.value : ({ bands: [], rules: [] } as UnitDeliveryConfigDto),
      ] as const;
    }),
  );
  const deliveryConfigByUnit: Record<string, UnitDeliveryConfigDto> =
    Object.fromEntries(deliveryConfigEntries);

  const storeLegal: StoreLegalSettingsBundle = {
    noticeBanner,
    legalName,
    cnpj,
    afe,
    sanitaryLicense,
    rtName,
    rtCrf,
    dpoEmail,
    termsVersion,
    privacyVersion,
    returnsVersion,
    cpfRetentionDays,
    indexingEnabled,
  };

  const stockSettings: StockSettingsBundle = {
    lowThreshold: stockLowThreshold,
    safetyMargin: stockSafetyMargin,
    reviewStaleDays: stockReviewStaleDays,
    bigChangeConfirmPct: stockBigChangeConfirmPct,
  };

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/configuracoes"
    >
      <SettingsConsole
        initialTab={initialTab}
        canManageLegal={canManageLegal}
        canManageUnits={canManageUnits}
        canManageStoreEnabled={canManageStoreEnabled}
        canManageCheckoutEnabled={canManageCheckoutEnabled}
        canManageStockSettings={canManageStockSettings}
        canManageOrderPolicy={canManageOrderPolicy}
        canManageConfirmationMode={canManageConfirmationMode}
        canManageOrderNotifications={canManageOrderNotifications}
        canManagePayments={canManagePayments}
        canManageDelivery={canManageDelivery}
        isAdmin={actor.isAdmin}
        storeLegal={storeLegal}
        stockSettings={stockSettings}
        globalOrderSettings={globalOrderSettings}
        orderSettingsByUnit={orderSettingsByUnit}
        checkoutReadinessByUnit={checkoutReadinessByUnit}
        paymentSettings={paymentSettings}
        paymentCredentials={paymentCredentials}
        deliveryAllowedIbgeCodes={deliveryAllowedIbgeCodes}
        deliverySettingsByUnit={deliverySettingsByUnit}
        deliveryConfigByUnit={deliveryConfigByUnit}
        storeEnabled={storeEnabled}
        checkoutByUnit={checkoutByUnit}
        units={units}
        hoursByUnit={hoursByUnit}
        closures={closures}
        readiness={readiness}
      />
    </AdminShell>
  );
}
