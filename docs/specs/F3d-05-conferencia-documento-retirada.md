<!-- docs/specs/F3d-05-conferencia-documento-retirada.md -->

# F3d-05 — Conferência de Documento na Retirada e Autorização de Terceiros (Pós-V1)

> **Status: PROPOSTA — PRÉ-REQUISITO PARA RETIRADA COM CARTÃO ONLINE (Fase 3c/3d).**
> Fase: 3c/3d (pós-V1) · Depende de: F3a-04, F3c-01, `docs/ops/pickup-id-policy.md` · Tamanho: P · Protegido: sim (`modules/orders/**`) · ADRs: 002, 014

## Objetivo

Implementar no painel administrativo (`/admin/pedidos/[number]`) o registro auditável da conferência de documento com foto na retirada de pedidos pagos online com cartão de crédito, incluindo suporte a retirada por terceiro autorizado pelo comprador, **sem jamais coletar ou armazenar número de documento ou imagem** (LGPD).

## Escopo

1. **Domínio e auditoria (`modules/orders/`):**
   - Novo evento de domínio append-only: `order.pickup_id_verified` com payload estritamente minimizado (sem PII de documento):
     ```ts
     {
       type: "order.pickup_id_verified",
       orderId: string,
       payload: {
         unitId: string,
         recipientType: "buyer" | "authorized_third_party",
         verified: true,
       },
     }
     ```
   - Novo registro em `audit_log` (`action: "order.pickup_id_verified"`) contendo `actorId` (atendente), `unitId`, `orderId`, `recipientType` e `verified: true`.
   - **Invariante LGPD:** rejeitar (schema Zod `.strict()` + teste automatizado) qualquer tentativa de enviar número de RG, CNH, CPF ou anexo/foto no comando de verificação.
2. **Autorização de terceiro (opcional no pedido):**
   - Permitir que o comprador (no checkout ou no acompanhamento do pedido antes da retirada, ou a equipe após confirmação com o comprador) informe apenas o **nome do terceiro autorizado** (`authorizedPickupName`, texto curto ≤ 120 chars, armazenado no pedido e anonimizado em solicitações LGPD de eliminação).
   - Exibir o nome do terceiro autorizado no detalhe do pedido em `/admin/pedidos/[number]` para conferência visual contra o documento com foto.
3. **Guarda na transição `READY → COMPLETED`:**
   - Quando `fulfillmentType === "pickup"` **e** o pedido tiver pagamento concluído por **cartão de crédito online**, o comando `completeOrder` exige que exista registro prévio (ou confirmação no mesmo passo transacional) de `order.pickup_id_verified`.
   - Para pedidos `pay_at_store` (V1) ou Pix, a conferência continua opcional (não bloqueia a conclusão).
4. **UI em `/admin/pedidos/[number]`:**
   - Antes de clicar em "Confirmar retirada" em pedido pago com cartão online, exibir checkbox obrigatório:
     - `[ ] Conferi documento oficial com foto do retirante (nome corresponde ao comprador ou terceiro autorizado)`
     - Seletor: `Comprador titular` | `Terceiro autorizado pelo comprador`
   - Aviso explícito na interface: *"Não digite número de RG/CPF nem fotografe o documento."*

## Critérios de aceite

- **AC-1** Transição `READY → COMPLETED` em pedido `pickup` pago com cartão online é bloqueada sem `pickupIdVerification` (`ValidationError`).
- **AC-2** Ao confirmar com verificação, grava `domain_event` (`order.pickup_id_verified`) e `audit_log` contendo apenas `unitId`, `recipientType`, `verified: true` e `actorId` (zero número de documento).
- **AC-3** Schema Zod `.strict()` rejeita campos extras (ex.: `documentNumber`, `rg`, `cpf`, `photo`).
- **AC-4** Fluxo de terceiro autorizado exibe o nome autorizado no painel da unidade correta (IDOR testado entre unidades) e é anonimizado pelo apagamento LGPD (`PrivacyEraser`).
- **AC-5** Pedidos `pay_at_store` (V1) continuam concluindo normalmente sem bloqueio adicional.
- **AC-6** E2E em `/admin/pedidos/[number]` cobre o bloqueio sem checkbox e a conclusão após marcar a conferência (com `axe` limpo).

## Ações humanas

Treinar a equipe da loja na política `docs/ops/pickup-id-policy.md` antes de ligar `payments.card.enabled = true`.
