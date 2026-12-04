<!-- docs/specs/F3c-02-pagbank-cartao.md -->
# F3c-02 — Adapter PagBank (cartão de crédito)
Fase: 3c · Depende de: F3c-01, F3b-03 · Tamanho: M · Protegido: sim · ADRs: 004

## Escopo
- `createCardCharge(token)` no adapter PagBank usando a **API de Pedidos** e a criptografia de cartão no navegador fornecida pelo PagBank (chave pública em `PAGBANK_PUBLIC_KEY`, não secreta; o JS do provedor só carrega em `/pagar`). Captura imediata, parcelas sem juros, descritor da fatura configurável (`payments.card.statementDescriptor`, ≤ limite do provedor).
- Mapeamento: autorizado/pago, recusado, em análise (`IN_ANALYSIS`) → `PAID`/`FAILED`/`IN_REVIEW`; estorno via cancelamento do pagamento (total/parcial) conforme a documentação.
- `CardCapture` do PagBank (componente cliente) integrado à página.
- Fixtures sintéticas (cartões de teste da documentação do sandbox ficam **fora do repositório**, citados no PR) e script manual `pnpm test:sandbox:pagbank:card`.

## Critérios de aceite
- **AC-1** Suíte de contrato de cartão verde contra o servidor de teste.
- **AC-2** Tabela de mapeamento cobre aprovado, recusado, em análise e erro de comunicação.
- **AC-3** Estorno parcial e total refletem em `refund`/`payment` (F3b-05).
- **AC-4** Nada do payload de cartão em log/`payment_event`.
- **AC-5** Sandbox manual com evidência no PR.

## Ações humanas
Habilitar cartão de crédito no e-commerce do PagBank e conferir a taxa de crédito online por escrito.
