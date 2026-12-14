<!-- docs/specs/F3c-03-cielo-cartao.md -->
# [CONGELADA] F3c-03 — Adapter Cielo (cartão de crédito)

> **Status: CONGELADA (FROZEN).** Mantida no repositório sem exclusão enquanto o provedor oficial de cartão online é definido (atualmente **PagBank** via `F3c-02` + `F3c-05`). Não expandir nem habilitar `payments.card.provider = "cielo"` em produção sem nova decisão explícita e spec de 3DS/antifraude equivalente.

Fase: 3c · Depende de: F3c-01, F3b-04 · Tamanho: M · Protegido: sim · ADRs: 004, 014

## Escopo
- `createCardCharge(token)` no adapter Cielo usando **tokenização do cartão no navegador** (modelo "Silent Order Post" da documentação) e cobrança com o token, captura imediata e parcelas sem juros. Seguir a documentação atual da API e-commerce 3.0; registrar as páginas usadas no PR.
- Mapeamento de status e códigos de retorno → `PAID`/`FAILED`/`IN_REVIEW` (inclui análise antifraude quando habilitada na conta). Estorno/cancelamento total e parcial.
- `CardCapture` da Cielo integrado à página; CSP só com as origens exigidas.
- Fixtures sintéticas e script manual `pnpm test:sandbox:cielo:card`.

## Critérios de aceite
- **AC-1** Suíte de contrato de cartão verde.
- **AC-2** Mapeamento cobre aprovado, não autorizado, em análise, erro de comunicação (tabela testada).
- **AC-3** Troca de `payments.card.provider` entre `pagbank` e `cielo` sem alterar o domínio (integração com os dois fakes HTTP).
- **AC-4** Merchant key e token de cartão fora de logs/payloads.
- **AC-5** Sandbox manual com evidência no PR.

## Ações humanas
Habilitar cartão no e-commerce da Cielo; taxa de crédito online por escrito; credenciais de sandbox.
