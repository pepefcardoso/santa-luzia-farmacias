<!-- docs/specs/F3a-02-acesso-acompanhamento-e-emails.md -->
# F3a-02 — Acesso por token, acompanhamento do pedido e e-mails transacionais
Fase: 3a · Depende de: F3a-01, F3-00 · Tamanho: L · Protegido: sim (`drizzle`, `proxy.ts`, `lib/signed-cookie.ts`) · ADRs: 010, 012

## Escopo
### Tabela e tokens (`modules/orders`, migration única)
- `order_access_token(id, order_id, token_hash bytea unique, scopes text[], label text, expires_at, revoked_at, last_used_at, created_at)`. `label` = origem (`email:<template>`, `whatsapp`, `checkout`). **Não há `email_outbox`**: os e-mails usam a fila de jobs.
- `mintAccessToken(exec, orderId, { scopes, ttl, label })` → token **só no retorno** (32 bytes aleatórios, base64url, 43 caracteres); banco guarda SHA-256. TTLs: `view` 30 dias; `pay` = TTL do link. Máx. 20 tokens ativos por pedido. Ao emitir token `email:*`, revoga os anteriores do mesmo `label` e escopo **ainda não usados** (`last_used_at IS NULL`), limitando o acúmulo por reenvios/retries.
- `redeemAccessToken(raw)`: valida formato (43 caracteres base64url) antes de consultar; consulta por hash; exige `expires_at > now` e `revoked_at IS NULL`; atualiza `last_used_at` no máximo 1×/min; **uma única resposta** para qualquer falha. `revokeAccessTokens(exec, orderId, scope?)`: chamado em cancelamento, rejeição, expiração e anonimização.

### Cookie e visualizador
- `lib/signed-cookie.ts` (puro): HMAC-SHA256, base64url, comparação em tempo constante, validade embutida. Env `ORDER_ACCESS_COOKIE_SECRET` (≥ 32 bytes).
- **Cookie `sl_oa` carrega uma lista** (máx. 5, mais recentes primeiro): `[{ p: publicId, s: 'v'|'pv', e: expiraEmUnix }]`, ≤ 3 KB, `Path=/`, `HttpOnly`, `SameSite=Lax`, `Secure` em produção. Expirados são podados a cada escrita. Escopo `pay` vale 2 h; `view`, 7 dias.
- **O ator por token NÃO entra no `identity`.** Definir `OrderViewer = { orderId, scopes, via: 'token' | 'customer' }` em `modules/orders/dto.ts` e `getOrderViewer(publicId)` em `modules/orders/queries.ts`, combinando o cookie e `identity.queries.getCustomerActor()` (dono do `customer_id`). Nenhum arquivo de `modules/identity` muda nesta spec.
- Mesmo com cookie válido, `pay` exige no banco: pedido `AWAITING_PAYMENT` e `expires_at` no futuro.

### Rota e página
- `app/acesso/[token]/route.ts` (GET): rate limit por `rateLimitIpKey(ip)` (30/10 min); resgata; grava o cookie; redireciona para `/pagar/[publicId]` (escopo `pay` e pedido aguardando pagamento) ou `/pedido/[publicId]`; falha → `/pedido/indisponivel`. Cabeçalhos: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. **Acrescentar `/acesso/:path*` ao matcher do `proxy.ts`** (sobrescreve `x-sl-client-ip`) e `/pedido` e `/acesso` ao `robots.ts`.
- `/pedido/[publicId]`: `force-dynamic`; `publicId` validado por regex antes de consultar; sem acesso → **mesma** tela genérica "indisponível" (status 404); linha do tempo com rótulos PT-BR, itens, valores, unidade e contato (WhatsApp), instruções de retirada (`orders.pickupHoldHours`), botão **Cancelar** só em `PENDING_CONFIRMATION`, `router.refresh()` a cada 20 s apenas com a aba visível e para ao chegar a estado terminal. DTO **sem** campos de equipe (`trier_*`, notas internas, `request_hash`, `idempotency_key`).
- `cancelOrderByViewer(publicId)` (Server Action): exige escopo `view` ou dono; rate limit; só `PENDING_CONFIRMATION`.

