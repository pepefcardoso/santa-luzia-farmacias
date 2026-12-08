"use client";

import { useActionState, useState } from "react";
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  Select,
  Toast,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import type { Result } from "@/lib/result";
import type {
  DeliveryFeeBandDto,
  DeliverySlotRuleDto,
  ReplaceDeliverySlotRulesOutputDto,
  UnitDeliveryConfigDto,
} from "@/modules/fulfillment/dto";
import type { SettingRecordDto, UnitProfileDto } from "@/modules/settings/dto";
import {
  saveDeliveryAllowedIbgeAction,
  saveDeliveryFeeBandsAction,
  saveDeliverySettingsAction,
  saveDeliverySlotRulesAction,
} from "./actions";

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

export interface UnitDeliverySettingsBundle {
  enabled: SettingRecordDto<boolean>;
  maxDistanceM: SettingRecordDto<number>;
  minFeeCents: SettingRecordDto<number>;
  freeAboveCents: SettingRecordDto<number | null>;
  leadTimeMinutes: SettingRecordDto<number>;
  cutoffMinutes: SettingRecordDto<number>;
}

interface EditableBand {
  key: string;
  maxDistanceM: string;
  feeCents: string;
}

interface EditableSlotRule {
  key: string;
  weekday: number;
  starts: string;
  ends: string;
  slotMinutes: string;
  capacity: string;
}

function unitVersion(record: SettingRecordDto<unknown>): number {
  return record.scope === "unit" ? record.version : 0;
}

function formatCentsHint(raw: number | null): string {
  if (raw === null || !Number.isSafeInteger(raw) || raw < 0) {
    return "Desativado (deixe vazio para nunca conceder frete grátis)";
  }
  return `Equivale a ${formatBrl(cents(raw))}`;
}

