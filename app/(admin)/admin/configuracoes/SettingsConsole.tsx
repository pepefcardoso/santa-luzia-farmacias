"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import {
  Badge,
  Button,
  FormField,
  Input,
  Select,
  Textarea,
  Toast,
} from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { UnitDeliveryConfigDto } from "@/modules/fulfillment/dto";
import type {
  PaymentProviderName,
  ProviderCredentialsStatusDto,
} from "@/modules/payments/dto";
import type {
  SettingRecordDto,
  StoreReadinessReport,
  UnitCheckoutReadinessReport,
  UnitClosureDto,
  UnitHourIntervalDto,
  UnitProfileDto,
} from "@/modules/settings/dto";
import {
  DeliverySettingsTab,
  type UnitDeliverySettingsBundle,
} from "./DeliverySettingsTab";
import {
  addUnitClosureAction,
  removeUnitClosureAction,
  saveCheckoutEnabledAction,
  saveGlobalOrderPolicyAction,
  savePaymentSettingsAction,
  saveStockSettingsAction,
  saveStoreEnabledAction,
  saveStoreLegalAction,
  saveUnitHoursAction,
  saveUnitOrderNotifyEmailsAction,
  saveUnitOrderPolicyAction,
  saveUnitProfileAction,
} from "./actions";
import {
  extractSettingsTabFromHref,
  resolveActiveSettingsTab,
  type SettingsTabId,
} from "./tabs";

type ActionUiState<T> = Result<T, { code: string; message: string }> | null;

const WEEKDAY_LABELS = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

export interface StoreLegalSettingsBundle {
  noticeBanner: SettingRecordDto<string | null>;
  legalName: SettingRecordDto<string | null>;
  cnpj: SettingRecordDto<string | null>;
  afe: SettingRecordDto<string | null>;
  sanitaryLicense: SettingRecordDto<string | null>;
  rtName: SettingRecordDto<string | null>;
  rtCrf: SettingRecordDto<string | null>;
  dpoEmail: SettingRecordDto<string | null>;
  termsVersion: SettingRecordDto<string>;
  privacyVersion: SettingRecordDto<string>;
  returnsVersion: SettingRecordDto<string>;
  cpfRetentionDays: SettingRecordDto<number>;
  indexingEnabled: SettingRecordDto<boolean>;
}

export interface StockSettingsBundle {
  lowThreshold: SettingRecordDto<number>;
  safetyMargin: SettingRecordDto<number>;
  reviewStaleDays: SettingRecordDto<number>;
  bigChangeConfirmPct: SettingRecordDto<number>;
}

export interface UnitOrderSettingsBundle {
  minAmountCents: SettingRecordDto<number>;
  confirmSlaMinutes: SettingRecordDto<number>;
  pendingExpiryHours: SettingRecordDto<number>;
  pickupHoldHours: SettingRecordDto<number>;
  paymentLinkTtlMinutes: SettingRecordDto<number>;
  notifyEmails: SettingRecordDto<string[]>;
}

export interface GlobalOrderSettingsBundle {
  maxItemsPerOrder: SettingRecordDto<number>;
  maxOpenPerCustomer: SettingRecordDto<number>;
  confirmationMode: SettingRecordDto<"manual" | "auto">;
}

export interface PaymentSettingsBundle {
  payAtStoreEnabled: SettingRecordDto<boolean>;
  pixEnabled: SettingRecordDto<boolean>;
  cardEnabled: SettingRecordDto<boolean>;
  pixProvider: SettingRecordDto<PaymentProviderName>;
  cardProvider: SettingRecordDto<PaymentProviderName>;
  pixTtlMinutes: SettingRecordDto<number>;
  cardMaxInstallments: SettingRecordDto<number>;
  cardMinInstallmentCents: SettingRecordDto<number>;
  cardStatementDescriptor: SettingRecordDto<string>;
}

export interface SettingsConsoleProps {
  initialTab?: SettingsTabId;
  canManageLegal: boolean;
  canManageUnits: boolean;
  canManageStoreEnabled: boolean;
  canManageCheckoutEnabled: boolean;
  canManageStockSettings: boolean;
  canManageOrderPolicy: boolean;
  canManageConfirmationMode: boolean;
  canManageOrderNotifications: boolean;
  canManagePayments: boolean;
  canManageDelivery: boolean;
  isAdmin: boolean;
  storeLegal: StoreLegalSettingsBundle;
  stockSettings: StockSettingsBundle;
  globalOrderSettings: GlobalOrderSettingsBundle;
  orderSettingsByUnit: Record<string, UnitOrderSettingsBundle>;
  checkoutReadinessByUnit: Record<string, UnitCheckoutReadinessReport>;
  paymentSettings: PaymentSettingsBundle;
  paymentCredentials: ProviderCredentialsStatusDto;
  deliveryAllowedIbgeCodes: SettingRecordDto<string[]>;
  deliverySettingsByUnit: Record<string, UnitDeliverySettingsBundle>;
  deliveryConfigByUnit: Record<string, UnitDeliveryConfigDto>;
  storeEnabled: SettingRecordDto<boolean>;
  checkoutByUnit: Record<string, SettingRecordDto<boolean>>;
  units: UnitProfileDto[];
  hoursByUnit: Record<string, UnitHourIntervalDto[]>;
  closures: UnitClosureDto[];
  readiness: StoreReadinessReport | null;
}

type TabId = SettingsTabId;

