<!-- docs/specs/F3c-02-pagbank-cartao.md -->
# F3c-02 — Adapter PagBank (cartão de crédito + 3DS)

> **Status: RE-ESCOPADA (pós-V1, flag `payments.card.enabled = false`).**
> PagBank é o provedor alvo para cartão de crédito. A implementação desta spec depende da aprovação prévia da spec **`F3c-05` (antifraude + 3DS)** e nunca deve habilitar `payments.card.enabled` por padrão.
> Fase: 3c · Depende de: F3c-01, F3b-03, F3c-05 (aprovada) · Tamanho: M · Protegido: sim (`modules/payments/**`, `docs/security/**`, `.env*`) · ADRs: 004, 014

## Escopo

- `createCardCharge(token, { threeDsAuthId })` no adapter PagBank usando a **API de Pedidos (`POST /orders`)**, criptografia RSA no navegador (`PagSeguro.encryptCard` com `PAGBANK_PUBLIC_KEY`) e autenticação **3DS 2.0** (`PagSeguro.authenticate3DS` + `authentication_method: { type: "THREEDS", id }`, conforme `F3c-05`).
- Emissão server-side da sessão 3DS do PagBank com rate limit por pedido + IP (nunca expor `PAGBANK_TOKEN`).
- Captura imediata, parcelas sem juros, descritor da fatura configurável (`payments.card.statementDescriptor`, ≤ limite do provedor).
- Mapeamento normalizado: `PAID` → `PAID`, `DECLINED`/`CANCELED` → `FAILED`, `IN_ANALYSIS` → `IN_REVIEW`; estorno via cancelamento do pagamento (total/parcial) conforme a documentação vigente do PagBank.
- `PagBankCardCapture` (componente cliente) integrado à página `/pagar/[publicId]`, carregando o SDK do PagBank apenas quando `payments.card.enabled = true` e `payments.card.provider = "pagbank"`, com CSP estrita documentada em `docs/security/pci.md`.
- Fixtures sintéticas (cartões de teste da documentação do sandbox ficam **fora do repositório**, citados no PR) e script manual `pnpm test:sandbox:pagbank:card`.

## Critérios de aceite

- **AC-1** Suíte de contrato de cartão + 3DS verde contra o servidor de teste (mock HTTP).
- **AC-2** Tabela de mapeamento cobre aprovado, recusado, em análise (`IN_ANALYSIS` → `IN_REVIEW`), falha 3DS e erro de comunicação.
- **AC-3** Estorno parcial e total refletem em `refund`/`payment` (F3b-05).
- **AC-4** Nada do payload de cartão (PAN/CVV/encrypted/session) em log ou `payment_event`.
- **AC-5** Sandbox manual com evidência no PR (incluindo 3DS *frictionless*, *challenge* e `IN_ANALYSIS`).

## Ações humanas

Habilitar cartão de crédito + 3DS no e-commerce do PagBank, aprovar `F3c-05` e conferir a taxa de crédito online + 3DS por escrito.
