<!-- docs/ops/chargebacks.md -->
# Procedimento Operacional de Chargebacks (Contestações de Cartão)

Referência: ADR-004 (`docs/adr/004-pagamentos-dois-provedores.md`), spec `F3c-01`.

## O que é um chargeback

É a contestação de uma compra no cartão de crédito aberta pelo titular diretamente junto ao banco emissor (ex.: desacordo comercial, compra não reconhecida ou fraude). O provedor de pagamento (PagBank ou Cielo) notifica a farmácia por e-mail e no portal do estabelecimento, abrindo um prazo curto (normalmente **5 a 10 dias corridos**) para envio de defesa.

## Como responder no portal do provedor

1. **Acessar o portal do provedor ativo** (PagBank ou Cielo) com credenciais administrativas (com 2FA).
2. **Localizar a transação contestada** usando o `providerRef` exibido no bloco **Pagamento** da tela `/admin/pedidos/[número]`.
3. **Verificar o motivo da contestação** e o prazo limite para envio de documentos.
4. **Decidir entre aceitar ou contestar (defesa):**
   - Se o pedido foi cancelado ou houve erro operacional comprovado, aceitar o chargeback ou confirmar se já houve reembolso processado (enviar comprovante do reembolso).
   - Se o pedido foi separado e entregue/retirado corretamente, reunir as evidências abaixo e submeter a defesa antes do vencimento do prazo.
5. **Registrar o desfecho internamente** (anotação operacional / auditoria financeira) para conciliação contábil.

## Evidências a anexar na defesa

- **Resumo do pedido** (`/admin/pedidos/[número]`): número do pedido, data/hora de criação, itens comprados (perfumaria/cosméticos/higiene/fraldas), valor total, unidade de retirada e histórico de status (`PENDING_CONFIRMATION → AWAITING_PAYMENT → PAID → PREPARING → READY → COMPLETED`).
- **Dados do pagamento**: identificador da transação no provedor (`providerRef`), data/hora da confirmação (`paid_at`) e número de parcelas.
- **Comprovante fiscal**: número da venda no Trier e número/chave da NFC-e / NF-e emitida.
- **Comprovante de retirada / entrega**:
  - Data e hora da conclusão (`completed_at`) e atendente responsável pela entrega na unidade.
  - Recibo assinado ou registro de conferência na retirada (conforme política abaixo).
- **Comunicação com o cliente** (se aplicável): registro de e-mails transacionais enviados (`order.received`, `order.paid`, `order.ready`) ou conversa de suporte no WhatsApp oficial da unidade.

> **Atenção LGPD:** enviar ao portal do provedor **somente** os dados estritamente necessários à defesa da contestação. Nunca expor dados de outros pedidos ou clientes.

## Política de conferência de documento na retirada (DECISÃO DA LOJA — PENDENTE)

> **[DECISÃO PENDENTE DA LOJA]**
> Definir antes do piloto com cartão de crédito qual será o procedimento padrão no balcão para retirada de pedidos **pagos online** (Pix ou cartão):
> - [ ] **Opção A:** Exigir apresentação de documento oficial com foto do comprador (ou autorização prévia para terceiro) + assinatura em comprovante de retirada para todos os pedidos pagos online.
> - [ ] **Opção B:** Exigir documento com foto + assinatura apenas acima de um valor limite (ex.: R$ ______) ou para pagamentos com cartão de crédito.
> - [ ] **Opção C:** Conferência simples do número do pedido e nome do comprador (maior agilidade no balcão, menor taxa de sucesso em defesa de chargeback por fraude).

## Aprovação / Revisão

- **Revisado por:** ______________________________
- **Data:** ____/____/________
