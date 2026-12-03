<!-- docs/specs/F3a-08-alertas-push-opcional.md -->
# F3a-08 — Alertas push para a equipe (opcional)
Fase: 3a · Depende de: F3a-04 · Tamanho: M · Protegido: não · ADRs: 012

## Objetivo
Avisar atendentes de pedidos novos mesmo com o painel fechado. Pode ser adiada sem afetar o piloto.

## Escopo
- Dependência `web-push` (lint: só em `modules/notifications/**`); env `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (segredo), `VAPID_SUBJECT`.
- Tabela `push_subscription` (vinculada a `staff_user`). Service worker mínimo em `public/sw.js` e `app/manifest.ts` com escopo `/admin/`. Ativar/desativar em `/admin/conta` com instruções (no iOS exige instalar o app na tela inicial).
- Job `notifications.send_push` ao `order.created` para equipe das **unidades do pedido**; payload só com "Novo pedido <número>" e a unidade (sem nome/valor). Assinaturas com 404/410 são removidas.
- Rate limit por assinatura; limite de assinaturas por usuário (5).

## Critérios de aceite
- **AC-1** Atendente da unidade A não recebe push de pedido da B.
- **AC-2** Payload não contém PII (teste de forma).
- **AC-3** Assinatura expirada (410) é removida.
- **AC-4** Sem VAPID configurado o recurso fica oculto e nada falha.
- **AC-5** Desativar remove a assinatura do usuário.
