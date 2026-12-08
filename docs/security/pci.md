<!-- docs/security/pci.md -->
# Segurança de Cartão e Escopo PCI-DSS — Santa Luzia Farmácias

Referência: ADR-004 (`docs/adr/004-pagamentos-dois-provedores.md`), spec `F3c-01`.

## Princípio fundamental

**Dados de cartão de crédito nunca tocam o servidor da Santa Luzia Farmácias.**
A página `/pagar/[publicId]` delega a captura dos dados ao componente `CardCapture` do provedor ativo, que devolve exclusivamente um **token opaco de uso único**. Nossa Server Action (`startCardPaymentAction`) aceita apenas `{ publicId, token, installments, attemptId }` com validação Zod `.strict()`.

## O que NUNCA armazenamos, logamos ou transitamos no servidor

- Número completo do cartão (**PAN**)
- Código de segurança (**CVV / CVC / CID**)
- Data de validade do cartão
- Nome do titular do cartão
- Token de cartão em claro (em banco, logs, auditoria, eventos de domínio, fila de jobs ou `payment_event.payload`)

> **Observação sobre idempotência e reuso de token (`token_hash`):**
> Para impedir cobrança dupla ou reuso do mesmo token opaco em tentativas distintas, o banco persiste apenas o hash SHA-256 (`payment.token_hash`) do token opaco (nunca o token em claro). Esse hash não é exposto em DTOs, APIs ou logs.

## Divisão de responsabilidades

| Responsabilidade | Dono |
|---|---|
| Captura segura dos dados do cartão, tokenização, armazenamento de PAN/CVV e comunicação com bandeiras/emissores | Provedor de pagamento homologado (PagBank ou Cielo) |
| Integridade da página `/pagar/[publicId]`, CSP restrita com nonce liberando apenas as origens do provedor ativo e somente nesta rota | Aplicação Santa Luzia Farmácias |
| Validação de valor e parcelas exclusivamente no servidor a partir do banco de dados | Aplicação Santa Luzia Farmácias |
| Bloqueio de tentativas (3 falhas por pedido → 30 min) e mensagens genéricas sem vazamento de motivo do emissor | Aplicação Santa Luzia Farmácias |
| Gestão de credenciais dos provedores somente via variáveis de ambiente (`PAGBANK_TOKEN`, `CIELO_MERCHANT_KEY`) | Infraestrutura / Operação |
| Revisão periódica de conformidade e assinatura do questionário SAQ junto ao adquirente | Responsável legal / Operação da farmácia |

## Escopo PCI-DSS (SAQ aplicável conforme o método de captura)

O questionário de autoavaliação (SAQ) depende do método de captura adotado na homologação do provedor (F3c-02 PagBank / F3c-03 Cielo):

1. **SAQ A (Menor escopo):** aplicável **somente** se todos os campos de cartão forem renderizados dentro de **iframes / campos hospedados** do provedor, sem que o JavaScript da nossa página tenha acesso ao DOM dos dados do cartão.
2. **SAQ A-EP (Adotado para Cielo — F3c-03):** aplicável porque o **Silent Order Post (SOP)** da Cielo não oferece campos hospedados em iframe — nossa página `/pagar/[publicId]` renderiza os `<input>` de cartão (sem atributo `name` e fora de `<form action>`) e o componente `CieloCardCapture` envia os dados diretamente do navegador para a Cielo (`https://transaction.pagador.com.br` / `https://transactionsandbox.pagador.com.br`), devolvendo apenas o `PaymentToken` opaco (GUID, uso único, validade 20 min) ao nosso servidor.
   - **Origens CSP liberadas exclusivamente em `/pagar/*` quando `payments.card.provider = cielo`:** `connect-src 'self' https://transaction.pagador.com.br https://transactionsandbox.pagador.com.br` (sem curingas; `frame-src 'none'`; `script-src` com nonce e `'strict-dynamic'`, sem origens externas).
   - **Requisitos PCI-DSS v4.0 aplicáveis ao SAQ A-EP:** manter CSP estrita com nonce (6.4.3), monitoramento de integridade da página de pagamento (11.6.1), nenhum dado de cartão transitando ou persistido no servidor, e preenchimento formal do SAQ A-EP junto à Cielo antes do piloto.

**Ação pendente antes do piloto com cartão:** confirmar formalmente o SAQ A-EP junto à Cielo (ou avaliar SAQ A caso o provedor escolhido no piloto ofereça campos hospedados em iframe) e preencher a assinatura abaixo.

## Controles técnicos implementados

- Cabeçalhos exclusivos em `/pagar/*`: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `frame-ancestors 'none'`.
- CSP com `nonce` por requisição em `/pagar/*`; origens externas declaradas por provedor em `modules/payments/providers/<nome>/csp.ts` e injetadas **somente** quando `payments.card.enabled = true` e apenas para o provedor ativo.
- Redação automática de chaves sensíveis no `pino` (`lib/logger.ts`) e verificação `assertNoPaymentSensitiveData` em payloads de pagamento.
- 3DS / débito / armazenamento de cartão para recompra estão fora do escopo V1. Se o provedor exigir autenticação 3DS, a cobrança é tratada como falha genérica ao cliente e registrada apenas com código interno sem PII.

## Aprovação / Revisão

- **Revisado por:** ______________________________
- **Data:** ____/____/________
