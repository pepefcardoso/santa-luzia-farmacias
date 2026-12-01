<!-- docs/security/permissions.md -->

# Matriz de permissões (deny-by-default)

Legenda: ✓ permitido · U permitido nas unidades atribuídas (`staff_unit`) · O somente registros próprios · — negado.
Cada célula vira um teste em `modules/identity/permissions.test.ts`. Mudança nesta tabela = mudança no teste, no mesmo PR.

| Ação                                                      | anon | cliente | atendente | farmacêutico | gerente      | admin |
| --------------------------------------------------------- | ---- | ------- | --------- | ------------ | ------------ | ----- |
| Ver catálogo público                                      | ✓    | ✓       | ✓         | ✓            | ✓            | ✓     |
| Criar pedido (checkout, inclui convidado)                 | ✓    | ✓       | —         | —            | —            | —     |
| Pagar via link (token do pedido)                          | ✓    | ✓       | —         | —            | —            | —     |
| Conta/endereços próprios                                  | —    | O       | —         | —            | —            | —     |
| Ver próprios pedidos                                      | —    | O       | —         | —            | —            | —     |
| Solicitar exportação/exclusão (LGPD)                      | —    | O       | —         | —            | —            | —     |
| Processar solicitação LGPD                                | —    | —       | —         | —            | —            | ✓     |
| Criar/editar produto (nome, descrição, categoria, imagem) | —    | —       | —         | ✓            | ✓            | ✓     |
| Editar preço/promoção                                     | —    | —       | —         | —            | ✓            | ✓     |
| Publicar/despublicar produto                              | —    | —       | —         | ✓            | ✓            | ✓     |
| Aprovar item em quarentena                                | —    | —       | —         | ✓            | —            | ✓     |
| Importar CSV                                              | —    | —       | —         | —            | ✓            | ✓     |
| Categorias/marcas                                         | —    | —       | —         | —            | ✓            | ✓     |
| Ver estoque e movimentos                                  | —    | —       | U         | U            | U            | ✓     |
| Editar estoque (produto e revisão)                        | —    | —       | U         | U            | U            | ✓     |
| Ver pedidos da unidade                                    | —    | —       | U         | U            | U            | ✓     |
| Confirmar / ajustar (só reduz) / recusar                  | —    | —       | U         | U            | U            | ✓     |
| Alterar status de fulfillment                             | —    | —       | U         | U            | U            | ✓     |
| Registrar dados do Trier (venda, NF)                      | —    | —       | U         | U            | U            | ✓     |
| Reenviar link de pagamento                                | —    | —       | U         | U            | U            | ✓     |
| Reabrir pedido expirado                                   | —    | —       | —         | —            | U            | ✓     |
| Cancelar pedido pago                                      | —    | —       | —         | —            | U            | ✓     |
| Reembolso total/parcial                                   | —    | —       | —         | —            | U            | ✓     |
| Ver lista de clientes/contatos                            | —    | —       | —         | —            | U            | ✓     |
| Dados legais da loja / textos de privacidade              | —    | —       | —         | —            | —            | ✓     |
| Unidades, horários, feriados                              | —    | —       | —         | —            | U            | ✓     |
| Flags (`store.enabled`, `checkout.enabled`)               | —    | —       | —         | —            | U (checkout) | ✓     |
| Kill switch "unidade fechada temporariamente"             | —    | —       | U         | U            | U            | ✓     |
| Política de pedidos (SLA, TTLs, mínimo)                   | —    | —       | —         | —            | U            | ✓     |
| `orders.confirmationMode`                                 | —    | —       | —         | —            | —            | ✓     |
| Configurações de pagamento                                | —    | —       | —         | —            | —            | ✓     |
| Configurações de entrega (faixas, slots)                  | —    | —       | —         | —            | U            | ✓     |
| Configurações de notificação                              | —    | —       | —         | —            | U            | ✓     |
| Gerenciar equipe (convites, papéis, unidades)             | —    | —       | —         | —            | —            | ✓     |
| Chaves da API de integração                               | —    | —       | —         | —            | —            | ✓     |
| Ver auditoria                                             | —    | —       | —         | —            | U            | ✓     |
| Relatórios                                                | —    | —       | —         | —            | U            | ✓     |

## Regras

- Staff: 2FA TOTP obrigatório; criação só por convite; nenhum papel altera o próprio papel; toda mudança de papel/unidade grava auditoria.
- Atendente vê apenas dados de cliente presentes no pedido que opera (nome, contato, endereço de entrega).
- Toda rota com ID tem teste de IDOR (cliente A não acessa pedido do cliente B; staff da unidade X não acessa unidade Y).
- Link de pagamento autoriza **só** o pedido do token, só para pagar.
