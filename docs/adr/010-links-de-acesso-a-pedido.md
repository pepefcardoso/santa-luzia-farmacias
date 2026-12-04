<!-- docs/adr/010-links-de-acesso-a-pedido.md -->
# ADR-010 — Links de acesso a pedido (ver e pagar)
Status: Aceito · 2026-12-01 · Estende ADR-007

## Decisão
- `order_access_token`: 256 bits, só o hash (SHA-256) no banco, escopos `view`/`pay`, expiração, revogação, `last_used_at`.
- Token em claro apenas na memória do emissor e no meio de entrega (e-mail/`wa.me`). O job de e-mail gera o token no envio; nada de token em fila, outbox ou log.
- `GET /acesso/[token]` troca o token por cookie assinado de curta duração e redireciona; página final sem token na URL. Rate limit por IP. Resposta genérica para token inválido.
- Convidado e cliente com conta usam o mesmo mecanismo; cliente logado também acessa por sessão (dono do `customer_id`).

## Consequências
+ Convidado acompanha e paga sem conta. − Quem tem o e-mail acessa o pedido durante a validade; mitigado por TTL curto no escopo `pay` e `no-referrer`.
Route Handler `/acesso/*` entra na lista permitida do AGENTS.md (F1-00).
