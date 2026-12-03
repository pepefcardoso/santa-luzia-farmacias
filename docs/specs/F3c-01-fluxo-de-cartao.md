<!-- docs/specs/F3c-01-fluxo-de-cartao.md -->
# F3c-01 — Fluxo de cartão de crédito (domínio, parcelas e página)
Fase: 3c · Depende de: F3b-05 · Tamanho: L · Protegido: sim (`modules/payments`) · ADRs: 004

## Objetivo
Pagar com cartão de crédito (à vista e parcelado sem juros) sem que dado de cartão toque o nosso servidor.

## Escopo
- `computeInstallments(totalCents, maxInstallments, minInstallmentCents)` (puro): lista de opções `n × valor` sem juros, parcela ≥ mínimo, centavos distribuídos sem perda (soma exata). Config `payments.card.maxInstallments`, `payments.card.minInstallmentCents`, `payments.card.enabled`, `payments.card.provider`.
- Abstração de captura no cliente: `CardCapture` (componente por provedor) devolve **token opaco**; o formulário da nossa página **não** possui campos que enviem PAN/CVV ao nosso servidor.
- `startCardPayment(orderId, { token, installments })`: valida pedido `AWAITING_PAYMENT`, valor e parcelas; chama `provider.createCardCharge(token)`; estados `PAID`, `IN_REVIEW` (análise antifraude: pedido continua `AWAITING_PAYMENT`, a tela mostra "em análise"; webhook/reconciliação concluem), `FAILED`.
- Recusa: mensagem **genérica** ao cliente ("Pagamento não autorizado. Confira os dados ou use outro cartão"); código detalhado só em registro interno sem PII. **3 falhas por pedido → bloqueio de 30 min**. 3DS/débito fora do escopo: se o provedor exigir autenticação, tratar como falha com mensagem genérica e registrar a ocorrência.
- Página `/pagar/[publicId]`: aba "Cartão" (opções de parcela) ao lado do Pix; CSP libera **apenas** os domínios do provedor ativo, e só nesta rota (constante por provedor em `providers/<nome>/csp.ts`).
- Documentos: `docs/security/pci.md` (responsabilidades, escopo SAQ aplicável ao método de captura escolhido, o que nunca armazenamos), `docs/ops/chargebacks.md` (como responder no portal do provedor; evidências: pedido, confirmação de retirada; política de conferir documento na retirada para pedidos pagos online — **decisão da loja**).
- Reembolso de cartão reaproveita a F3b-05 (`provider.refund`).

## Fora de escopo
Adapters reais (F3c-02/03), débito, 3DS, salvar cartão.

## Critérios de aceite
- **AC-1** `computeInstallments(10000, 3, 2000)` → 1×10000, 2×5000, 3×3333/3333/3334 (soma exata); parcela abaixo do mínimo não aparece.
- **AC-2** E2E: capturar o tráfego de rede e confirmar que **nenhum campo de cartão chega ao nosso domínio** (só o token) e que nenhum log contém token/PAN.
- **AC-3** Fake: aprovado → `PAID`; recusado → mensagem genérica; "em análise" → tela "em análise", depois `PAID` por evento.
- **AC-4** Três falhas bloqueiam novas tentativas por 30 min (relógio fixo).
- **AC-5** Parcelas inválidas (acima do máximo, abaixo do mínimo) são recusadas no servidor.
- **AC-6** CSP da `/pagar` contém apenas origens do provedor ativo; outras rotas não as contêm (teste de cabeçalho).
- **AC-7** Token reutilizado em duas cobranças é recusado/idempotente.
- **AC-8** Documentos de PCI e chargeback existem e foram revisados pelo responsável.

## Checklist de segurança
- [ ] Sem PAN/CVV  - [ ] CSP restrita  - [ ] Mensagens genéricas  - [ ] Limite de tentativas  - [ ] Validação de valor/parcela no servidor