### E-mails (fila própria, sem outbox)
- `modules/orders/notifications.ts` (puro): `emailsForTransition(from, to, ctx) → templates[]`; teste exaustivo: **toda** transição da tabela tem uma entrada (pode ser lista vazia).
- `orders/commands.ts` chama `notifications.commands.enqueueOrderEmail(tx, { template, orderId, revision? })` → `jobs.enqueue(tx, "notifications.send_email", { template, orderId, revision }, { dedupeKey: "email:<template>:<orderId>:<revision|0>", maxAttempts: 6 })`. **O payload do job só tem ids e o nome do template.**
- Handler `notifications.send_email`, registrado em `app/_composition/jobs.ts` com **funções injetadas** (notifications não importa orders): `loadOrderEmailContext(orderId)` (de `orders.queries`, ator `system`) e `mintOrderToken(...)` (de `orders.commands`). O handler carrega destinatário e dados **no envio**, gera o token **no envio** se o template tiver link e envia. O token nunca é persistido, logado nem colocado no payload.
- Destinatário do cliente: `order.contact_email`. `order.staff_new` vai para `orders.notifyEmails` da unidade (`getSetting(..., { fresh: true })`); lista vazia → registra aviso sem PII e não envia.
- Templates: `order.received`, `order.staff_new`, `order.confirmed_pay_at_store`, `order.adjusted`, `order.rejected`, `order.ready`, `order.expired`, `order.cancelled`. Variáveis: número, total (`formatBrl`), unidade (nome/telefone públicos), prazo de retirada, **motivo como texto padronizado do código enumerado** (nunca a nota livre). **Sem nome de produto.** Rodapé com dados legais vindos de `getPublicStoreLegalInfo()` (substitui o rodapé estático da F1-02).
- Comando `buildWhatsAppShareLink(actor, orderId, scope)`: `authorize(actor, 'order.resend_payment_link', { unitId })` (nome da ação conforme `permissions.ts`); emite token (`label: 'whatsapp'`) e devolve `https://wa.me/<55 + dígitos>?text=<codificado>` com número do pedido e link, sem itens. `toWhatsAppNumber(phone)` puro (remove não dígitos; aceita 10–11 dígitos e prefixa `55`; senão erro). Auditoria `payment_link.minted` (canal, `orderId`; sem token e sem telefone). Rate limit: 1/min por pedido.

## Critérios de aceite
- **AC-1** Depois de criar um pedido e processar os e-mails, **o token em claro não aparece em nenhuma coluna** (incluindo `job.data`), nem em `audit_log`, `domain_event` ou linhas de log (varredura com o token capturado no Mailpit).
- **AC-2** Token inválido, expirado, revogado ou malformado → mesma resposta e redirecionamento para `/pedido/indisponivel`; token válido → cookie com os atributos corretos e URL final **sem** o token.
- **AC-3** Cookie adulterado ou expirado não dá acesso; o cookie do pedido A não abre o B (IDOR); com 6 pedidos acessados, o mais antigo sai da lista.
- **AC-4** `/pedido/[publicId]` sem cookie e sem login → tela genérica 404, idêntica à de pedido inexistente.
- **AC-5** DTO público sem `trier_*`, `customer_note`, notas internas, `idempotency_key`, `request_hash` (teste de forma).
- **AC-6** Mesma `dedupe_key` não duplica e-mail; falha transitória faz retry; reenvio emite token novo e revoga o anterior **não usado** do mesmo `label`.
- **AC-7** Corpo de cada template não contém nome de produto; contém número do pedido e o link `/acesso/...`; HTML escapado (nome de contato malicioso).
- **AC-8** Cliente cancela só em `PENDING_CONFIRMATION` (e só o próprio pedido); em outro estado → recusado.
- **AC-9** Cancelar, rejeitar ou expirar revoga todos os tokens do pedido.
- **AC-10** `/acesso` com 31 requisições em 10 min do mesmo IP → 429; `X-Forwarded-For`/`x-sl-client-ip` forjados não zeram o limite.
- **AC-11** Cabeçalhos `no-referrer`, `no-store`, `noindex` presentes; `/pedido` e `/acesso` constam no `robots`.
- **AC-12** `pay` exige pedido `AWAITING_PAYMENT` e `expires_at` futuro mesmo com cookie válido.
- **AC-13** `emailsForTransition` cobre todas as transições (teste exaustivo contra a tabela da máquina de estados).
- **AC-14** `toWhatsAppNumber("(48) 99999-1234") = "5548999991234"`; número inválido → erro; `buildWhatsAppShareLink` por atendente de outra unidade → `NotFound`.
- **AC-15** Pedido criado e transicionado dentro de uma transação com rollback **não** deixa job de e-mail (atomicidade via `enqueue(tx, ...)`).
- **AC-16** E2E (Mailpit): criar pedido → e-mail chega → clicar no link → ver a página → cancelar.
