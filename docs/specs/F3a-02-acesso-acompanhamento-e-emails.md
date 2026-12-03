<!-- docs/specs/F3a-02-acesso-acompanhamento-e-emails.md -->
# F3a-02 — Link de acesso, acompanhamento do pedido e e-mails (outbox)
Fase: 3a · Depende de: F3a-01 · Tamanho: L · Protegido: não · ADRs: 010 · Leia `security-design.md` e `notifications-catalog.md`

## Objetivo
Convidado e cliente acompanham o pedido com segurança e recebem e-mails confiáveis, sem token ou PII em fila/log.

## Escopo
- Tabelas `order_access_token` (módulo `orders`) e `email_outbox` (módulo `notifications`). Migration única. Env `ORDER_ACCESS_COOKIE_SECRET` (segredo).
- `lib/signed-cookie.ts` (puro): `sign(payload, secret, exp)` / `verify` com HMAC-SHA256, base64url e comparação em tempo constante.
- `orders/commands.ts`: `mintAccessToken(exec, orderId, scopes, ttl)` → **token em claro apenas no retorno**; `redeemAccessToken(raw)`; `revokeAccessTokens(orderId, scope?)`. Banco guarda só o hash (SHA-256).
- `app/acesso/[token]/route.ts` (GET): rate limit por IP; resgata; define cookie `sl_oa` (`HttpOnly`, `SameSite=Lax`, `Secure` em produção; 2 h para `pay`, 7 dias para `view`); redireciona para `/pagar/[publicId]` (escopo `pay` e pedido em `AWAITING_PAYMENT`) ou `/pedido/[publicId]`. Token inválido/expirado → `/pedido/indisponivel` (genérica). Cabeçalhos: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`.
- Identity: `Actor` ganha `token { orderId, scopes }`; `getOrderViewerActor(publicId)` (cookie válido **ou** cliente logado dono do pedido).
- Página `/pedido/[publicId]`: linha do tempo com rótulos PT-BR, itens, valores, unidade e contato (WhatsApp), instruções de retirada, botão **Cancelar** enquanto `PENDING_CONFIRMATION`, atualização automática a cada 20 s, `noindex`, `no-store`. DTO de leitura **sem campos de equipe** (números do Trier, notas internas).
- Outbox: `enqueueOrderEmail(exec, template, order, revision?)` na **mesma transação** da transição (`dedupe_key = template:orderId:revision`). Job `notifications.send_outbox` (a cada 30 s): `FOR UPDATE SKIP LOCKED`, carrega pedido/destinatário **no envio**, **gera o token no envio** quando o template tem link, envia, marca `sent`; retry com backoff (≤ 6) e `failed` com código (sem mensagem com PII).
- Templates (`order.received`, `order.staff_new`, `order.confirmed_pay_at_store`, `order.adjusted`, `order.rejected`, `order.ready`, `order.expired`, `order.cancelled`): sem nome de produto; rodapé com dados legais. `order.staff_new` vai para `orders.notifyEmails` da unidade.
- `orders` liga cada transição ao e-mail correspondente (tabela `docs/design/notifications-catalog.md`).
- Comando `buildWhatsAppShareLink(orderId, scope)` (staff): gera token na hora, devolve `https://wa.me/<telefone>?text=…` (texto com número do pedido e link, sem itens), grava auditoria (`payment_link.minted`, canal `whatsapp`).

## Fora de escopo
Página de pagamento (F3b-02), jobs de expiração (F3a-06), push.

## Critérios de aceite
- **AC-1** Após criar pedido e enviar e-mails, **nenhuma coluna do banco, linha de log, payload de job ou outbox contém o token em claro** (varredura automatizada com token conhecido).
- **AC-2** Token expirado, revogado ou desconhecido → mesma resposta genérica; token válido → cookie com flags corretas e redirecionamento sem o token na URL final.
- **AC-3** Cookie adulterado/expirado não dá acesso; cookie do pedido A não abre o pedido B (IDOR).
- **AC-4** `/pedido/[publicId]` sem cookie e sem login → página genérica (não revela se o pedido existe).
- **AC-5** DTO público não contém `trier_*`, `customer_note` interna nem dados de outros pedidos (teste de forma).
- **AC-6** Outbox: mesma `dedupe_key` não duplica; falha transitória faz retry; após o limite fica `failed` com código.
- **AC-7** Corpo do e-mail não contém nome de produto; contém número do pedido e link `/acesso/...`.
- **AC-8** Cliente cancela em `PENDING_CONFIRMATION`; em outro estado a ação é recusada.
- **AC-9** Reenviar o link gera **novo** token e o anterior continua válido até expirar ou ser revogado (política documentada) — revogar todos ao cancelar/expirar.
- **AC-10** Rate limit da rota `/acesso` (30 req/10 min/IP) responde 429.
- **AC-11** Headers `no-referrer`, `no-store`, `noindex` presentes.

## Checklist de segurança / LGPD
- [ ] ADR-010 integralmente  - [ ] Sem PII no outbox  - [ ] Cookie assinado  - [ ] Auditoria do WhatsApp
