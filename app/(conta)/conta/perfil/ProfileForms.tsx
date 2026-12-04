"use client";

import { useActionState } from "react";
import { Badge, Button, FormField, Input, Table, Toast } from "@/app/_ui";
import type { CustomerSessionSummaryDto } from "@/modules/identity/dto";
import {
  changeCustomerPasswordAction,
  revokeCustomerSessionAction,
  updateProfileAction,
} from "./actions";

export function ProfileForms({
  profile,
  sessions,
}: {
  profile: { name: string; email: string; phone: string | null };
  sessions: CustomerSessionSummaryDto[];
}) {
  const [profState, profAction, isSavingProf] = useActionState(
    updateProfileAction,
    null,
  );
  const [pwdState, pwdAction, isChangingPwd] = useActionState(
    changeCustomerPasswordAction,
    null,
  );
  const [revState, revAction] = useActionState(
    revokeCustomerSessionAction,
    null,
  );

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Dados pessoais
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          E-mail cadastrado: <strong>{profile.email}</strong>
        </p>

        <form action={profAction} className="mt-4 space-y-4" noValidate>
          {profState?.ok ? (
            <Toast tone="brand" message={profState.value.message} />
          ) : null}
          {profState && !profState.ok ? (
            <Toast tone="danger" message={profState.error.message} />
          ) : null}

          <FormField id="profile-name" label="Nome completo">
            <Input
              id="profile-name"
              name="name"
              defaultValue={profile.name}
              required
            />
          </FormField>

          <FormField id="profile-phone" label="Telefone (opcional)">
            <Input
              id="profile-phone"
              name="phone"
              type="tel"
              defaultValue={profile.phone ?? ""}
            />
          </FormField>

          <Button type="submit" disabled={isSavingProf}>
            {isSavingProf ? "Salvando..." : "Salvar perfil"}
          </Button>
        </form>
      </section>

      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Alterar senha
        </h2>

        <form action={pwdAction} className="mt-4 space-y-4" noValidate>
          {pwdState?.ok ? (
            <Toast tone="brand" message={pwdState.value.message} />
          ) : null}
          {pwdState && !pwdState.ok ? (
            <Toast tone="danger" message={pwdState.error.message} />
          ) : null}

          <FormField id="cust-current-pwd" label="Senha atual">
            <Input
              id="cust-current-pwd"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
            />
          </FormField>

          <FormField
            id="cust-new-pwd"
            label="Nova senha (mínimo de 10 caracteres)"
          >
            <Input
              id="cust-new-pwd"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
            />
          </FormField>

          <Button type="submit" disabled={isChangingPwd}>
            {isChangingPwd ? "Atualizando..." : "Atualizar senha"}
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-ink">
          Sessões ativas ({sessions.length})
        </h2>
        {revState && !revState.ok ? (
          <Toast tone="danger" message={revState.error.message} />
        ) : null}

        <Table
          caption="Sessões ativas da conta"
          headers={["Sessão", "Dispositivo", "Ação"]}
        >
          {sessions.map((s) => (
            <tr key={s.id}>
              <td className="px-4 py-3 text-xs">
                {s.isCurrent ? (
                  <Badge tone="brand">Sessão atual</Badge>
                ) : (
                  <Badge tone="neutral">Outro dispositivo</Badge>
                )}
              </td>
              <td className="max-w-xs truncate px-4 py-3 text-xs text-ink-muted">
                {s.userAgent ?? "Navegador"}
              </td>
              <td className="px-4 py-3">
                <form action={revAction}>
                  <input type="hidden" name="sessionId" value={s.id} />
                  <Button type="submit" size="sm" variant="danger">
                    Revogar
                  </Button>
                </form>
              </td>
            </tr>
          ))}
        </Table>
      </section>
    </div>
  );
}