export function DeliverySettingsTab({
  units,
  selectedUnit,
  onSelectUnit,
  isAdmin,
  allowedIbgeCodes,
  unitSettings,
  initialConfig,
}: {
  units: UnitProfileDto[];
  selectedUnit: UnitProfileDto;
  onSelectUnit: (unitId: string) => void;
  isAdmin: boolean;
  allowedIbgeCodes: SettingRecordDto<string[]>;
  unitSettings: UnitDeliverySettingsBundle;
  initialConfig: UnitDeliveryConfigDto;
}) {
  const [settingsState, settingsAction, settingsPending] = useActionState<
    ActionUiState<{ saved: boolean }>,
    FormData
  >(async (_prev, formData) => saveDeliverySettingsAction(formData), null);

  const [ibgeState, ibgeAction, ibgePending] = useActionState<
    ActionUiState<SettingRecordDto<unknown>>,
    FormData
  >(async (_prev, formData) => saveDeliveryAllowedIbgeAction(formData), null);

  const [bands, setBands] = useState<EditableBand[]>(() =>
    initialConfig.bands.map((b, idx) => ({
      key: b.id || `band-${idx}`,
      maxDistanceM: String(b.maxDistanceM),
      feeCents: String(b.feeCents),
    })),
  );

  const [bandsState, bandsAction, bandsPending] = useActionState<
    ActionUiState<DeliveryFeeBandDto[]>,
    FormData
  >(async (_prev, formData) => {
    const res = await saveDeliveryFeeBandsAction(formData);
    if (res.ok) {
      setBands(
        res.value.map((b, idx) => ({
          key: b.id || `band-saved-${idx}`,
          maxDistanceM: String(b.maxDistanceM),
          feeCents: String(b.feeCents),
        })),
      );
    }
    return res;
  }, null);

  const [rules, setRules] = useState<EditableSlotRule[]>(() =>
    initialConfig.rules.map((r, idx) => ({
      key: r.id || `rule-${idx}`,
      weekday: r.weekday,
      starts: r.starts,
      ends: r.ends,
      slotMinutes: String(r.slotMinutes),
      capacity: String(r.capacity),
    })),
  );

  const [rulesState, rulesAction, rulesPending] = useActionState<
    ActionUiState<ReplaceDeliverySlotRulesOutputDto>,
    FormData
  >(async (_prev, formData) => {
    const res = await saveDeliverySlotRulesAction(formData);
    if (res.ok) {
      setRules(
        res.value.rules.map((r: DeliverySlotRuleDto, idx: number) => ({
          key: r.id || `rule-saved-${idx}`,
          weekday: r.weekday,
          starts: r.starts,
          ends: r.ends,
          slotMinutes: String(r.slotMinutes),
          capacity: String(r.capacity),
        })),
      );
    }
    return res;
  }, null);

  const serializedBands = JSON.stringify(
    bands.map((b, index) => ({
      maxDistanceM: Number(b.maxDistanceM),
      feeCents: Number(b.feeCents),
      sort: index,
    })),
  );

  const serializedRules = JSON.stringify(
    rules.map((r) => ({
      weekday: r.weekday,
      starts: r.starts,
      ends: r.ends,
      slotMinutes: Number(r.slotMinutes),
      capacity: Number(r.capacity),
    })),
  );

  const moveBand = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= bands.length) return;
    setBands((prev) => {
      const next = [...prev];
      const current = next[index]!;
      next[index] = next[target]!;
      next[target] = current;
      return next;
    });
  };

  const settingsError =
    settingsState && !settingsState.ok ? settingsState.error.message : undefined;
  const bandsError =
    bandsState && !bandsState.ok ? bandsState.error.message : undefined;
  const rulesError =
    rulesState && !rulesState.ok ? rulesState.error.message : undefined;
  const ibgeError =
    ibgeState && !ibgeState.ok ? ibgeState.error.message : undefined;

  return (
    <div className="space-y-6">
      {units.length > 1 && (
        <section className="rounded-xl border border-brand-200 bg-white p-4">
          <FormField id="delivery-unit-select" label="Unidade">
            <Select
              id="delivery-unit-select"
              value={selectedUnit.unitId}
              onChange={(e) => onSelectUnit(e.target.value)}
            >
              {units.map((u) => (
                <option key={u.unitId} value={u.unitId}>
                  {u.name}
                </option>
              ))}
            </Select>
          </FormField>
        </section>
      )}

      {/* 1. Configurações gerais de entrega da unidade */}
      <section className="rounded-xl border border-brand-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Entrega — {selectedUnit.shortName}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Configure disponibilidade, raio máximo, frete mínimo, frete grátis,
              antecedência e corte diário desta unidade.
            </p>
          </div>
          <Badge tone={unitSettings.enabled.value ? "brand" : "neutral"}>
            {unitSettings.enabled.value ? "Ativa" : "Desativada"}
          </Badge>
        </div>

        <form action={settingsAction} className="mt-4 space-y-4">
          <input type="hidden" name="unitId" value={selectedUnit.unitId} />
          <input
            type="hidden"
            name="enabledVersion"
            value={unitVersion(unitSettings.enabled)}
          />
          <input
            type="hidden"
            name="maxDistanceMVersion"
            value={unitVersion(unitSettings.maxDistanceM)}
          />
          <input
            type="hidden"
            name="minFeeCentsVersion"
            value={unitVersion(unitSettings.minFeeCents)}
          />
          <input
            type="hidden"
            name="freeAboveCentsVersion"
            value={unitVersion(unitSettings.freeAboveCents)}
          />
          <input
            type="hidden"
            name="leadTimeMinutesVersion"
            value={unitVersion(unitSettings.leadTimeMinutes)}
          />
          <input
            type="hidden"
            name="cutoffMinutesVersion"
            value={unitVersion(unitSettings.cutoffMinutes)}
          />

          <Checkbox
            id="delivery-enabled"
            name="enabled"
            defaultChecked={unitSettings.enabled.value}
            label="Habilitar entrega em domicílio nesta unidade (delivery.enabled)"
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="delivery-max-distance-m"
              label="Distância máxima em metros (delivery.maxDistanceM)"
              hint="Ex.: 5000 para 5 km. Deve ser coberta pela última faixa de frete."
            >
              <Input
                id="delivery-max-distance-m"
                name="maxDistanceM"
                type="number"
                min={0}
                max={100000}
                step={1}
                defaultValue={unitSettings.maxDistanceM.value}
                aria-invalid={Boolean(settingsError)}
                aria-describedby={
                  settingsError
                    ? "delivery-settings-error"
                    : "delivery-max-distance-m-hint"
                }
                required
              />
            </FormField>

            <FormField
              id="delivery-min-fee-cents"
              label="Frete mínimo em centavos (delivery.minFeeCents)"
              hint={formatCentsHint(unitSettings.minFeeCents.value)}
            >
              <Input
                id="delivery-min-fee-cents"
                name="minFeeCents"
                type="number"
                min={0}
                max={1000000}
                step={1}
                defaultValue={unitSettings.minFeeCents.value}
                aria-invalid={Boolean(settingsError)}
                aria-describedby={
                  settingsError
                    ? "delivery-settings-error"
                    : "delivery-min-fee-cents-hint"
                }
                required
              />
            </FormField>

            <FormField
              id="delivery-free-above-cents"
              label="Frete grátis a partir de (centavos, opcional)"
              hint={formatCentsHint(unitSettings.freeAboveCents.value)}
            >
              <Input
                id="delivery-free-above-cents"
                name="freeAboveCents"
                type="number"
                min={0}
                max={10000000}
                step={1}
                defaultValue={
                  unitSettings.freeAboveCents.value === null
                    ? ""
                    : String(unitSettings.freeAboveCents.value)
                }
                aria-invalid={Boolean(settingsError)}
                aria-describedby={
                  settingsError
                    ? "delivery-settings-error"
                    : "delivery-free-above-cents-hint"
                }
              />
            </FormField>

            <FormField
              id="delivery-lead-time-minutes"
              label="Antecedência mínima em minutos (delivery.leadTimeMinutes)"
              hint="Tempo mínimo entre o pedido e o início da janela."
            >
              <Input
                id="delivery-lead-time-minutes"
                name="leadTimeMinutes"
                type="number"
                min={0}
                max={1440}
                step={1}
                defaultValue={unitSettings.leadTimeMinutes.value}
                aria-invalid={Boolean(settingsError)}
                aria-describedby={
                  settingsError
                    ? "delivery-settings-error"
                    : "delivery-lead-time-minutes-hint"
                }
                required
              />
            </FormField>

            <FormField
              id="delivery-cutoff-minutes"
              label="Corte diário em minutos (delivery.cutoffMinutes)"
              hint="Minutos antes do fim do expediente sem janelas para o mesmo dia."
            >
              <Input
                id="delivery-cutoff-minutes"
                name="cutoffMinutes"
                type="number"
                min={0}
                max={1440}
                step={1}
                defaultValue={unitSettings.cutoffMinutes.value}
                aria-invalid={Boolean(settingsError)}
                aria-describedby={
                  settingsError
                    ? "delivery-settings-error"
                    : "delivery-cutoff-minutes-hint"
                }
                required
              />
            </FormField>
          </div>

          {settingsError && (
            <div id="delivery-settings-error">
              <Toast tone="danger" message={settingsError} />
            </div>
          )}
          {settingsState?.ok && (
            <Toast
              tone="brand"
              message="Configurações de entrega salvas com sucesso."
            />
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={settingsPending}>
              {settingsPending
                ? "Salvando..."
                : `Salvar configurações de entrega (${selectedUnit.shortName})`}
            </Button>
          </div>
        </form>
      </section>

      {/* 2. Faixas de frete por distância */}
      <section className="rounded-xl border border-brand-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Faixas de frete por distância
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Cadastre limites superiores estritamente crescentes (em metros) até a
              distância máxima configurada, sem lacunas nem sobreposição.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              setBands((prev) => [
                ...prev,
                {
                  key: `band-new-${Date.now()}-${prev.length}`,
                  maxDistanceM: "",
                  feeCents: "0",
                },
              ])
            }
          >
            Adicionar faixa
          </Button>
        </div>

        <form action={bandsAction} className="mt-4 space-y-4">
          <input type="hidden" name="unitId" value={selectedUnit.unitId} />
          <input type="hidden" name="bandsJson" value={serializedBands} />

          {bands.length === 0 ? (
            <p className="rounded-lg border border-dashed border-brand-200 bg-surface p-4 text-sm text-ink-muted">
              Nenhuma faixa de frete cadastrada para esta unidade.
            </p>
          ) : (
            <div className="space-y-3">
              {bands.map((band, index) => (
                <div
                  key={band.key}
                  className="grid gap-3 rounded-lg border border-brand-200 bg-surface p-3 sm:grid-cols-12 sm:items-end"
                >
                  <div className="sm:col-span-4">
                    <FormField
                      id={`band-distance-${index}`}
                      label={`Faixa ${index + 1}: até (m)`}
                    >
                      <Input
                        id={`band-distance-${index}`}
                        type="number"
                        min={1}
                        max={100000}
                        step={1}
                        value={band.maxDistanceM}
                        aria-invalid={Boolean(bandsError)}
                        aria-describedby={
                          bandsError ? "delivery-bands-error" : undefined
                        }
                        onChange={(e) =>
                          setBands((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, maxDistanceM: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-4">
                    <FormField
                      id={`band-fee-${index}`}
                      label={`Faixa ${index + 1}: valor (centavos)`}
                    >
                      <Input
                        id={`band-fee-${index}`}
                        type="number"
                        min={0}
                        max={1000000}
                        step={1}
                        value={band.feeCents}
                        aria-invalid={Boolean(bandsError)}
                        aria-describedby={
                          bandsError ? "delivery-bands-error" : undefined
                        }
                        onChange={(e) =>
                          setBands((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, feeCents: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="flex flex-wrap gap-2 sm:col-span-4 sm:justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={index === 0}
                      aria-label={`Subir faixa ${index + 1}`}
                      onClick={() => moveBand(index, -1)}
                    >
                      Subir
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={index === bands.length - 1}
                      aria-label={`Descer faixa ${index + 1}`}
                      onClick={() => moveBand(index, 1)}
                    >
                      Descer
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      aria-label={`Remover faixa ${index + 1}`}
                      onClick={() =>
                        setBands((prev) => prev.filter((_, idx) => idx !== index))
                      }
                    >
                      Remover
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {bandsError && (
            <div id="delivery-bands-error">
              <Toast tone="danger" message={bandsError} />
            </div>
          )}
          {bandsState?.ok && (
            <Toast tone="brand" message="Faixas de frete salvas com sucesso." />
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={bandsPending}>
              {bandsPending ? "Salvando..." : "Salvar faixas de frete"}
            </Button>
          </div>
        </form>
      </section>

      {/* 3. Regras de janelas de entrega */}
      <section className="rounded-xl border border-brand-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Regras de janelas de entrega
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Defina os dias da semana, intervalos, duração de cada slot e capacidade
              máxima por slot.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              setRules((prev) => [
                ...prev,
                {
                  key: `rule-new-${Date.now()}-${prev.length}`,
                  weekday: 1,
                  starts: "09:00",
                  ends: "12:00",
                  slotMinutes: "60",
                  capacity: "2",
                },
              ])
            }
          >
            Adicionar janela
          </Button>
        </div>

        <form action={rulesAction} className="mt-4 space-y-4">
          <input type="hidden" name="unitId" value={selectedUnit.unitId} />
          <input type="hidden" name="rulesJson" value={serializedRules} />

          {rules.length === 0 ? (
            <p className="rounded-lg border border-dashed border-brand-200 bg-surface p-4 text-sm text-ink-muted">
              Nenhuma regra de janela cadastrada para esta unidade.
            </p>
          ) : (
            <div className="space-y-3">
              {rules.map((rule, index) => (
                <div
                  key={rule.key}
                  className="grid gap-3 rounded-lg border border-brand-200 bg-surface p-3 sm:grid-cols-12 sm:items-end"
                >
                  <div className="sm:col-span-3">
                    <FormField
                      id={`rule-weekday-${index}`}
                      label={`Janela ${index + 1}: dia`}
                    >
                      <Select
                        id={`rule-weekday-${index}`}
                        value={String(rule.weekday)}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, weekday: Number(e.target.value) }
                                : item,
                            ),
                          )
                        }
                      >
                        {WEEKDAY_LABELS.map((label, dayIdx) => (
                          <option key={label} value={dayIdx}>
                            {label}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                  </div>

                  <div className="sm:col-span-2">
                    <FormField
                      id={`rule-starts-${index}`}
                      label="Início (HH:MM)"
                    >
                      <Input
                        id={`rule-starts-${index}`}
                        type="time"
                        value={rule.starts}
                        aria-invalid={Boolean(rulesError)}
                        aria-describedby={
                          rulesError ? "delivery-rules-error" : undefined
                        }
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, starts: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-2">
                    <FormField id={`rule-ends-${index}`} label="Fim (HH:MM)">
                      <Input
                        id={`rule-ends-${index}`}
                        type="time"
                        value={rule.ends}
                        aria-invalid={Boolean(rulesError)}
                        aria-describedby={
                          rulesError ? "delivery-rules-error" : undefined
                        }
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, ends: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-2">
                    <FormField
                      id={`rule-slot-minutes-${index}`}
                      label="Slot (min)"
                    >
                      <Input
                        id={`rule-slot-minutes-${index}`}
                        type="number"
                        min={1}
                        max={720}
                        step={1}
                        value={rule.slotMinutes}
                        aria-invalid={Boolean(rulesError)}
                        aria-describedby={
                          rulesError ? "delivery-rules-error" : undefined
                        }
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, slotMinutes: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-2">
                    <FormField id={`rule-capacity-${index}`} label="Capacidade">
                      <Input
                        id={`rule-capacity-${index}`}
                        type="number"
                        min={1}
                        max={500}
                        step={1}
                        value={rule.capacity}
                        aria-invalid={Boolean(rulesError)}
                        aria-describedby={
                          rulesError ? "delivery-rules-error" : undefined
                        }
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, capacity: e.target.value }
                                : item,
                            ),
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-1 sm:flex sm:justify-end">
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      aria-label={`Remover janela ${index + 1}`}
                      onClick={() =>
                        setRules((prev) => prev.filter((_, idx) => idx !== index))
                      }
                    >
                      Remover
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {rulesError && (
            <div id="delivery-rules-error">
              <Toast tone="danger" message={rulesError} />
            </div>
          )}

          {rulesState?.ok && (
            <div className="space-y-2">
              <Toast
                tone="brand"
                message="Regras de janela salvas com sucesso."
              />
              {rulesState.value.warnings.length > 0 && (
                <div
                  role="status"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                >
                  <p className="font-semibold">
                    Atenção — janelas fora do horário da unidade:
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {rulesState.value.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={rulesPending}>
              {rulesPending ? "Salvando..." : "Salvar regras de janela"}
            </Button>
          </div>
        </form>
      </section>

      {/* 4. Códigos IBGE permitidos (global — somente admin) */}
      {isAdmin && (
        <section className="rounded-xl border border-brand-200 bg-white p-5">
          <h2 className="font-display text-lg font-bold text-ink">
            Municípios atendidos (somente administrador)
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Códigos IBGE de 7 dígitos autorizados para entrega (global). Padrão:
            4218707 (Tubarão — confirmar em fonte oficial).
          </p>

          <form action={ibgeAction} className="mt-4 space-y-4">
            <input
              type="hidden"
              name="expectedVersion"
              value={allowedIbgeCodes.version}
            />

            <FormField
              id="delivery-allowed-ibge-codes"
              label="Códigos IBGE permitidos (delivery.allowedIbgeCodes)"
              hint="Separe múltiplos códigos por vírgula. Ex.: 4218707"
              error={ibgeError}
            >
              <Input
                id="delivery-allowed-ibge-codes"
                name="codesText"
                type="text"
                defaultValue={allowedIbgeCodes.value.join(", ")}
                aria-invalid={Boolean(ibgeError)}
                aria-describedby={
                  ibgeError
                    ? "delivery-allowed-ibge-codes-error"
                    : "delivery-allowed-ibge-codes-hint"
                }
                required
              />
            </FormField>

            {ibgeState?.ok && (
              <Toast
                tone="brand"
                message="Códigos IBGE salvos com sucesso."
              />
            )}

            <div className="flex justify-end">
              <Button type="submit" disabled={ibgePending}>
                {ibgePending ? "Salvando..." : "Salvar códigos IBGE"}
              </Button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
