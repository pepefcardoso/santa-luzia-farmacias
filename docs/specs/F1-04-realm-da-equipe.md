<!-- docs/specs/F1-04-realm-da-equipe.md -->
# F1-04 — Realm da equipe (convite, login, 2FA obrigatório)
Fase: 1 · Depende de: F1-03 · Tamanho: L · Protegido: sim (`identity`, `scripts`, `proxy.ts`) · ADRs: 009

## Objetivo
A equipe entra somente por convite, com 2FA TOTP obrigatório, sessão curta e bloqueio contra tentativa repetida.

## Escopo
- Instância `staffAuth` (`basePath` `/api/auth/staff`, cookie `__Secure-sls`/`sls`, sessão 12 h, senha ≥ 12, **sem cadastro público e sem login social**, plugin `twoFactor` com TOTP + 8 códigos de recuperação). Tabelas: `staff_user` (+ `role`, `active`, `two_factor_enabled`, `invited_by`), `staff_session`, `staff_account`, `staff_verification`, `staff_two_factor`, `staff_unit`, `staff_invitation` (ver `data-model.md`). Migration única com grants.
- **Segredo do TOTP cifrado em repouso.** Verificar como o plugin guarda o segredo na versão instalada; se estiver em texto puro, **parar e registrar** (a cifra de campo só chega na F3a-04).
- Convite: `createInvitation` (admin; e-mail, papel, unidades) gera token (256 bits, só hash), validade 72 h, envia `staff.invite`. Aceite em `/admin/convite/[token]`: define nome e senha, cria `staff_user` com e-mail verificado e **sessão restrita** até concluir o 2FA.
- **Enforcement do 2FA:** `getStaffActor()` devolve `needs_2fa_enrollment` enquanto não houver TOTP ativo; só `/admin/2fa/setup` e logout funcionam nesse estado.
- Páginas `app/(admin)/admin/`: `login` (e-mail+senha → desafio TOTP ou código de recuperação), `2fa/setup` (QR + chave manual + códigos de recuperação exibidos uma vez), `2fa/verificar`, `esqueci-senha`/`redefinir-senha` (resposta genérica; após redefinir, 2FA continua exigido), `convite/[token]`.
- **Bloqueio:** 5 falhas por e-mail/IP em 15 min → bloqueio de 15 min (mensagem genérica). Contador em Postgres.
- **Movido da F1-06:** tabela `rate_limit` em `lib/db/schema.ts` (+ migration única) e `lib/rate-limit.ts` (`consume(key, { limit, windowSeconds })`, upsert atômico), com os testes de limite/janela/concorrência (`Promise.all`). O bloqueio da equipe usa `consume` com chave por **hash do e-mail** (o IP entra na F1-06).
- **Sessão de 12 h absoluta:** a renovação deslizante da biblioteca estenderia a sessão. `getStaffActor()` deve rejeitar sessão com `createdAt + 12 h` vencido (teste com relógio fixo), além de configurar `expiresIn`.
- `proxy.ts`: `/admin/**` sem cookie → `/admin/login`. Autorização real não está aqui.
- **Sessões**: desativar usuário, trocar papel/unidades ou senha **revoga sessões** (`revokeStaffSessions(staffId)`).
- **Bootstrap**: `scripts/create-admin.ts --email <e-mail>` cria o convite do primeiro admin e imprime o link uma vez no stdout (sem senha em argumento; recusa se já existir admin ativo, salvo `--force` registrado em auditoria). Roda com a role `app`.
- Auditoria: login ok/falha (com hash truncado do e-mail, nunca o e-mail), 2FA ativado/recuperação usada, convite criado/aceito/revogado, bloqueio.
- Dependência de teste: biblioteca TOTP (dev) para gerar códigos no e2e.
- `.env.example`: `AUTH_STAFF_SECRET` (segredo, ≥ 32 caracteres).

## Fora de escopo
Tela de gestão de equipe (F1-07), matriz de permissões (F1-05).

## Critérios de aceite
- **AC-1** E2E: `create-admin` → link → aceitar → configurar 2FA → painel. Antes do 2FA, `/admin` redireciona para `/admin/2fa/setup`.
- **AC-2** Login sem TOTP válido nunca cria sessão utilizável (teste: cookie existe mas `getStaffActor()` ≠ autenticado).
- **AC-3** Código de recuperação funciona uma vez; a segunda tentativa falha.
- **AC-4** Convite expirado, revogado ou já usado → mensagem genérica; reuso do token falha.
- **AC-5** 5 senhas erradas bloqueiam por 15 min mesmo com a senha certa (relógio fixo).
- **AC-6** Desativar o usuário invalida a sessão em ≤ 1 requisição (teste).
- **AC-7** Cadastro público de equipe não existe (rota de sign-up responde 404/403 — teste).
- **AC-8** Nenhum segredo TOTP, código de recuperação, senha ou e-mail aparece em log/auditoria.
- **AC-9** `create-admin` recusa segunda execução sem `--force`.
- **AC-10** 5 códigos TOTP/recuperação errados em 15 min bloqueiam a verificação, mesmo que o código seguinte esteja correto (relógio fixo).
- **AC-11** Teste de fonte: nenhum `app/**/actions.ts` exporta os comandos privilegiados (`createStaffInvitation`, `revokeStaffInvitation`, `deactivateStaffUser`, `revokeStaffSessions`).
- **AC-12** Dois aceites simultâneos do mesmo convite criam **um** usuário e o segundo falha com mensagem genérica.
- **AC-13** Bloqueio por e-mail inexistente produz a mesma resposta e o mesmo contador que e-mail existente.
- **AC-14** Redefinir a senha não cria sessão e o login seguinte ainda exige TOTP.

## Checklist de segurança / LGPD
- [ ] 2FA obrigatório  - [ ] Cookie seguro e separado do cliente  - [ ] Sessão 12 h  - [ ] Revogação  - [ ] Bloqueio  - [ ] Auditoria sem PII

## Rollout e rollback
Criar o primeiro admin em staging, depois em produção. Rollback = desativar rotas via env `STAFF_AUTH_ENABLED=false` (opcional) ou restaurar backup.

## Ações humanas
Definir o e-mail do primeiro admin; rodar `create-admin` em staging e produção; guardar os códigos de recuperação.
