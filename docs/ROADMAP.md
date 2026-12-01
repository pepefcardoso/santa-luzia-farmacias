<!-- docs/ROADMAP.md -->

# Roadmap e gates

| Fase                                        | Entrega                                                                                                                                                              | Gate de saída                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 0 Fundação                                  | Specs F0-00…F0-10                                                                                                                                                    | CI verde, staging no ar, backup restaurado, landing idêntica                   |
| 1 Identidade                                | Better Auth, 2FA staff, papéis/unidades, `audit_log`, rate limit, policies                                                                                           | Matriz de permissões 100% testada; IDOR testado                                |
| 2 Config + catálogo + estoque               | Blocos Loja/Unidades/Flags; CRUD de produto; import (mapeador testado com fixtures sintéticas); quarentena; estoque por unidade; revisão de estoque; vitrine pública | Nenhum medicamento publicável; amostra real do CSV valida o mapeador           |
| 3a Pedido com confirmação, retirada na loja | Carrinho por unidade, pedido, painel do atendente, "Lançar no Trier", e-mail + botão WhatsApp                                                                        | Piloto fechado em 1 unidade: 10 pedidos reais lançados no Trier sem retrabalho |
| 3b Pix                                      | `PaymentProvider`, fakes, contract tests, tela por link; PagBank; Cielo                                                                                              | E2E sandbox + piloto de baixo valor + restore de backup testado                |
| 3c Crédito                                  | Token no navegador, parcelas, `IN_REVIEW`                                                                                                                            | Idem                                                                           |
| 3d Entrega                                  | Frete por distância (OpenRouteService com cache), slots, status de entrega                                                                                           | Piloto em 1 unidade                                                            |
| 4 Evolução                                  | Cupons, relatórios, recompra, WhatsApp Cloud API                                                                                                                     | Dados do piloto                                                                |
| 5 Integração Trier                          | Conector de saída + API de integração                                                                                                                                | Sandbox/token Trier + permissão para rodar o conector                          |

Pré-requisito da 3b: cotação de taxas de e-commerce (Pix, crédito) do PagBank e da Cielo, por escrito.
Repositório de portfólio: PDFs/tokens da Trier e dados reais nunca entram no repo.
