<!-- docs/ops/pickup-id-policy.md -->
# Política de Conferência de Documento na Retirada (Pós-V1 — Cartão Online)

> **Escopo:** aplicável a partir da **Fase 3c** (pedidos pagos com cartão de crédito online e retirados na loja física).
> **Na V1 (pagamento na loja):** o pagamento é presencial no balcão; esta política entra em vigor antes de ligar `payments.card.enabled = true`.
> Implementação técnica detalhada na spec **`docs/specs/F3d-05-conferencia-documento-retirada.md`**.

## 1. Regras obrigatórias no balcão

1. **Conferência obrigatória para o titular:** em toda retirada de pedido pago online com cartão de crédito, a atendente **deve** solicitar documento oficial com foto do retirante e conferir visualmente se o nome corresponde ao nome registrado no pedido.
2. **Retirada por terceiros:** somente permitida mediante **autorização prévia do comprador** (registrada no fluxo do pedido ou confirmada com o comprador pelo canal oficial cadastrado antes da entrega). O terceiro também deve apresentar documento oficial com foto para conferência visual do nome autorizado.
3. **Recusa em caso de divergência:** se o documento não corresponder ao titular nem a terceiro autorizado, **não entregar o pedido**; acionar a gerência da unidade e registrar a ocorrência.

## 2. Minimização de dados (LGPD — obrigatório)

- **PROIBIDO armazenar número de RG, CNH, CPF do retirante ou tirar foto/cópia do documento.**
- O sistema registra **exclusivamente** na auditoria (`audit_log` / evento `order.pickup_id_verified`):
  - confirmação booleana `"documento com foto verificado"` (`verified: true`);
  - tipo de retirante (`"buyer"` ou `"authorized_third_party"`);
  - identificador da atendente (`actorId`) e data/hora UTC (`timestamp`).
- Nenhum número de documento pode ser digitado em campos de observação livre do pedido.

## 3. Objetivo antifraude e chargeback

- Reduzir risco de chargeback por contestação de entrega ("não recebi o produto" / compra com cartão clonado) mantendo evidência auditável de conferência presencial sem criar passivo de armazenamento de documentos pessoais (ver também `docs/ops/chargebacks.md`).
