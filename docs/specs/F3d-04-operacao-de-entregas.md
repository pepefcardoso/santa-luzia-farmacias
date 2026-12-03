<!-- docs/specs/F3d-04-operacao-de-entregas.md -->
# F3d-04 — Operação de entregas no painel
Fase: 3d · Depende de: F3d-03 · Tamanho: M · Protegido: não · ADRs: 007

## Objetivo
Equipe organiza e despacha entregas por janela, com ficha imprimível, reagendamento e registro de tentativas.

## Escopo
- `/admin/entregas`: visão do dia/semana por janela (contagem, capacidade usada), lista de pedidos de entrega em separação/prontos, filtro por unidade.
- Ação **Saiu para entrega** (`markOutForDelivery`) com observação opcional (ex.: nome/telefone do motoboy, ≤ 100 caracteres); e-mail `order.out_for_delivery`.
- **Tentativa falha**: ação "Entrega não concluída" registra nota e evento `order.delivery_attempt_failed`, mantém `OUT_FOR_DELIVERY`; depois **Concluir** ou **Cancelar** (reembolso conforme a F3b-05).
- **Reagendar janela** (atendente+): valida capacidade, libera a anterior e notifica o cliente (e-mail `order.rescheduled`); auditoria.
- Ficha de entrega `/admin/pedidos/[number]/entrega` imprimível: endereço, referência, telefone, janela, observações, indicação de pago online; link "abrir no mapa" (`https://www.google.com/maps/search/?api=1&query=…`, aberto pela equipe) e link WhatsApp ao cliente.
- Painel exibe distância, frete e a marca `approx` do pedido.

## Critérios de aceite
- **AC-1** Visão por janela reflete as reservas (capacidade usada/total).
- **AC-2** Reagendar para janela lotada é recusado; para livre libera a anterior e notifica.
- **AC-3** Tentativa falha não muda o status e fica na linha do tempo/auditoria.
- **AC-4** Atendente da unidade B não vê entregas da A (404).
- **AC-5** Ficha imprimível contém só dados necessários ao entregador (sem e-mail, sem total de itens por nome além do necessário).
- **AC-6** E-mail `order.out_for_delivery` e `order.rescheduled` sem nome de produto.
- **AC-7** E2E mobile cobre despachar e concluir.
- **AC-8** Axe sem violações sérias.
