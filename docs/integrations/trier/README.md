<!-- docs/integrations/trier/README.md -->

# Integração Trier (futura, Fase 5)

Não implementada na V1 (ADR-002/003). Esta pasta guarda o contrato para o futuro.
Os PDFs da Trier (API SGF e API PDV v9.0.0) ficam em `docs/integrations/trier/vendor/`, **ignorado pelo git**. Nunca commitar PDFs nem tokens.

## Fatos relevantes das APIs

- SGF (`/integracao/*`): produtos, estoque, preço por filial, vendas. PDV (`/api/*`): efetuar/finalizar venda, emitir NF, XML.
  `efetuar-venda` existe nas duas: a Trier decide qual usar.
- Roda na máquina da loja (`http://<ip>:4647/sgfpod1`, Bearer fornecido pela Trier, homologação com parcerias@grupotrier.com.br).
- Sem webhook: sync por `obter-alterados-v1` (`dataInicial`/`dataFinal`, `primeiroRegistro`/`quantidadeRegistros`).
- Produto: `codigo` (código reduzido) é a chave; `codigoBarras` vem como inteiro (perde zero à esquerda: normalizar para string GTIN).
- `numeroPedido` (nosso ID) vincula a venda; sem idempotency key documentada → consultar `consultar-venda` antes de reenviar.
- `cliente` é opcional, mas exige `numeroCpfCnpj` se enviado → **omitir por padrão** (LGPD).

## Pontos em aberto

Ver `open-questions.md`.