export function SettingsConsole({
  initialTab,
  canManageLegal,
  canManageUnits,
  canManageStoreEnabled,
  canManageCheckoutEnabled,
  canManageStockSettings,
  canManageOrderPolicy,
  canManageConfirmationMode,
  canManageOrderNotifications,
  canManagePayments,
  canManageDelivery,
  isAdmin,
  storeLegal,
  stockSettings,
  globalOrderSettings,
  orderSettingsByUnit,
  checkoutReadinessByUnit,
  paymentSettings,
  paymentCredentials,
  deliveryAllowedIbgeCodes,
  deliverySettingsByUnit,
  deliveryConfigByUnit,
  storeEnabled,
  checkoutByUnit,
  units,
  hoursByUnit,
  closures,
  readiness,
}: SettingsConsoleProps) {
  const availableTabs: Array<{ id: TabId; label: string }> = [];
  if (readiness) availableTabs.push({ id: "prontidao", label: "Prontidão" });
  if (canManageLegal) availableTabs.push({ id: "loja", label: "Loja e dados legais" });
  if (canManageUnits) availableTabs.push({ id: "unidades", label: "Unidades" });
  if (canManageUnits) availableTabs.push({ id: "horarios", label: "Horários e feriados" });
  if (canManageStockSettings) availableTabs.push({ id: "estoque", label: "Estoque" });
  if (canManageOrderPolicy || canManageCheckoutEnabled) {
    availableTabs.push({ id: "pedidos", label: "Pedidos" });
  }
  if (canManagePayments) {
    availableTabs.push({ id: "pagamentos", label: "Pagamentos" });
  }
  if (canManageDelivery) {
    availableTabs.push({ id: "entrega", label: "Entrega" });
  }
  if (canManageStoreEnabled || canManageCheckoutEnabled) {
    availableTabs.push({ id: "flags", label: "Flags" });
  }

  const availableTabIds = availableTabs.map((t) => t.id);
  const resolvedInitialTab = resolveActiveSettingsTab(
    initialTab,
    availableTabIds,
  );

  const [activeTab, setActiveTab] = useState<TabId>(resolvedInitialTab);
  const [lastInitialTab, setLastInitialTab] = useState<TabId | undefined>(
    initialTab,
  );
  if (initialTab !== lastInitialTab) {
    setLastInitialTab(initialTab);
    if (initialTab && availableTabIds.includes(initialTab)) {
      setActiveTab(initialTab);
    }
  }

  const handleSelectTab = (tab: TabId) => {
    if (availableTabIds.includes(tab)) {
      setActiveTab(tab);
    }
  };
  const [selectedUnitId, setSelectedUnitId] = useState<string>(
    units[0]?.unitId ?? "",
  );

  const selectedUnit =
    units.find((u) => u.unitId === selectedUnitId) ?? units[0] ?? null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink">
          Configurações
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Dados legais, unidades, horários de funcionamento, feriados e flags
          operacionais. Todas as alterações são auditadas.
        </p>
      </div>

      <nav
        aria-label="Seções de configurações"
        className="flex flex-wrap gap-2 border-b border-brand-200 pb-3"
      >
        {availableTabs.map((tab) => {
          const active = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
                active
                  ? "bg-brand-700 text-white"
                  : "bg-white text-ink hover:bg-brand-50"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === "prontidao" && readiness && (
        <ReadinessTab
          readiness={readiness}
          storeEnabled={storeEnabled.value}
          onSelectTab={handleSelectTab}
        />
      )}

      {activeTab === "loja" && canManageLegal && (
        <StoreLegalTab storeLegal={storeLegal} />
      )}

      {activeTab === "unidades" && canManageUnits && selectedUnit && (
        <UnitsTab
          units={units}
          selectedUnit={selectedUnit}
          onSelectUnit={setSelectedUnitId}
        />
      )}

      {activeTab === "horarios" && canManageUnits && selectedUnit && (
        <HoursAndClosuresTab
          key={selectedUnit.unitId}
          units={units}
          selectedUnit={selectedUnit}
          onSelectUnit={setSelectedUnitId}
          initialIntervals={hoursByUnit[selectedUnit.unitId] ?? []}
          closures={closures}
          isAdmin={isAdmin}
        />
      )}

      {activeTab === "estoque" && canManageStockSettings && (
        <StockSettingsTab stockSettings={stockSettings} />
      )}

      {activeTab === "pedidos" &&
        (canManageOrderPolicy || canManageCheckoutEnabled) &&
        selectedUnit && (
          <OrdersSettingsTab
            key={selectedUnit.unitId}
            units={units}
            selectedUnit={selectedUnit}
            onSelectUnit={setSelectedUnitId}
            canManageOrderPolicy={canManageOrderPolicy}
            canManageCheckoutEnabled={canManageCheckoutEnabled}
            canManageConfirmationMode={canManageConfirmationMode}
            canManageOrderNotifications={canManageOrderNotifications}
            unitSettings={orderSettingsByUnit[selectedUnit.unitId]!}
            globalSettings={globalOrderSettings}
            checkoutByUnit={checkoutByUnit}
            checkoutReadinessByUnit={checkoutReadinessByUnit}
          />
        )}

      {activeTab === "pagamentos" && canManagePayments && (
        <PaymentsSettingsTab
          paymentSettings={paymentSettings}
          paymentCredentials={paymentCredentials}
        />
      )}

      {activeTab === "entrega" && canManageDelivery && selectedUnit && (
        <DeliverySettingsTab
          key={selectedUnit.unitId}
          units={units}
          selectedUnit={selectedUnit}
          onSelectUnit={setSelectedUnitId}
          isAdmin={isAdmin}
          allowedIbgeCodes={deliveryAllowedIbgeCodes}
          unitSettings={deliverySettingsByUnit[selectedUnit.unitId]!}
          initialConfig={
            deliveryConfigByUnit[selectedUnit.unitId] ?? {
              bands: [],
              rules: [],
            }
          }
        />
      )}

      {activeTab === "flags" &&
        (canManageStoreEnabled || canManageCheckoutEnabled) && (
          <FlagsTab
            canManageStoreEnabled={canManageStoreEnabled}
            canManageCheckoutEnabled={canManageCheckoutEnabled}
            storeEnabled={storeEnabled}
            units={units}
            checkoutByUnit={checkoutByUnit}
          />
        )}
    </div>
  );
}

function StoreLegalTab({
  storeLegal,
}: {
  storeLegal: StoreLegalSettingsBundle;
}) {
  const [state, action, pending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(saveStoreLegalAction, null);

  return (
    <form
      action={action}
      className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
    >
      <h2 className="font-display text-lg font-bold text-ink">
        Dados legais e aviso global
      </h2>

      {state?.ok === false && (
        <Toast tone="danger" message={state.error.message} />
      )}
      {state?.ok === true && (
        <Toast tone="brand" message="Dados legais atualizados com sucesso." />
      )}

      <input type="hidden" name="noticeBannerVersion" value={storeLegal.noticeBanner.version} />
      <input type="hidden" name="legalNameVersion" value={storeLegal.legalName.version} />
      <input type="hidden" name="cnpjVersion" value={storeLegal.cnpj.version} />
      <input type="hidden" name="afeVersion" value={storeLegal.afe.version} />
      <input type="hidden" name="sanitaryLicenseVersion" value={storeLegal.sanitaryLicense.version} />
      <input type="hidden" name="rtNameVersion" value={storeLegal.rtName.version} />
      <input type="hidden" name="rtCrfVersion" value={storeLegal.rtCrf.version} />
      <input type="hidden" name="dpoEmailVersion" value={storeLegal.dpoEmail.version} />
      <input type="hidden" name="termsVersionVer" value={storeLegal.termsVersion.version} />
      <input type="hidden" name="privacyVersionVer" value={storeLegal.privacyVersion.version} />
      <input type="hidden" name="returnsVersionVer" value={storeLegal.returnsVersion.version} />
      <input
        type="hidden"
        name="cpfRetentionDaysVersion"
        value={storeLegal.cpfRetentionDays.version}
      />
      <input
        type="hidden"
        name="indexingEnabledVersion"
        value={storeLegal.indexingEnabled.version}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="legal-name" label="Razão social">
          <Input
            id="legal-name"
            name="legalName"
            defaultValue={storeLegal.legalName.value ?? ""}
            placeholder="Ex.: Farmácia Santa Luzia Ltda."
          />
        </FormField>
        <FormField id="legal-cnpj" label="CNPJ">
          <Input
            id="legal-cnpj"
            name="cnpj"
            defaultValue={storeLegal.cnpj.value ?? ""}
            placeholder="00.000.000/0001-00"
          />
        </FormField>
        <FormField id="legal-afe" label="AFE (Anvisa)">
          <Input
            id="legal-afe"
            name="afe"
            defaultValue={storeLegal.afe.value ?? ""}
          />
        </FormField>
        <FormField id="legal-license" label="Alvará sanitário">
          <Input
            id="legal-license"
            name="sanitaryLicense"
            defaultValue={storeLegal.sanitaryLicense.value ?? ""}
          />
        </FormField>
        <FormField id="legal-rt-name" label="Responsável Técnico (RT)">
          <Input
            id="legal-rt-name"
            name="rtName"
            defaultValue={storeLegal.rtName.value ?? ""}
          />
        </FormField>
        <FormField id="legal-rt-crf" label="CRF do RT">
          <Input
            id="legal-rt-crf"
            name="rtCrf"
            defaultValue={storeLegal.rtCrf.value ?? ""}
          />
        </FormField>
        <FormField id="legal-dpo-email" label="E-mail do encarregado (DPO / LGPD)">
          <Input
            id="legal-dpo-email"
            name="dpoEmail"
            type="email"
            defaultValue={storeLegal.dpoEmail.value ?? ""}
            placeholder="privacidade@santaluziafarmacias.com.br"
          />
        </FormField>
        <FormField
          id="privacy-cpf-retention-days"
          label="Retenção do CPF na nota (dias)"
          hint="Controla por quantos dias o CPF informado na nota fiscal é mantido após conclusão ou cancelamento do pedido (1 a 3650 dias)."
        >
          <Input
            id="privacy-cpf-retention-days"
            name="cpfRetentionDays"
            type="number"
            min={1}
            max={3650}
            step={1}
            defaultValue={storeLegal.cpfRetentionDays.value}
            required
          />
        </FormField>
      </div>

      <FormField id="notice-banner" label="Banner de aviso global (opcional)">
        <Textarea
          id="notice-banner"
          name="noticeBanner"
          rows={2}
          defaultValue={storeLegal.noticeBanner.value ?? ""}
          placeholder="Ex.: Atendimento em horário especial no feriado."
        />
      </FormField>

      <div className="grid gap-4 sm:grid-cols-3">
        <FormField id="terms-version" label="Versão dos Termos">
          <Input
            id="terms-version"
            name="termsVersion"
            defaultValue={storeLegal.termsVersion.value}
            required
          />
        </FormField>
        <FormField id="privacy-version" label="Versão da Privacidade">
          <Input
            id="privacy-version"
            name="privacyVersion"
            defaultValue={storeLegal.privacyVersion.value}
            required
          />
        </FormField>
        <FormField id="returns-version" label="Versão de Trocas">
          <Input
            id="returns-version"
            name="returnsVersion"
            defaultValue={storeLegal.returnsVersion.value}
            required
          />
        </FormField>
      </div>

      <div className="space-y-1 rounded-lg border border-brand-100 p-4">
        <label
          htmlFor="store-indexing-enabled"
          className="flex items-center gap-2 text-sm font-semibold text-ink"
        >
          <input
            id="store-indexing-enabled"
            name="indexingEnabled"
            type="checkbox"
            defaultChecked={storeLegal.indexingEnabled.value}
            className="h-4 w-4 rounded border-brand-300 text-brand-700"
          />
          Permitir indexação da vitrine por buscadores (store.indexingEnabled)
        </label>
        <p className="text-xs text-ink-muted">
          Desligado por padrão. Mantenha desligado durante o piloto fechado: a
          vitrine fica fora do sitemap e com noindex. Ligue somente no
          lançamento público, junto com o link da loja na landing.
        </p>
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Salvando..." : "Salvar dados legais"}
        </Button>
      </div>
    </form>
  );
}

function UnitsTab({
  units,
  selectedUnit,
  onSelectUnit,
}: {
  units: UnitProfileDto[];
  selectedUnit: UnitProfileDto;
  onSelectUnit: (unitId: string) => void;
}) {
  const [state, action, pending] = useActionState<
    ActionUiState<UnitProfileDto>,
    FormData
  >(saveUnitProfileAction, null);

  return (
    <div className="space-y-4">
      {units.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {units.map((u) => (
            <Button
              key={u.unitId}
              type="button"
              size="sm"
              variant={u.unitId === selectedUnit.unitId ? "primary" : "secondary"}
              onClick={() => onSelectUnit(u.unitId)}
            >
              {u.name}
            </Button>
          ))}
        </div>
      )}

      <form
        key={selectedUnit.unitId}
        action={action}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-ink">
            {selectedUnit.name}
          </h2>
          {selectedUnit.temporarilyClosed ? (
            <Badge tone="danger">Fechada temporariamente</Badge>
          ) : (
            <Badge tone="brand">Operação normal</Badge>
          )}
        </div>

        {state?.ok === false && (
          <Toast tone="danger" message={state.error.message} />
        )}
        {state?.ok === true && (
          <Toast tone="brand" message="Os dados da unidade foram salvos." />
        )}

        <input type="hidden" name="unitId" value={selectedUnit.unitId} />

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="unit-address" label="Endereço">
            <Input
              id="unit-address"
              name="addressLine"
              defaultValue={selectedUnit.addressLine}
              required
            />
          </FormField>
          <FormField id="unit-neighborhood" label="Bairro">
            <Input
              id="unit-neighborhood"
              name="neighborhood"
              defaultValue={selectedUnit.neighborhood}
              required
            />
          </FormField>
          <FormField id="unit-city" label="Cidade">
            <Input
              id="unit-city"
              name="city"
              defaultValue={selectedUnit.city}
              required
            />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="unit-state" label="UF">
              <Input
                id="unit-state"
                name="state"
                maxLength={2}
                defaultValue={selectedUnit.state}
                required
              />
            </FormField>
            <FormField id="unit-cep" label="CEP">
              <Input
                id="unit-cep"
                name="cep"
                defaultValue={selectedUnit.cep}
                required
              />
            </FormField>
          </div>
          <FormField id="unit-phone" label="Telefone (dígitos com DDI)">
            <Input
              id="unit-phone"
              name="phone"
              defaultValue={selectedUnit.phone}
              required
            />
          </FormField>
          <FormField id="unit-whatsapp" label="WhatsApp (dígitos com DDI)">
            <Input
              id="unit-whatsapp"
              name="whatsapp"
              defaultValue={selectedUnit.whatsapp}
              required
            />
          </FormField>
          <FormField id="unit-email" label="E-mail da unidade (opcional)">
            <Input
              id="unit-email"
              name="email"
              type="email"
              defaultValue={selectedUnit.email ?? ""}
            />
          </FormField>
          <FormField id="unit-cnpj" label="CNPJ da filial (opcional)">
            <Input
              id="unit-cnpj"
              name="cnpj"
              defaultValue={selectedUnit.cnpj ?? ""}
            />
          </FormField>
        </div>

        <div className="flex flex-wrap gap-6 pt-1">
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              name="pickupEnabled"
              defaultChecked={selectedUnit.pickupEnabled}
              className="h-4 w-4 rounded border-brand-300"
            />
            Retirada na loja habilitada
          </label>
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              name="deliveryEnabled"
              defaultChecked={selectedUnit.deliveryEnabled}
              className="h-4 w-4 rounded border-brand-300"
            />
            Entrega local habilitada
          </label>
        </div>

        <FormField id="unit-notes" label="Observações internas / aviso da unidade">
          <Textarea
            id="unit-notes"
            name="notes"
            rows={2}
            defaultValue={selectedUnit.notes ?? ""}
          />
        </FormField>

        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Salvando..." : "Salvar unidade"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function HoursAndClosuresTab({
  units,
  selectedUnit,
  onSelectUnit,
  initialIntervals,
  closures,
  isAdmin,
}: {
  units: UnitProfileDto[];
  selectedUnit: UnitProfileDto;
  onSelectUnit: (unitId: string) => void;
  initialIntervals: UnitHourIntervalDto[];
  closures: UnitClosureDto[];
  isAdmin: boolean;
}) {
  const [intervals, setIntervals] = useState<
    Array<{ weekday: number; opens: string; closes: string }>
  >(() =>
    initialIntervals.map((i) => ({
      weekday: i.weekday,
      opens: i.opens,
      closes: i.closes,
    })),
  );

  const [hoursState, hoursAction, hoursPending] = useActionState<
    ActionUiState<UnitHourIntervalDto[]>,
    FormData
  >(saveUnitHoursAction, null);

  const [closureState, closureAction, closurePending] = useActionState<
    ActionUiState<UnitClosureDto>,
    FormData
  >(addUnitClosureAction, null);

  const [removeState, removeAction, removePending] = useActionState<
    ActionUiState<{ deletedId: string }>,
    FormData
  >(removeUnitClosureAction, null);

  const [closedAllDay, setClosedAllDay] = useState(true);

  const unitClosures = closures.filter(
    (c) => c.unitId === null || c.unitId === selectedUnit.unitId,
  );

  return (
    <div className="space-y-6">
      {units.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {units.map((u) => (
            <Button
              key={u.unitId}
              type="button"
              size="sm"
              variant={u.unitId === selectedUnit.unitId ? "primary" : "secondary"}
              onClick={() => onSelectUnit(u.unitId)}
            >
              {u.name}
            </Button>
          ))}
        </div>
      )}

      <form
        action={hoursAction}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-ink">
            Horário semanal — {selectedUnit.shortName}
          </h2>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setIntervals((prev) => [
                ...prev,
                { weekday: 1, opens: "08:00", closes: "12:00" },
              ])
            }
          >
            + Adicionar faixa
          </Button>
        </div>

        {hoursState?.ok === false && (
          <Toast tone="danger" message={hoursState.error.message} />
        )}
        {hoursState?.ok === true && (
          <Toast tone="brand" message="Faixas semanais atualizadas." />
        )}

        <input type="hidden" name="unitId" value={selectedUnit.unitId} />
        <input
          type="hidden"
          name="intervalsJson"
          value={JSON.stringify(intervals)}
        />

        <div className="space-y-2">
          {intervals.map((slot, idx) => (
            <div
              key={`${slot.weekday}-${slot.opens}-${idx}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-brand-100 bg-surface-muted/40 p-2.5"
            >
              <select
                aria-label="Dia da semana"
                value={slot.weekday}
                onChange={(e) => {
                  const nextDay = Number(e.target.value);
                  setIntervals((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, weekday: nextDay } : item,
                    ),
                  );
                }}
                className="rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-sm text-ink"
              >
                {WEEKDAY_LABELS.map((label, dayIdx) => (
                  <option key={label} value={dayIdx}>
                    {label}
                  </option>
                ))}
              </select>

              <input
                type="time"
                aria-label="Abertura"
                value={slot.opens}
                onChange={(e) => {
                  const val = e.target.value;
                  setIntervals((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, opens: val } : item,
                    ),
                  );
                }}
                className="rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-sm text-ink"
              />
              <span className="text-xs text-ink-muted">até</span>
              <input
                type="time"
                aria-label="Fechamento"
                value={slot.closes}
                onChange={(e) => {
                  const val = e.target.value;
                  setIntervals((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, closes: val } : item,
                    ),
                  );
                }}
                className="rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-sm text-ink"
              />

              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  setIntervals((prev) => prev.filter((_, i) => i !== idx))
                }
              >
                Remover
              </Button>
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={hoursPending}>
            {hoursPending ? "Salvando..." : "Salvar horários"}
          </Button>
        </div>
      </form>

      <div className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Feriados e exceções
        </h2>

        {closureState?.ok === false && (
          <Toast tone="danger" message={closureState.error.message} />
        )}
        {removeState?.ok === false && (
          <Toast tone="danger" message={removeState.error.message} />
        )}

        <form action={closureAction} className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="closure-unit"
              className="block text-sm font-medium text-ink"
            >
              Escopo
            </label>
            <select
              id="closure-unit"
              name="unitId"
              defaultValue={selectedUnit.unitId}
              className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
            >
              {isAdmin && <option value="all">Todas as unidades</option>}
              {units.map((u) => (
                <option key={u.unitId} value={u.unitId}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>

          <FormField id="closure-date" label="Data">
            <Input id="closure-date" name="date" type="date" required />
          </FormField>

          <FormField id="closure-reason" label="Motivo">
            <Input
              id="closure-reason"
              name="reason"
              placeholder="Ex.: Feriado municipal"
              required
            />
          </FormField>

          <div className="flex items-end pb-2">
            <label className="inline-flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                name="closedAllDay"
                checked={closedAllDay}
                onChange={(e) => setClosedAllDay(e.target.checked)}
                className="h-4 w-4 rounded border-brand-300"
              />
              Fechado o dia todo
            </label>
          </div>

          {!closedAllDay && (
            <>
              <FormField id="closure-opens" label="Abre às">
                <Input id="closure-opens" name="opens" type="time" required />
              </FormField>
              <FormField id="closure-closes" label="Fecha às">
                <Input id="closure-closes" name="closes" type="time" required />
              </FormField>
            </>
          )}

          <div className="sm:col-span-2 flex justify-end">
            <Button type="submit" disabled={closurePending}>
              {closurePending ? "Adicionando..." : "Adicionar exceção"}
            </Button>
          </div>
        </form>

        {unitClosures.length > 0 && (
          <ul className="divide-y divide-brand-100 border-t border-brand-100 pt-3">
            {unitClosures.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"
              >
                <div>
                  <strong className="text-ink">{c.date}</strong> — {c.reason}{" "}
                  <span className="text-ink-muted">
                    (
                    {c.opens && c.closes
                      ? `${c.opens} às ${c.closes}`
                      : "Fechado o dia todo"}
                    {c.unitId === null ? " · Todas as unidades" : ""})
                  </span>
                </div>
                {(c.unitId !== null || isAdmin) && (
                  <form action={removeAction}>
                    <input type="hidden" name="closureId" value={c.id} />
                    <input type="hidden" name="unitId" value={c.unitId ?? ""} />
                    <Button
                      type="submit"
                      size="sm"
                      variant="ghost"
                      disabled={removePending}
                    >
                      Remover
                    </Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function FlagsTab({
  canManageStoreEnabled,
  canManageCheckoutEnabled,
  storeEnabled,
  units,
  checkoutByUnit,
}: {
  canManageStoreEnabled: boolean;
  canManageCheckoutEnabled: boolean;
  storeEnabled: SettingRecordDto<boolean>;
  units: UnitProfileDto[];
  checkoutByUnit: Record<string, SettingRecordDto<boolean>>;
}) {
  const [storeState, storeAction, storePending] = useActionState<
    ActionUiState<SettingRecordDto<boolean>>,
    FormData
  >(saveStoreEnabledAction, null);

  const [checkoutState, checkoutAction, checkoutPending] = useActionState<
    ActionUiState<SettingRecordDto<boolean>>,
    FormData
  >(saveCheckoutEnabledAction, null);

  return (
    <div className="space-y-4">
      {canManageStoreEnabled && (
        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-ink">
                Loja online (`store.enabled`)
              </h2>
              <p className="text-sm text-ink-muted">
                Kill switch global da vitrine e loja online. Somente
                administradores podem alterar.
              </p>
            </div>
            <Badge tone={storeEnabled.value ? "brand" : "warning"}>
              {storeEnabled.value ? "Ativa" : "Desativada"}
            </Badge>
          </div>

          {storeState?.ok === false && (
            <Toast tone="danger" message={storeState.error.message} />
          )}

          <form action={storeAction} className="flex items-center gap-3">
            <input
              type="hidden"
              name="enabled"
              value={String(!storeEnabled.value)}
            />
            <input
              type="hidden"
              name="expectedVersion"
              value={storeEnabled.version}
            />
            <Button
              type="submit"
              variant={storeEnabled.value ? "danger" : "primary"}
              disabled={storePending}
            >
              {storeEnabled.value ? "Desativar loja" : "Ativar loja"}
            </Button>
          </form>
        </section>
      )}

      {canManageCheckoutEnabled && (
        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-ink">
              Checkout por unidade (`checkout.enabled`)
            </h2>
            <p className="text-sm text-ink-muted">
              Habilita ou suspende a criação de pedidos para cada unidade.
            </p>
          </div>

          {checkoutState?.ok === false && (
            <Toast tone="danger" message={checkoutState.error.message} />
          )}

          <div className="divide-y divide-brand-100">
            {units.map((u) => {
              const rec = checkoutByUnit[u.unitId];
              const enabled = rec?.value ?? false;
              const version = rec?.scope === "unit" ? rec.version : 0;

              return (
                <div
                  key={u.unitId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-ink">
                      {u.name}
                    </span>
                    <Badge tone={enabled ? "brand" : "warning"}>
                      {enabled ? "Checkout ativo" : "Checkout pausado"}
                    </Badge>
                  </div>
                  <form action={checkoutAction}>
                    <input type="hidden" name="unitId" value={u.unitId} />
                    <input
                      type="hidden"
                      name="enabled"
                      value={String(!enabled)}
                    />
                    <input
                      type="hidden"
                      name="expectedVersion"
                      value={version}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant={enabled ? "secondary" : "primary"}
                      disabled={checkoutPending}
                    >
                      {enabled ? "Pausar checkout" : "Ativar checkout"}
                    </Button>
                  </form>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

function StockSettingsTab({
  stockSettings,
}: {
  stockSettings: StockSettingsBundle;
}) {
  const [state, action, pending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(saveStockSettingsAction, null);

  return (
    <form
      action={action}
      className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
    >
      <div>
        <h2 className="font-display text-lg font-bold text-ink">
          Parâmetros de estoque
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          Configurações globais de disponibilidade na vitrine e revisão de
          estoque. A margem de segurança aplica-se apenas à vitrine pública.
        </p>
      </div>

      {state?.ok === false && (
        <Toast tone="danger" message={state.error.message} />
      )}
      {state?.ok === true && (
        <Toast
          tone="brand"
          message="Parâmetros de estoque atualizados com sucesso."
        />
      )}

      <input
        type="hidden"
        name="lowThresholdVersion"
        value={stockSettings.lowThreshold.version}
      />
      <input
        type="hidden"
        name="safetyMarginVersion"
        value={stockSettings.safetyMargin.version}
      />
      <input
        type="hidden"
        name="reviewStaleDaysVersion"
        value={stockSettings.reviewStaleDays.version}
      />
      <input
        type="hidden"
        name="bigChangeConfirmPctVersion"
        value={stockSettings.bigChangeConfirmPct.version}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="stock-low-threshold"
          label="Limite de estoque baixo (`stock.lowThreshold`)"
        >
          <Input
            id="stock-low-threshold"
            name="lowThreshold"
            type="number"
            min={0}
            max={1000}
            defaultValue={stockSettings.lowThreshold.value}
            required
          />
        </FormField>

        <FormField
          id="stock-safety-margin"
          label="Margem de segurança da vitrine (`stock.safetyMargin`)"
        >
          <Input
            id="stock-safety-margin"
            name="safetyMargin"
            type="number"
            min={0}
            max={100}
            defaultValue={stockSettings.safetyMargin.value}
            required
          />
        </FormField>

        <FormField
          id="stock-review-stale"
          label="Dias sem contagem para revisão (`stock.reviewStaleDays`)"
        >
          <Input
            id="stock-review-stale"
            name="reviewStaleDays"
            type="number"
            min={1}
            max={365}
            defaultValue={stockSettings.reviewStaleDays.value}
            required
          />
        </FormField>

        <FormField
          id="stock-big-change-pct"
          label="Variação (%) que exige confirmação (`stock.bigChangeConfirmPct`)"
        >
          <Input
            id="stock-big-change-pct"
            name="bigChangeConfirmPct"
            type="number"
            min={10}
            max={1000}
            defaultValue={stockSettings.bigChangeConfirmPct.value}
            required
          />
        </FormField>
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Salvando..." : "Salvar parâmetros de estoque"}
        </Button>
      </div>
    </form>
  );
}

function ReadinessTab({
  readiness,
  storeEnabled,
  onSelectTab,
}: {
  readiness: StoreReadinessReport;
  storeEnabled: boolean;
  onSelectTab: (tab: TabId) => void;
}) {
  return (
    <div className="space-y-6">
      {storeEnabled && !readiness.ready && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900"
        >
          <p className="font-semibold">
            Alerta de prontidão com a loja ativa
          </p>
          <p className="mt-1">
            A loja online continua ligada para não interromper o atendimento em
            andamento, mas há pendências obrigatórias em vermelho abaixo.
            Regularize os itens assim que possível.
          </p>
        </div>
      )}

      <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-ink">
              Requisitos obrigatórios para ligar a loja
            </h2>
            <p className="text-sm text-ink-muted">
              Todos os itens abaixo precisam estar verdes para habilitar{" "}
              <code>store.enabled</code>.
            </p>
          </div>
          <Badge tone={readiness.ready ? "brand" : "danger"}>
            {readiness.ready ? "Pronta para ligar" : "Pendências bloqueantes"}
          </Badge>
        </div>

        <ul className="divide-y divide-brand-100">
          {readiness.blockers.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-start justify-between gap-3 py-3"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Badge tone={item.ok ? "brand" : "danger"}>
                    {item.ok ? "OK" : "Pendente"}
                  </Badge>
                  <span className="text-sm font-semibold text-ink">
                    {item.label}
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{item.detail}</p>
              </div>
              {!item.ok && (() => {
                const targetTab = extractSettingsTabFromHref(item.fixHref);
                return (
                  <Link
                    href={item.fixHref}
                    onClick={
                      targetTab ? () => onSelectTab(targetTab) : undefined
                    }
                    className="text-xs font-semibold text-brand-700 hover:underline"
                  >
                    {item.fixLabel} →
                  </Link>
                );
              })()}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-ink">
            Avisos operacionais (não bloqueantes)
          </h2>
          <p className="text-sm text-ink-muted">
            Recomendações de segurança e operação que não impedem ligar a loja.
          </p>
        </div>

        <ul className="divide-y divide-brand-100">
          {readiness.warnings.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-start justify-between gap-3 py-3"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Badge tone={item.ok ? "brand" : "warning"}>
                    {item.ok ? "OK" : "Aviso"}
                  </Badge>
                  <span className="text-sm font-semibold text-ink">
                    {item.label}
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{item.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-brand-200/80 bg-white p-5 shadow-xs">
        <div className="mb-3">
          <h2 className="font-display text-base font-semibold text-ink">
            Recursos pós-V1 (feature flags)
          </h2>
          <p className="text-sm text-ink-muted">
            Na V1 (retirada com pagamento na loja), estes recursos permanecem
            desligados por design e não bloqueiam a abertura da loja.
          </p>
        </div>

        <ul className="divide-y divide-brand-100">
          {readiness.featureFlags.map((item) => {
            const isOffByDesign = item.detail.startsWith("Desligado");
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 py-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Badge tone={isOffByDesign ? "neutral" : "brand"}>
                      {isOffByDesign ? "Desligado por design" : "Ativo (pós-V1)"}
                    </Badge>
                    <span className="text-sm font-semibold text-ink">
                      {item.label}
                    </span>
                  </div>
                  <p className="text-xs text-ink-muted">{item.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function OrdersSettingsTab({
  units,
  selectedUnit,
  onSelectUnit,
  canManageOrderPolicy,
  canManageCheckoutEnabled,
  canManageConfirmationMode,
  canManageOrderNotifications,
  unitSettings,
  globalSettings,
  checkoutByUnit,
  checkoutReadinessByUnit,
}: {
  units: UnitProfileDto[];
  selectedUnit: UnitProfileDto;
  onSelectUnit: (unitId: string) => void;
  canManageOrderPolicy: boolean;
  canManageCheckoutEnabled: boolean;
  canManageConfirmationMode: boolean;
  canManageOrderNotifications: boolean;
  unitSettings: UnitOrderSettingsBundle;
  globalSettings: GlobalOrderSettingsBundle;
  checkoutByUnit: Record<string, SettingRecordDto<boolean>>;
  checkoutReadinessByUnit: Record<string, UnitCheckoutReadinessReport>;
}) {
  const [unitPolicyState, unitPolicyAction, unitPolicyPending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(saveUnitOrderPolicyAction, null);
  const [notifyState, notifyAction, notifyPending] = useActionState<
    ActionUiState<SettingRecordDto<unknown>>,
    FormData
  >(saveUnitOrderNotifyEmailsAction, null);
  const [globalState, globalAction, globalPending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(saveGlobalOrderPolicyAction, null);
  const [checkoutState, checkoutAction, checkoutPending] = useActionState<
    ActionUiState<SettingRecordDto<unknown>>,
    FormData
  >(saveCheckoutEnabledAction, null);

  return (
    <div className="space-y-6">
      {canManageCheckoutEnabled && (
        <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Checkout por unidade (<code>checkout.enabled</code>)
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Para ativar pedidos online em uma unidade, ela precisa ter perfil
              e horários completos e ao menos uma revisão de estoque registrada.
            </p>
          </div>

          {checkoutState?.ok === false && (
            <Toast tone="danger" message={checkoutState.error.message} />
          )}
          {checkoutState?.ok === true && (
            <Toast
              tone="brand"
              message="Status de checkout da unidade atualizado."
            />
          )}

          <div className="divide-y divide-brand-100">
            {units.map((u) => {
              const rec = checkoutByUnit[u.unitId];
              const enabled = rec?.value ?? false;
              const version = rec?.scope === "unit" ? rec.version : 0;
              const readiness = checkoutReadinessByUnit[u.unitId];

              return (
                <div key={u.unitId} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {u.name}
                      </span>
                      <Badge tone={enabled ? "brand" : "warning"}>
                        {enabled ? "Checkout ativo" : "Checkout pausado"}
                      </Badge>
                      {readiness && (
                        <Badge tone={readiness.ready ? "brand" : "danger"}>
                          {readiness.ready
                            ? "Pronta para checkout"
                            : "Pendências de prontidão"}
                        </Badge>
                      )}
                    </div>
                    <form action={checkoutAction}>
                      <input type="hidden" name="unitId" value={u.unitId} />
                      <input
                        type="hidden"
                        name="enabled"
                        value={String(!enabled)}
                      />
                      <input
                        type="hidden"
                        name="expectedVersion"
                        value={version}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant={enabled ? "secondary" : "primary"}
                        disabled={checkoutPending}
                      >
                        {enabled ? "Pausar checkout" : "Ativar checkout"}
                      </Button>
                    </form>
                  </div>

                  {readiness && (
                    <ul className="space-y-1 text-xs text-ink-muted">
                      {readiness.blockers.map((b) => (
                        <li key={b.id} className="flex items-center gap-2">
                          <Badge tone={b.ok ? "brand" : "danger"}>
                            {b.ok ? "OK" : "Pendente"}
                          </Badge>
                          <span>{b.label}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {canManageOrderPolicy && (
        <form
          action={unitPolicyAction}
          className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">
                Política de pedidos da unidade
              </h2>
              <p className="mt-1 text-sm text-ink-muted">
                SLA de confirmação (em minutos úteis), prazos de expiração e
                valor mínimo.
              </p>
            </div>
            {units.length > 1 && (
              <div className="flex gap-2">
                {units.map((u) => (
                  <Button
                    key={u.unitId}
                    type="button"
                    size="sm"
                    variant={
                      u.unitId === selectedUnit.unitId ? "primary" : "secondary"
                    }
                    onClick={() => onSelectUnit(u.unitId)}
                  >
                    {u.shortName}
                  </Button>
                ))}
              </div>
            )}
          </div>

          {unitPolicyState?.ok === false && (
            <Toast tone="danger" message={unitPolicyState.error.message} />
          )}
          {unitPolicyState?.ok === true && (
            <Toast
              tone="brand"
              message="Política de pedidos da unidade salva com sucesso."
            />
          )}

          <input type="hidden" name="unitId" value={selectedUnit.unitId} />
          <input
            type="hidden"
            name="minAmountCentsVersion"
            value={
              unitSettings.minAmountCents.scope === "unit"
                ? unitSettings.minAmountCents.version
                : 0
            }
          />
          <input
            type="hidden"
            name="confirmSlaMinutesVersion"
            value={
              unitSettings.confirmSlaMinutes.scope === "unit"
                ? unitSettings.confirmSlaMinutes.version
                : 0
            }
          />
          <input
            type="hidden"
            name="pendingExpiryHoursVersion"
            value={
              unitSettings.pendingExpiryHours.scope === "unit"
                ? unitSettings.pendingExpiryHours.version
                : 0
            }
          />
          <input
            type="hidden"
            name="pickupHoldHoursVersion"
            value={
              unitSettings.pickupHoldHours.scope === "unit"
                ? unitSettings.pickupHoldHours.version
                : 0
            }
          />
          <input
            type="hidden"
            name="paymentLinkTtlMinutesVersion"
            value={
              unitSettings.paymentLinkTtlMinutes.scope === "unit"
                ? unitSettings.paymentLinkTtlMinutes.version
                : 0
            }
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="orders-min-amount"
              label="Valor mínimo em centavos (orders.minAmountCents)"
            >
              <Input
                id="orders-min-amount"
                name="minAmountCents"
                type="number"
                min={0}
                defaultValue={unitSettings.minAmountCents.value}
                required
              />
            </FormField>

            <FormField
              id="orders-sla-minutes"
              label="SLA de confirmação em minutos úteis (orders.confirmSlaMinutes)"
            >
              <Input
                id="orders-sla-minutes"
                name="confirmSlaMinutes"
                type="number"
                min={1}
                max={1440}
                defaultValue={unitSettings.confirmSlaMinutes.value}
                required
              />
            </FormField>

            <FormField
              id="orders-pending-expiry"
              label="Expiração de pendentes em horas (orders.pendingExpiryHours)"
            >
              <Input
                id="orders-pending-expiry"
                name="pendingExpiryHours"
                type="number"
                min={1}
                max={168}
                defaultValue={unitSettings.pendingExpiryHours.value}
                required
              />
            </FormField>

            <FormField
              id="orders-pickup-hold"
              label="Prazo de reserva para retirada em horas (orders.pickupHoldHours)"
            >
              <Input
                id="orders-pickup-hold"
                name="pickupHoldHours"
                type="number"
                min={1}
                max={720}
                defaultValue={unitSettings.pickupHoldHours.value}
                required
              />
            </FormField>

            <FormField
              id="orders-payment-link-ttl"
              label="Validade do link de pagamento em minutos (orders.paymentLinkTtlMinutes)"
            >
              <Input
                id="orders-payment-link-ttl"
                name="paymentLinkTtlMinutes"
                type="number"
                min={5}
                max={10080}
                defaultValue={unitSettings.paymentLinkTtlMinutes.value}
                required
              />
            </FormField>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={unitPolicyPending}>
              {unitPolicyPending
                ? "Salvando..."
                : `Salvar política de ${selectedUnit.shortName}`}
            </Button>
          </div>
        </form>
      )}

      {canManageOrderNotifications && (
        <form
          action={notifyAction}
          className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
        >
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              E-mails de alerta de novos pedidos ({selectedUnit.shortName})
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Um e-mail por linha (<code>orders.notifyEmails</code>).
            </p>
          </div>

          {notifyState?.ok === false && (
            <Toast tone="danger" message={notifyState.error.message} />
          )}
          {notifyState?.ok === true && (
            <Toast
              tone="brand"
              message="Lista de e-mails de alerta atualizada."
            />
          )}

          <input type="hidden" name="unitId" value={selectedUnit.unitId} />
          <input
            type="hidden"
            name="notifyEmailsVersion"
            value={
              unitSettings.notifyEmails.scope === "unit"
                ? unitSettings.notifyEmails.version
                : 0
            }
          />

          <FormField id="orders-notify-emails" label="E-mails internos">
            <Textarea
              id="orders-notify-emails"
              name="notifyEmailsText"
              rows={3}
              defaultValue={unitSettings.notifyEmails.value.join("\n")}
              placeholder="atendimento@farmacia.com.br"
            />
          </FormField>

          <div className="flex justify-end">
            <Button type="submit" disabled={notifyPending}>
              {notifyPending ? "Salvando..." : "Salvar e-mails de alerta"}
            </Button>
          </div>
        </form>
      )}

      {canManageConfirmationMode && (
        <form
          action={globalAction}
          className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
        >
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Parâmetros globais de pedidos
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Limites globais de carrinho e modo de confirmação (administrador).
            </p>
          </div>

          {globalState?.ok === false && (
            <Toast tone="danger" message={globalState.error.message} />
          )}
          {globalState?.ok === true && (
            <Toast
              tone="brand"
              message="Parâmetros globais de pedidos atualizados."
            />
          )}

          <input
            type="hidden"
            name="maxItemsPerOrderVersion"
            value={globalSettings.maxItemsPerOrder.version}
          />
          <input
            type="hidden"
            name="maxOpenPerCustomerVersion"
            value={globalSettings.maxOpenPerCustomer.version}
          />
          <input
            type="hidden"
            name="confirmationModeVersion"
            value={globalSettings.confirmationMode.version}
          />

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField
              id="orders-max-items"
              label="Máx. itens por pedido (orders.maxItemsPerOrder)"
            >
              <Input
                id="orders-max-items"
                name="maxItemsPerOrder"
                type="number"
                min={1}
                max={200}
                defaultValue={globalSettings.maxItemsPerOrder.value}
                required
              />
            </FormField>

            <FormField
              id="orders-max-open"
              label="Máx. pedidos em aberto (orders.maxOpenPerCustomer)"
            >
              <Input
                id="orders-max-open"
                name="maxOpenPerCustomer"
                type="number"
                min={1}
                max={50}
                defaultValue={globalSettings.maxOpenPerCustomer.value}
                required
              />
            </FormField>

            <FormField
              id="orders-confirmation-mode"
              label="Modo de confirmação (orders.confirmationMode)"
            >
              <Select
                id="orders-confirmation-mode"
                name="confirmationMode"
                defaultValue={globalSettings.confirmationMode.value}
              >
                <option value="manual">Manual pela equipe</option>
                <option value="auto">Automático</option>
              </Select>
            </FormField>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={globalPending}>
              {globalPending ? "Salvando..." : "Salvar parâmetros globais"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function PaymentsSettingsTab({
  paymentSettings,
  paymentCredentials,
}: {
  paymentSettings: PaymentSettingsBundle;
  paymentCredentials: ProviderCredentialsStatusDto;
}) {
  const [state, action, pending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(savePaymentSettingsAction, null);

  const providerOptions: Array<{
    value: PaymentProviderName;
    label: string;
    configured: boolean;
  }> = [
    {
      value: "pagbank",
      label: "PagBank",
      configured: paymentCredentials.pagbank,
    },
    {
      value: "cielo",
      label: "Cielo",
      configured: paymentCredentials.cielo,
    },
    ...(!paymentCredentials.isProduction
      ? [
          {
            value: "fake" as const,
            label: "Fake (ambiente de testes)",
            configured: paymentCredentials.fake,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <div>
          <h2 className="font-display text-lg font-bold text-ink">
            Status das credenciais de provedores
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            As credenciais são lidas exclusivamente das variáveis de ambiente do
            servidor e nunca são exibidas ou salvas no banco de dados.
          </p>
        </div>

        <ul className="divide-y divide-brand-100">
          {providerOptions.map((prov) => (
            <li
              key={prov.value}
              className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
            >
              <span className="text-sm font-semibold text-ink">
                {prov.label}
              </span>
              <Badge tone={prov.configured ? "brand" : "warning"}>
                {prov.configured
                  ? "Credenciais configuradas"
                  : "Credenciais pendentes"}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

      <form
        action={action}
        className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <div>
          <h2 className="font-display text-lg font-bold text-ink">
            Pagamentos online
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Defina métodos habilitados, provedor por método e validade do QR
            Code Pix. Habilitar Pix ou cartão exige credenciais configuradas no
            provedor selecionado.
          </p>
        </div>

        {state?.ok === false && (
          <Toast tone="danger" message={state.error.message} />
        )}
        {state?.ok === true && (
          <Toast
            tone="brand"
            message="Configurações de pagamentos salvas com sucesso."
          />
        )}

        <input
          type="hidden"
          name="payAtStoreEnabledVersion"
          value={paymentSettings.payAtStoreEnabled.version}
        />
        <input
          type="hidden"
          name="pixEnabledVersion"
          value={paymentSettings.pixEnabled.version}
        />
        <input
          type="hidden"
          name="cardEnabledVersion"
          value={paymentSettings.cardEnabled.version}
        />
        <input
          type="hidden"
          name="pixProviderVersion"
          value={paymentSettings.pixProvider.version}
        />
        <input
          type="hidden"
          name="cardProviderVersion"
          value={paymentSettings.cardProvider.version}
        />
        <input
          type="hidden"
          name="pixTtlMinutesVersion"
          value={paymentSettings.pixTtlMinutes.version}
        />
        <input
          type="hidden"
          name="cardMaxInstallmentsVersion"
          value={paymentSettings.cardMaxInstallments.version}
        />
        <input
          type="hidden"
          name="cardMinInstallmentCentsVersion"
          value={paymentSettings.cardMinInstallmentCents.version}
        />
        <input
          type="hidden"
          name="cardStatementDescriptorVersion"
          value={paymentSettings.cardStatementDescriptor.version}
        />

        <div className="space-y-2 rounded-lg border border-brand-100 p-4">
          <label
            htmlFor="payments-pay-at-store-enabled"
            className="flex items-center gap-2 text-sm font-semibold text-ink"
          >
            <input
              id="payments-pay-at-store-enabled"
              name="payAtStoreEnabled"
              type="checkbox"
              defaultChecked={paymentSettings.payAtStoreEnabled.value}
              className="h-4 w-4 rounded border-brand-300 text-brand-700"
            />
            Habilitar pagamento na retirada na loja (payment.payAtStoreEnabled)
          </label>
          <p className="text-xs text-ink-muted">
            Permite que o cliente pague no balcão ao retirar o pedido (dinheiro,
            Pix ou cartão). Se todas as formas de pagamento estiverem
            desativadas, o checkout fica bloqueado.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3 rounded-lg border border-brand-100 p-4">
            <label
              htmlFor="payments-pix-enabled"
              className="flex items-center gap-2 text-sm font-semibold text-ink"
            >
              <input
                id="payments-pix-enabled"
                name="pixEnabled"
                type="checkbox"
                defaultChecked={paymentSettings.pixEnabled.value}
                className="h-4 w-4 rounded border-brand-300 text-brand-700"
              />
              Habilitar Pix online (payments.pix.enabled)
            </label>

            <FormField
              id="payments-pix-provider"
              label="Provedor Pix (payments.pix.provider)"
            >
              <Select
                id="payments-pix-provider"
                name="pixProvider"
                defaultValue={paymentSettings.pixProvider.value}
              >
                {providerOptions.map((prov) => (
                  <option key={prov.value} value={prov.value}>
                    {prov.label}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField
              id="payments-pix-ttl"
              label="Validade do Pix em minutos (payments.pixTtlMinutes)"
            >
              <Input
                id="payments-pix-ttl"
                name="pixTtlMinutes"
                type="number"
                min={5}
                max={1440}
                defaultValue={paymentSettings.pixTtlMinutes.value}
                required
              />
            </FormField>
          </div>

          <div className="space-y-3 rounded-lg border border-brand-100 p-4">
            <label
              htmlFor="payments-card-enabled"
              className="flex items-center gap-2 text-sm font-semibold text-ink"
            >
              <input
                id="payments-card-enabled"
                name="cardEnabled"
                type="checkbox"
                defaultChecked={paymentSettings.cardEnabled.value}
                className="h-4 w-4 rounded border-brand-300 text-brand-700"
              />
              Habilitar cartão online (payments.card.enabled)
            </label>

            <FormField
              id="payments-card-provider"
              label="Provedor cartão (payments.card.provider)"
            >
              <Select
                id="payments-card-provider"
                name="cardProvider"
                defaultValue={paymentSettings.cardProvider.value}
              >
                {providerOptions.map((prov) => (
                  <option key={prov.value} value={prov.value}>
                    {prov.label}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField
              id="payments-card-max-installments"
              label="Máximo de parcelas sem juros (payments.card.maxInstallments)"
            >
              <Input
                id="payments-card-max-installments"
                name="cardMaxInstallments"
                type="number"
                min={1}
                max={12}
                defaultValue={paymentSettings.cardMaxInstallments.value}
                required
              />
            </FormField>

            <FormField
              id="payments-card-min-installment-cents"
              label="Parcela mínima em centavos (payments.card.minInstallmentCents)"
            >
              <Input
                id="payments-card-min-installment-cents"
                name="cardMinInstallmentCents"
                type="number"
                min={100}
                max={100000}
                defaultValue={paymentSettings.cardMinInstallmentCents.value}
                required
              />
            </FormField>

            <FormField
              id="payments-card-statement-descriptor"
              label="Descrição na fatura (máx. 13 chars, payments.card.statementDescriptor)"
            >
              <Input
                id="payments-card-statement-descriptor"
                name="cardStatementDescriptor"
                type="text"
                maxLength={13}
                defaultValue={paymentSettings.cardStatementDescriptor.value}
                required
              />
            </FormField>
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Salvando..." : "Salvar configurações de pagamentos"}
          </Button>
        </div>
      </form>
    </div>
  );
}
