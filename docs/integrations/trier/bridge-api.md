<!-- docs/integrations/trier/bridge-api.md -->

# API de integração por pull (rascunho, não implementar na V1)

Conector em PC da LAN da loja → nosso app por HTTPS de saída. A loja nunca recebe conexão de entrada.

## Autenticação

- Chave de API por conector (hash no banco), escopos (`events:read`, `orders:write`, `products:write`), rotacionável e revogável.
- Cabeçalhos `X-Key-Id`, `X-Timestamp`, `X-Signature` = HMAC-SHA256(secret, `timestamp + "." + body`). Janela de 5 min. Rate limit por chave.

## Endpoints (`/api/integration/v1`)

- `GET /events?cursor=&limit=` → eventos `domain_event` em ordem (`order.created`, `order.paid`, `order.status_changed`, `order.revised`).
- `POST /events/ack` `{ upToId }` → confirma processamento (cursor persistente).
- `PUT /products/{trierCode}` → upsert idempotente de produto (hash do conteúdo; só campos permitidos pelo `catalog.source`).
- `POST /orders/{orderNumber}/trier` `{ numeroNota, numeroNotaFiscal?, chaveNfe?, statusTrier? }` → atualiza trilho fiscal.

## Garantias

At-least-once com idempotência; erros 4xx não repetem, 5xx com backoff; evento nunca some antes do ack; `audit_log` em toda escrita.

## Conector (esboço)

Laço: `GET /events` → para cada evento, `efetuar-venda` (consultar por `numeroPedido` antes) → `POST /orders/.../trier` → `ack`.
Roda apenas no horário em que o servidor da loja está ligado; retoma sozinho.
