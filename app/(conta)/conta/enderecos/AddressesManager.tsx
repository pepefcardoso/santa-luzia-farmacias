"use client";

import { useActionState } from "react";
import { Badge, Button, Checkbox, FormField, Input, Toast } from "@/app/_ui";
import type { CustomerAddressDto } from "@/modules/identity/dto";
import {
  createAddressAction,
  deleteAddressAction,
  updateAddressAction,
} from "./actions";

export function AddressesManager({
  addresses,
}: {
  addresses: CustomerAddressDto[];
}) {
  const [createState, createAction, isCreating] = useActionState(
    createAddressAction,
    null,
  );
  const [updateState, updateAction] = useActionState(updateAddressAction, null);
  const [deleteState, deleteAction] = useActionState(deleteAddressAction, null);

  const errorMessage =
    (createState && !createState.ok && createState.error.message) ||
    (updateState && !updateState.ok && updateState.error.message) ||
    (deleteState && !deleteState.ok && deleteState.error.message) ||
    null;

  return (
    <div className="space-y-8">
      {errorMessage ? <Toast tone="danger" message={errorMessage} /> : null}
      {createState?.ok ? (
        <Toast tone="brand" message="Endereço cadastrado com sucesso." />
      ) : null}

      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Novo endereço (máx. 5)
        </h2>

        <form
          action={createAction}
          className="mt-4 grid gap-4 sm:grid-cols-2"
          noValidate
        >
          <FormField id="addr-label" label="Rótulo">
            <Input
              id="addr-label"
              name="label"
              placeholder="Casa, Trabalho..."
              required
            />
          </FormField>

          <FormField id="addr-cep" label="CEP">
            <Input
              id="addr-cep"
              name="cep"
              placeholder="88701-000"
              required
            />
          </FormField>

          <FormField id="addr-street" label="Rua / Avenida">
            <Input id="addr-street" name="street" required />
          </FormField>

          <FormField id="addr-number" label="Número">
            <Input id="addr-number" name="number" required />
          </FormField>

          <FormField id="addr-complement" label="Complemento (opcional)">
            <Input id="addr-complement" name="complement" />
          </FormField>

          <FormField id="addr-neighborhood" label="Bairro">
            <Input id="addr-neighborhood" name="neighborhood" required />
          </FormField>

          <FormField id="addr-city" label="Cidade">
            <Input id="addr-city" name="city" defaultValue="Tubarão" required />
          </FormField>

          <FormField id="addr-reference" label="Ponto de referência (opcional)">
            <Input id="addr-reference" name="reference" />
          </FormField>

          <div className="sm:col-span-2">
            <Checkbox
              id="addr-default"
              name="isDefault"
              label="Definir como endereço padrão"
            />
          </div>

          <div className="sm:col-span-2">
            <Button
              type="submit"
              disabled={isCreating || addresses.length >= 5}
            >
              {isCreating ? "Salvando..." : "Salvar endereço"}
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-ink">
          Endereços salvos ({addresses.length}/5)
        </h2>

        {addresses.length === 0 ? (
          <p className="rounded-xl border border-brand-200 bg-white p-4 text-sm text-ink-muted">
            Nenhum endereço cadastrado ainda.
          </p>
        ) : (
          <div className="space-y-3">
            {addresses.map((addr) => (
              <article
                key={addr.id}
                className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-brand-200 bg-white p-4 shadow-sm"
              >
                <div className="space-y-1 text-sm">
                  <div className="flex items-center gap-2">
                    <strong className="text-ink">{addr.label}</strong>
                    {addr.isDefault ? (
                      <Badge tone="brand">Padrão</Badge>
                    ) : null}
                  </div>
                  <p className="text-ink-muted">
                    {addr.street}, {addr.number}
                    {addr.complement ? ` — ${addr.complement}` : ""}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {addr.neighborhood} · {addr.city} · CEP {addr.cep}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {!addr.isDefault ? (
                    <form action={updateAction}>
                      <input type="hidden" name="addressId" value={addr.id} />
                      <input type="hidden" name="label" value={addr.label} />
                      <input type="hidden" name="cep" value={addr.cep} />
                      <input type="hidden" name="street" value={addr.street} />
                      <input type="hidden" name="number" value={addr.number} />
                      <input
                        type="hidden"
                        name="complement"
                        value={addr.complement ?? ""}
                      />
                      <input
                        type="hidden"
                        name="neighborhood"
                        value={addr.neighborhood}
                      />
                      <input type="hidden" name="city" value={addr.city} />
                      <input
                        type="hidden"
                        name="reference"
                        value={addr.reference ?? ""}
                      />
                      <input type="hidden" name="isDefault" value="true" />
                      <Button type="submit" size="sm" variant="secondary">
                        Tornar padrão
                      </Button>
                    </form>
                  ) : null}

                  <form action={deleteAction}>
                    <input type="hidden" name="addressId" value={addr.id} />
                    <Button type="submit" size="sm" variant="danger">
                      Excluir
                    </Button>
                  </form>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
