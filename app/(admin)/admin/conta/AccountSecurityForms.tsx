"use client";

import { useActionState } from "react";
import { Button, FormField, Input, Toast } from "@/app/_ui";
import type { StaffPushStatusDto } from "@/modules/notifications/dto";
import {
  changeOwnPasswordAction,
  regenerateBackupCodesAction,
  revokeOtherSessionsAction,
} from "./actions";
import { PushAlertsSection } from "./PushAlertsSection";

export function AccountSecurityForms({
  pushStatus,
}: {
  pushStatus?: StaffPushStatusDto;
}) {
  const [pwdState, pwdAction, isChangingPwd] = useActionState(
    changeOwnPasswordAction,
    null,
  );
  const [backupState, backupAction, isRegenerating] = useActionState(
    regenerateBackupCodesAction,
    null,
  );
  const [sessionsState, sessionsAction, isRevoking] = useActionState(
    revokeOtherSessionsAction,
    null,
  );

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section
        aria-labelledby="change-pwd-heading"
        className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="change-pwd-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Trocar senha
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Exige sua senha atual e encerra automaticamente outras sessões ativas.
        </p>

        <form action={pwdAction} className="mt-4 space-y-4" noValidate>
          {pwdState?.ok ? (
            <Toast tone="brand" message={pwdState.value.message} />
          ) : null}
          {pwdState && !pwdState.ok ? (
            <Toast tone="danger" message={pwdState.error.message} />
          ) : null}

          <FormField id="current-password" label="Senha atual">
            <Input
              id="current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
            />
          </FormField>

          <FormField
            id="new-password"
            label="Nova senha (mínimo de 12 caracteres)"
          >
            <Input
              id="new-password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
            />
          </FormField>

          <Button type="submit" disabled={isChangingPwd}>
            {isChangingPwd ? "Salvando..." : "Atualizar senha"}
          </Button>
        </form>
      </section>

      <section
        aria-labelledby="backup-codes-heading"
        className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="backup-codes-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Códigos de recuperação 2FA
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Gerar novos códigos invalida imediatamente os anteriores.
        </p>

        <form action={backupAction} className="mt-4 space-y-4" noValidate>
          {backupState && !backupState.ok ? (
            <Toast tone="danger" message={backupState.error.message} />
          ) : null}

          <FormField id="backup-current-password" label="Confirme sua senha atual">
            <Input
              id="backup-current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
            />
          </FormField>

          <Button type="submit" variant="secondary" disabled={isRegenerating}>
            {isRegenerating ? "Gerando..." : "Gerar novos códigos de recuperação"}
          </Button>
        </form>

        {backupState?.ok ? (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
            <p className="font-semibold text-amber-950">
              Guarde estes novos códigos (exibidos uma única vez):
            </p>
            <ul className="mt-2 grid grid-cols-2 gap-2 font-mono text-xs text-amber-950">
              {backupState.value.backupCodes.map((code) => (
                <li
                  key={code}
                  className="rounded bg-white px-2 py-1 text-center ring-1 ring-amber-200"
                >
                  {code}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby="sessions-heading"
        className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm lg:col-span-2"
      >
        <h2
          id="sessions-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Outras sessões
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Encerre imediatamente qualquer outra sessão aberta em outros
          dispositivos.
        </p>

        <form action={sessionsAction} className="mt-4 space-y-3">
          {sessionsState?.ok ? (
            <Toast tone="brand" message={sessionsState.value.message} />
          ) : null}
          {sessionsState && !sessionsState.ok ? (
            <Toast tone="danger" message={sessionsState.error.message} />
          ) : null}
          <Button type="submit" variant="danger" disabled={isRevoking}>
            {isRevoking ? "Encerrando..." : "Encerrar outras sessões"}
          </Button>
        </form>
      </section>

      {pushStatus?.configured ? (
        <PushAlertsSection pushStatus={pushStatus} />
      ) : null}
    </div>
  );
}
