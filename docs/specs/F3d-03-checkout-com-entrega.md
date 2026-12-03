<!-- docs/specs/F3d-03-checkout-com-entrega.md -->
# F3d-03 — Checkout com entrega e agendamento
Fase: 3d · Depende de: F3d-02 · Tamanho: L · Protegido: não · ADRs: 007, 011

## Objetivo
Cliente escolhe entrega em Tubarão, vê o frete e agenda uma janela com capacidade controlada.

## Escopo
- Checkout: opção **Entrega** (quando `delivery.enabled` da unidade): endereço salvo (se logado) ou formulário com CEP → `quoteDelivery` → frete exibido → seletor de **janela** (7 dias, de `generateSlots`). Entrega exige **pagamento online** (sem pagar na entrega); exige `payments.*.enabled`.
- `placeOrder` com entrega: revalida elegibilidade e recalcula frete **no servidor**; grava `shipping_cents`, `delivery_address` (snapshot imutável), `delivery_distance_m` e `approx`; cria `delivery_slot_booking` **provisória** sob trava (`pg_advisory_xact_lock` por unidade+data+janela). Capacidade = reservas provisórias + confirmadas.
- Reserva da janela é liberada em rejeição, expiração e cancelamento; `confirmOrder` mantém.
- Frete **fixo desde a criação**: ajuste que reduz itens **não recalcula** frete; reembolso por cancelamento inclui o frete. Regra documentada em `order-lifecycle.md` (nota).
- Tabela `delivery_slot_booking` + migration única.
- Página do pedido e e-mails mostram endereço (mascarado), janela e frete.

## Fora de escopo
Pagar na entrega, múltiplos endereços por pedido, entrega fora de Tubarão.

## Critérios de aceite
- **AC-1** `placeOrder` com N+1 pedidos concorrentes para um slot de capacidade N → exatamente N sucessos.
- **AC-2** Rejeição/expiração/cancelamento liberam a vaga da janela.
- **AC-3** Total = subtotal + frete; cliente não consegue forçar frete menor (valor do cliente ignorado).
- **AC-4** Endereço fora de Tubarão ou `delivery.enabled = false` → entrega indisponível, retirada continua.
- **AC-5** Entrega com `pay_at_store`/sem pagamento online habilitado é recusada.
- **AC-6** Alterar endereço salvo depois não altera o pedido (snapshot).
- **AC-7** Cliente A não usa endereço salvo do B (IDOR).
- **AC-8** Slot do passado, dentro do `leadTime` ou lotado é recusado no servidor.
- **AC-9** E2E mobile: entrega completa com Pix (fake) e janela escolhida.

## Checklist de segurança / LGPD
- [ ] Recotação no servidor  - [ ] Snapshot de endereço  - [ ] Endereço mascarado em e-mail/página pública  - [ ] Trava de capacidade
