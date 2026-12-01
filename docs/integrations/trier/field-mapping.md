<!-- docs/integrations/trier/field-mapping.md -->

# Mapeamento de campos (nosso → Trier `VendaEcommerceIntegracaoDto`)

| Nosso                                     | Trier                        | Observação                                                                                              |
| ----------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `order.number` (`SL-000123`)              | `numeroPedido`               | chave de vínculo e idempotência                                                                         |
| `order.created_at`                        | `dataPedido`                 | ISO 8601, fuso America/Sao_Paulo                                                                        |
| fulfillment = delivery                    | `entrega`                    | tele-entrega                                                                                            |
| endereço                                  | `enderecoEntrega`            | logradouro, numero, bairro, cidade, estado, cep, complemento, referencia                                |
| `shipping_cents`                          | `valorFrete`                 | centavos → decimal só no adapter                                                                        |
| `total_cents`                             | `valorTotalVenda`            | idem                                                                                                    |
| item (`trier_code`, qtd, preço, desconto) | `produtos[]`                 | `codigoProduto`, `quantidade`, `valorUnitario`, `valorDesconto`                                         |
| pagamento Pix                             | `pagamentoMultiplo.pix`      | `idTransacaoPIX`, `valor`                                                                               |
| pagamento cartão                          | `pagamentoMultiplo.cartao[]` | `codigo` = código do cartão no Trier (tabela de mapeamento), `numeroAutorizacao`, `qtdParcela`, `valor` |
| cliente                                   | `cliente`                    | omitir por padrão; CPF só se o cliente optar                                                            |
| nº da venda Trier                         | `numeroNota`                 | guardado em `external_ref`                                                                              |
| status                                    | `atualizar-status`           | `StatusPedido` não documentado: pendente                                                                |

Regras: dinheiro em centavos no domínio; conversão no adapter. Produto: `trier_code` ↔ `codigo`; EAN string GTIN.
Campos de produto úteis no futuro: `integracaoEcommerce`, `nomeEcommerce`, `descricaoEcommerce`, peso/dimensões, tags, departamento/categoria/laboratório.
Estoque do Trier **não** é usado (ADR-002).
