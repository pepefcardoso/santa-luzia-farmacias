<!-- docs/specs/F3a-04-painel-de-pedidos.md -->
# F3a-04 — Painel de pedidos da equipe
Fase: 3a · Depende de: F3a-03 · Tamanho: L · Protegido: não · ADRs: 007, 011

## Objetivo
Atendentes veem, confirmam, ajustam e acompanham pedidos da unidade, inclusive no celular.

## Escopo
- `/admin/pedidos`: abas por grupo — **Novos** (`PENDING_CONFIRMATION`), **Aguardando pagamento**, **Em separação** (`CONFIRMED_PAY_AT_STORE`, `PAID`, `PREPARING`), **Prontos/Saiu**, **Finalizados** (7 dias), **Cancelados/Expirados**. Filtros: unidade (seletor do admin), busca por número/nome/telefone, data. Cartão: número, tempo desde a criação (**minutos úteis** da unidade com selo de SLA), primeiro nome, nº de itens, total, retirada/entrega, modo de pagamento, selo fiscal.
- Atualização por polling a cada 15 s (`router.refresh()`, pausa com aba oculta); aviso sonoro opcional (preferência em `localStorage`) e contador no título quando entram novos pedidos.
- `/admin/pedidos/[number]` (404 para pedido de unidade não autorizada, não 403): cabeçalho com status e **ações permitidas** (`nextStatuses` ∩ `authorize`), itens com controles de **reduzir quantidade/marcar indisponível** (com motivo) durante confirmação e separação, totais, contato (`tel:` e link WhatsApp), observação do cliente, linha do tempo (histórico + revisões), pagamento (3b), painel fiscal (F3a-05).
- Ações: **Confirmar** (modo de pagamento conforme `payments.*.enabled`; hoje só "pagar na loja" para retirada; mostra falta de saldo item a item), **Ajustar e confirmar**, **Recusar** (motivo obrigatório), **Iniciar separação**, **Pronto** (resumo das quantidades finais antes de baixar estoque), **Concluir** (em `pay_at_store`, modal registra forma e valor recebido), **Cancelar** (motivo; pago exige gerente; pergunta se devolve estoque), **Reabrir expirado** (gerente). Conflito de edição: "Pedido alterado por <nome>; recarregue" (usa `expectedStatus`/`revision`).
- Lista de separação imprimível `/admin/pedidos/[number]/separacao` (CSS de impressão: itens, EAN, quantidades).
- Bloco **Pedidos** em `/admin/configuracoes`: todas as chaves `orders.*`, `checkout.enabled` por unidade (guarda de prontidão: unidade com perfil/horário completos e ao menos uma revisão de estoque registrada).
- Cartões da página `/admin` (início): contagem de novos e em separação por unidade.

## Fora de escopo
Painel fiscal (F3a-05), pagamento online, entrega, push.

## Critérios de aceite
- **AC-1** E2E: criar pedido → aparece em Novos → confirmar → estoque reservado → separar → pronto (baixa) → concluir com recebimento.
- **AC-2** Atendente da unidade A recebe 404 ao abrir pedido da B; seletor de unidade ignora unidade não autorizada.
- **AC-3** Ajuste que tenta aumentar quantidade é recusado; redução gera revisão visível na linha do tempo e e-mail `order.adjusted`.
- **AC-4** Duas pessoas agindo no mesmo pedido: a segunda vê mensagem de conflito e nada é gravado.
- **AC-5** Selo de SLA usa minutos úteis (pedido às 19:50 em unidade que fecha às 20:00 não estoura SLA no dia seguinte antes da abertura + SLA).
- **AC-6** Cancelar pedido pago como atendente é negado; gerente consegue.
- **AC-7** Falta de saldo na confirmação lista os itens e não altera o pedido.
- **AC-8** E2E no celular (390×844) cobre fila e confirmação; axe sem violações sérias.
- **AC-9** Impressão: página de separação lista exatamente os itens e quantidades atuais.
- **AC-10** Nenhuma tela expõe e-mail/telefone a quem não pode (atendente só vê contato do pedido que opera).

## Checklist de segurança
- [ ] `withStaffAction` em todas as ações  - [ ] 404 em vez de 403 para recurso de outra unidade  - [ ] Auditoria das ações  - [ ] Zod
