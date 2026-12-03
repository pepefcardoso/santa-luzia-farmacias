<!-- docs/specs/F1-07-shell-admin-equipe-e-auditoria.md -->
# F1-07 — Shell do admin, gestão de equipe e visualizador de auditoria
Fase: 1 · Depende de: F1-05, F1-06 · Tamanho: L · Protegido: não · ADRs: 009

## Objetivo
Painel navegável (mobile-first) com troca de unidade, gestão de equipe e consulta de auditoria.

## Escopo
- **Kit de UI** em `app/_ui/` **sem biblioteca externa**: `Button`, `Input`, `Label`, `FormField`, `Select`, `Textarea`, `Checkbox`, `Dialog` (`<dialog>`), `Table`, `Badge`, `Toast`, `Pagination`. Tailwind com os tokens existentes (`brand-*`, `accent-*`, `ink`, `surface`). Foco visível, `aria-*`, contraste AA. Documentar em `docs/design/ui-guidelines.md`.
- **Layout** `(admin)/admin`: cabeçalho com nome/papel, seletor de unidade (cookie `sl_admin_unit`, **revalidado a cada requisição** contra as unidades autorizadas; admin vê "Todas"), navegação por `getCapabilities`, barra inferior no celular, link "pular para conteúdo", sair.
- `/admin` (início): cartões vazios com placeholders para pedidos/estoque (preenchidos nas fases seguintes).
- `/admin/equipe` (só admin): listar, convidar (e-mail, papel, unidades), reenviar/revogar convite, alterar papel e unidades, desativar/reativar, revogar sessões. Regras: ninguém altera o **próprio** papel; não desativar o último admin ativo; toda ação com auditoria.
- `/admin/auditoria` (gerente: só da unidade; admin: tudo): filtros (período, ação, entidade, ator, unidade), paginação por cursor, visualização de payload (valores sensíveis já mascarados na origem).
- `/admin/conta`: trocar a própria senha, regenerar códigos de recuperação, encerrar outras sessões.
- `docs/ops/incident-response.md` (rascunho do plano de incidente).

## Fora de escopo
Qualquer tela de domínio (pedidos, produtos…).

## Critérios de aceite
- **AC-1** Cada papel vê somente os itens de menu permitidos pela matriz (teste por papel).
- **AC-2** Forjar o cookie `sl_admin_unit` com unidade não autorizada é ignorado (teste).
- **AC-3** Não é possível rebaixar/desativar o último admin ativo nem alterar o próprio papel (teste).
- **AC-4** Gerente da unidade A não vê auditoria da B nem eventos sem unidade (teste de IDOR).
- **AC-5** Alterar papel/unidades revoga as sessões do usuário afetado.
- **AC-6** E2E (celular 390×844 e desktop): navegação, convite e filtro de auditoria funcionam; sem violação de CSP.
- **AC-7** Axe (acessibilidade) sem violações sérias nas telas novas.

## Checklist de segurança
- [ ] Toda action usa `withStaffAction`  - [ ] Auditoria de mudanças de equipe  - [ ] Sem e-mail completo em listas de auditoria (mascarar)
