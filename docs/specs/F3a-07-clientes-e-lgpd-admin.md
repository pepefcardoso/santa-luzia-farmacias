<!-- docs/specs/F3a-07-clientes-e-lgpd-admin.md -->
# F3a-07 — Clientes (mínimo) e processamento de pedidos LGPD
Fase: 3a · Depende de: F3a-06, F1-08 · Tamanho: M · Protegido: não · ADRs: 009 · Leia `security-design.md`

## Objetivo
Consulta mínima de clientes para gerente/admin e atendimento aos direitos do titular (exportar e excluir).

## Escopo
- `/admin/clientes` (gerente: unidades atribuídas; admin: todas): contatos **derivados dos pedidos da unidade** (distintos por e-mail/telefone) com vínculo à conta quando existir; busca por nome/telefone/e-mail; detalhe com pedidos. **Sem exportação em massa** (evita vazamento).
- **Pedido de titular sem conta**: formulário público `/privacidade/solicitacao` (e-mail + tipo). Cria `privacy_request` em `pending_verification` e envia e-mail com link de confirmação (token de uso único, só hash); ao confirmar vira `open`. Resposta genérica sempre. Rate limit.
- `/admin/privacidade` (admin): fila de pedidos `open`, ações **Gerar exportação** (JSON com conta, endereços, consentimentos e pedidos com itens; download único por Server Action; auditoria; e-mail `privacy.request_done` **sem anexo**) e **Excluir/anonimizar** (executa apagadores).
- **Apagadores/exportadores** em `app/_composition/privacy.ts`: identity (anonimiza conta e revoga sessões), orders (anonimiza `contact_*`, `delivery_address`, `customer_note`, `invoice_cpf_enc`; **mantém** valores e itens), privacy (consentimentos permanecem). Precondição: **nenhum pedido aberto** do titular (senão rejeita com motivo). A exclusão self-service da F1-08 passa a usar a mesma precondição.
- Verificação de identidade registrada no `notes` da solicitação (`privacy_request.notes`: quem verificou e como), sem PII.

## Fora de escopo
Relatórios, segmentação, marketing.

## Critérios de aceite
- **AC-1** Gerente da unidade A não vê contatos que só compraram na B (IDOR); admin vê todos.
- **AC-2** Pedido de titular sem conta não vira `open` sem confirmar o e-mail; link usado duas vezes falha.
- **AC-3** Exportação contém só dados do titular (teste com dois clientes) e o formato validado por schema.
- **AC-4** Exclusão anonimiza conta e pedidos, preserva totais/itens, e a reexecução é idempotente.
- **AC-5** Exclusão com pedido aberto é recusada com motivo.
- **AC-6** Nenhuma ação deixa PII em `audit_log`/log; auditoria referencia ids.
- **AC-7** Atendente não acessa `/admin/clientes` nem `/admin/privacidade` (negado).

## Checklist de segurança / LGPD
- [ ] Verificação de identidade  - [ ] Export único e auditado  - [ ] Idempotência  - [ ] Sem lista exportável de clientes
