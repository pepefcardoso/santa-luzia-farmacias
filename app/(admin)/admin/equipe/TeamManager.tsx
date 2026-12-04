"use client";

import { useActionState, useState } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  FormField,
  Input,
  Select,
  Table,
  Toast,
} from "@/app/_ui";
import type {
  ActiveAdminUnitDto,
  StaffRoleDto,
  StaffTeamListDto,
  StaffTeamMemberDto,
} from "@/modules/identity/dto";
import {
  deactivateStaffAction,
  inviteStaffAction,
  reactivateStaffAction,
  resendInviteAction,
  revokeInviteAction,
  revokeStaffSessionsAction,
  updateStaffAction,
} from "./actions";

const ROLE_LABELS: Record<StaffRoleDto, string> = {
  attendant: "Atendente",
  pharmacist: "Farmacêutico",
  manager: "Gerente",
  admin: "Administrador",
};

export function TeamManager({
  currentUserId,
  team,
  units,
}: {
  currentUserId: string;
  team: StaffTeamListDto;
  units: ActiveAdminUnitDto["units"];
}) {
  const [inviteState, inviteAction, isInviting] = useActionState(
    inviteStaffAction,
    null,
  );
  const [updateState, updateAction, isUpdating] = useActionState(
    updateStaffAction,
    null,
  );
  const [deactivateState, deactivateAction] = useActionState(
    deactivateStaffAction,
    null,
  );
  const [reactivateState, reactivateAction] = useActionState(
    reactivateStaffAction,
    null,
  );
  const [revokeSessionsState, revokeSessionsAction] = useActionState(
    revokeStaffSessionsAction,
    null,
  );
  const [resendState, resendAction] = useActionState(resendInviteAction, null);
  const [revokeInvState, revokeInvAction] = useActionState(
    revokeInviteAction,
    null,
  );

  const [inviteRole, setInviteRole] = useState<StaffRoleDto>("attendant");
  const [inviteUnits, setInviteUnits] = useState<string[]>([]);

  const [editingMember, setEditingMember] =
    useState<StaffTeamMemberDto | null>(null);
  const [editRole, setEditRole] = useState<StaffRoleDto>("attendant");
  const [editUnits, setEditUnits] = useState<string[]>([]);

  const unitMap = new Map(units.map((u) => [u.id, u.shortName]));

  function toggleUnit(
    list: string[],
    setter: (next: string[]) => void,
    id: string,
  ) {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  function openEditDialog(member: StaffTeamMemberDto) {
    setEditingMember(member);
    setEditRole(member.role);
    setEditUnits(member.unitIds);
  }

  const latestError =
    (inviteState && !inviteState.ok && inviteState.error.message) ||
    (updateState && !updateState.ok && updateState.error.message) ||
    (deactivateState && !deactivateState.ok && deactivateState.error.message) ||
    (reactivateState && !reactivateState.ok && reactivateState.error.message) ||
    (revokeSessionsState &&
      !revokeSessionsState.ok &&
      revokeSessionsState.error.message) ||
    (resendState && !resendState.ok && resendState.error.message) ||
    (revokeInvState && !revokeInvState.ok && revokeInvState.error.message) ||
    null;

  return (
    <div className="space-y-8">
      {latestError ? <Toast tone="danger" message={latestError} /> : null}
      {inviteState?.ok ? (
        <Toast
          tone="brand"
          message="Convite criado com sucesso. O e-mail de acesso foi enfileirado."
        />
      ) : null}

      <section
        aria-labelledby="invite-heading"
        className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="invite-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Convidar colaborador
        </h2>
        <form
          action={inviteAction}
          className="mt-4 grid gap-4 sm:grid-cols-3"
          noValidate
        >
          <input
            type="hidden"
            name="unitIdsCsv"
            value={inviteRole === "admin" ? "" : inviteUnits.join(",")}
          />

          <FormField id="invite-email" label="E-mail corporativo">
            <Input
              id="invite-email"
              name="email"
              type="email"
              required
              placeholder="colaborador@santaluziafarmacias.com.br"
            />
          </FormField>

          <FormField id="invite-role" label="Papel">
            <Select
              id="invite-role"
              name="role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as StaffRoleDto)}
            >
              <option value="attendant">Atendente</option>
              <option value="pharmacist">Farmacêutico</option>
              <option value="manager">Gerente</option>
              <option value="admin">Administrador</option>
            </Select>
          </FormField>

          <div className="space-y-1">
            <span className="block text-sm font-medium text-ink">Unidades</span>
            {inviteRole === "admin" ? (
              <p className="pt-2 text-xs text-ink-muted">
                Administradores acessam todas as unidades.
              </p>
            ) : (
              <div className="flex flex-wrap gap-3 pt-1.5">
                {units.map((u) => (
                  <Checkbox
                    key={u.id}
                    id={`invite-unit-${u.id}`}
                    label={u.shortName}
                    checked={inviteUnits.includes(u.id)}
                    onChange={() =>
                      toggleUnit(inviteUnits, setInviteUnits, u.id)
                    }
                  />
                ))}
              </div>
            )}
          </div>

          <div className="sm:col-span-3">
            <Button type="submit" disabled={isInviting}>
              {isInviting ? "Enviando convite..." : "Enviar convite"}
            </Button>
          </div>
        </form>
      </section>

      <section aria-labelledby="members-heading" className="space-y-3">
        <h2
          id="members-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Membros da equipe ({team.members.length})
        </h2>

        <Table
          caption="Membros da equipe"
          headers={["Nome", "E-mail", "Papel", "Unidades", "Status", "Ações"]}
        >
          {team.members.map((member) => {
            const isSelf = member.id === currentUserId;
            return (
              <tr key={member.id}>
                <td className="px-4 py-3 font-medium">
                  {member.name} {isSelf ? "(você)" : ""}
                </td>
                <td className="px-4 py-3 font-mono text-xs text-ink-muted">
                  {member.emailMasked}
                </td>
                <td className="px-4 py-3">
                  <Badge tone="brand">{ROLE_LABELS[member.role]}</Badge>
                </td>
                <td className="px-4 py-3 text-xs text-ink-muted">
                  {member.role === "admin"
                    ? "Todas"
                    : member.unitIds
                        .map((id) => unitMap.get(id) ?? id)
                        .join(", ") || "Nenhuma"}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    <Badge tone={member.active ? "brand" : "danger"}>
                      {member.active ? "Ativo" : "Inativo"}
                    </Badge>
                    <Badge tone={member.twoFactorEnabled ? "brand" : "warning"}>
                      {member.twoFactorEnabled ? "2FA ativo" : "2FA pendente"}
                    </Badge>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => openEditDialog(member)}
                    >
                      Papel/Unidades
                    </Button>

                    <form action={revokeSessionsAction}>
                      <input type="hidden" name="staffId" value={member.id} />
                      <Button type="submit" size="sm" variant="ghost">
                        Revogar sessões
                      </Button>
                    </form>

                    {member.active && !isSelf ? (
                      <form action={deactivateAction}>
                        <input type="hidden" name="staffId" value={member.id} />
                        <Button type="submit" size="sm" variant="danger">
                          Desativar
                        </Button>
                      </form>
                    ) : null}

                    {!member.active ? (
                      <form action={reactivateAction}>
                        <input type="hidden" name="staffId" value={member.id} />
                        <Button type="submit" size="sm" variant="secondary">
                          Reativar
                        </Button>
                      </form>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </Table>
      </section>

      <section aria-labelledby="invitations-heading" className="space-y-3">
        <h2
          id="invitations-heading"
          className="font-display text-lg font-bold text-ink"
        >
          Convites pendentes ({team.invitations.length})
        </h2>

        {team.invitations.length === 0 ? (
          <p className="rounded-xl border border-brand-200 bg-white p-4 text-sm text-ink-muted">
            Nenhum convite pendente no momento.
          </p>
        ) : (
          <Table
            caption="Convites pendentes"
            headers={["E-mail", "Papel", "Unidades", "Ações"]}
          >
            {team.invitations.map((inv) => (
              <tr key={inv.id}>
                <td className="px-4 py-3 font-mono text-xs text-ink-muted">
                  {inv.emailMasked}
                </td>
                <td className="px-4 py-3">
                  <Badge tone="neutral">{ROLE_LABELS[inv.role]}</Badge>
                </td>
                <td className="px-4 py-3 text-xs text-ink-muted">
                  {inv.role === "admin"
                    ? "Todas"
                    : inv.unitIds
                        .map((id) => unitMap.get(id) ?? id)
                        .join(", ") || "Nenhuma"}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-2">
                    <form action={resendAction}>
                      <input type="hidden" name="invitationId" value={inv.id} />
                      <Button type="submit" size="sm" variant="secondary">
                        Reenviar
                      </Button>
                    </form>
                    <form action={revokeInvAction}>
                      <input type="hidden" name="invitationId" value={inv.id} />
                      <Button type="submit" size="sm" variant="danger">
                        Revogar
                      </Button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </section>

      <Dialog
        open={Boolean(editingMember)}
        onClose={() => setEditingMember(null)}
        title={`Editar ${editingMember?.name ?? ""}`}
      >
        {editingMember ? (
          <form
            action={updateAction}
            onSubmit={() => setEditingMember(null)}
            className="space-y-4"
          >
            <input type="hidden" name="staffId" value={editingMember.id} />
            <input
              type="hidden"
              name="unitIdsCsv"
              value={editRole === "admin" ? "" : editUnits.join(",")}
            />

            <FormField id="edit-role" label="Papel">
              <Select
                id="edit-role"
                name="role"
                value={editRole}
                onChange={(e) => setEditRole(e.target.value as StaffRoleDto)}
              >
                <option value="attendant">Atendente</option>
                <option value="pharmacist">Farmacêutico</option>
                <option value="manager">Gerente</option>
                <option value="admin">Administrador</option>
              </Select>
            </FormField>

            {editRole !== "admin" ? (
              <div className="space-y-2">
                <span className="block text-sm font-medium text-ink">
                  Unidades atribuídas
                </span>
                <div className="flex flex-wrap gap-3">
                  {units.map((u) => (
                    <Checkbox
                      key={u.id}
                      id={`edit-unit-${u.id}`}
                      label={u.shortName}
                      checked={editUnits.includes(u.id)}
                      onChange={() => toggleUnit(editUnits, setEditUnits, u.id)}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            <p className="text-xs text-ink-muted">
              Alterar papel ou unidades revoga todas as sessões ativas do
              colaborador.
            </p>

            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => setEditingMember(null)}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={isUpdating}>
                Salvar alterações
              </Button>
            </div>
          </form>
        ) : null}
      </Dialog>
    </div>
  );
}
