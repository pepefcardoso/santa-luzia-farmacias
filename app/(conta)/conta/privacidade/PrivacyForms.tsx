"use client";

import { useActionState } from "react";
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  Table,
  Toast,
} from "@/app/_ui";
import type { ConsentDto, PrivacyRequestDto } from "@/modules/privacy/dto";
import {
  deleteAccountAction,
  submitPrivacyRequestAction,
  updateMarketingConsentAction,
} from "./actions";

export function PrivacyForms({
  consents,
  requests,
}: {
  consents: ConsentDto[];
  requests: PrivacyRequestDto[];
}) {
  const [mktState, mktAction, isUpdatingMkt] = useActionState(
    updateMarketingConsentAction,
    null,
  );
  const [reqState, reqAction, isSubmittingReq] = useActionState(
    submitPrivacyRequestAction,
    null,
  );
  const [delState, delAction, isDeleting] = useActionState(
    deleteAccountAction,
    null,
  );

  const latestMarketing = consents.find((c) => c.purpose === "marketing_email");

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Preferências de comunicação
        </h2>
        <form action={mktAction} className="mt-4 space-y-4">
          {mktState?.ok ? (
            <Toast tone="brand" message="Preferência atualizada." />
          ) : null}
          {mktState && !mktState.ok ? (
            <Toast tone="danger" message={mktState.error.message} />
          ) : null}

          <Checkbox
            id="marketing-consent"
            name="granted"
            label="Receber novidades e ofertas por e-mail"
            defaultChecked={Boolean(latestMarketing?.granted)}
          />

          <div>
            <Button type="submit" variant="secondary" disabled={isUpdatingMkt}>
              {isUpdatingMkt ? "Salvando..." : "Salvar preferência"}
            </Button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Exportação de dados (LGPD)
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          Solicite uma cópia dos dados pessoais mantidos pela farmácia.
        </p>

        <form action={reqAction} className="mt-4 space-y-3">
          {reqState?.ok ? (
            <Toast
              tone="brand"
              message="Solicitação registrada com sucesso."
            />
          ) : null}
          {reqState && !reqState.ok ? (
            <Toast tone="danger" message={reqState.error.message} />
          ) : null}
          <input type="hidden" name="type" value="export" />
          <Button type="submit" variant="secondary" disabled={isSubmittingReq}>
            {isSubmittingReq ? "Enviando..." : "Solicitar exportação de dados"}
          </Button>
        </form>

        {requests.length > 0 ? (
          <div className="mt-4">
            <Table
              caption="Solicitações de privacidade"
              headers={["Tipo", "Status", "Data"]}
            >
              {requests.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2 text-xs font-medium">
                    {r.type === "export" ? "Exportação" : "Exclusão"}
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={r.status === "done" ? "brand" : "neutral"}>
                      {r.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-2 text-xs text-ink-muted">
                    {new Date(r.requestedAt).toLocaleDateString("pt-BR")}
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-accent-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-accent-900">
          Excluir minha conta
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          Esta ação anonimiza seus dados cadastrais, remove seus endereços e
          encerra todas as sessões imediatamente.
        </p>

        <form action={delAction} className="mt-4 space-y-4" noValidate>
          {delState && !delState.ok ? (
            <Toast tone="danger" message={delState.error.message} />
          ) : null}

          <FormField id="delete-current-pwd" label="Confirme sua senha atual">
            <Input
              id="delete-current-pwd"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
            />
          </FormField>

          <FormField
            id="delete-confirmation"
            label='Digite "EXCLUIR" para confirmar'
          >
            <Input
              id="delete-confirmation"
              name="confirmation"
              placeholder="EXCLUIR"
              required
            />
          </FormField>

          <Button type="submit" variant="danger" disabled={isDeleting}>
            {isDeleting ? "Excluindo conta..." : "Excluir minha conta"}
          </Button>
        </form>
      </section>
    </div>
  );
}
