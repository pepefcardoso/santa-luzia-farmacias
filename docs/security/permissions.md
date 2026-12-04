<!-- docs/security/permissions.md -->
# Matriz de permissões (deny-by-default)

Legenda: ✓ permitido · U permitido nas unidades atribuídas (`staff_unit`) · O somente registros próprios · — negado.
**Esta tabela é lida por teste** (`modules/identity/permissions.test.ts`): o formato das linhas (`| Ação | anon | cliente | atendente | farmacêutico | gerente | admin |`) não pode mudar.
Mudança aqui = mudança em `modules/identity/permissions.ts` e nos testes, no mesmo PR.

| Ação | anon | cliente | atendente | farmacêutico | gerente | admin |
|---|---|---|---|---|---|---|
| Ver catálogo público | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Criar pedido (checkout, inclui convidado) | ✓ | ✓ | — | — | — | — |
| Ver/pagar pedido via link de acesso (token do pedido) | ✓ | ✓ | — | — | — | — |
| Conta/endereços próprios | — | O | — | — | — | — |
| Ver próprios pedidos | — | O | — | — | — | — |
| Solicitar exportação/exclusão (LGPD) | — | O | — | — | — | — |
| Processar solicitação LGPD | — | — | — | — | — | ✓ |
| Criar/editar produto (nome, descrição, categoria, imagem) | — | — | — | ✓ | ✓ | ✓ |
| Editar preço/promoção | — | — | — | — | ✓ | ✓ |
| Publicar/despublicar produto | — | — | — | ✓ | ✓ | ✓ |
| Publicar produto de categoria com revisão obrigatória | — | — | — | ✓ | — | ✓ |
| Aprovar item em quarentena | — | — | — | ✓ | — | ✓ |
| Importar CSV | — | — | — | — | ✓ | ✓ |
| Categorias/marcas | — | — | — | — | ✓ | ✓ |
| Marcar categoria como vendável / exigir revisão | — | — | — | — | — | ✓ |
| Ver estoque e movimentos | — | — | U | U | U | ✓ |
| Editar estoque (produto e revisão) | — | — | U | U | U | ✓ |
| Ver pedidos da unidade | — | — | U | U | U | ✓ |
| Confirmar / ajustar (só reduz) / recusar | — | — | U | U | U | ✓ |
| Alterar status de fulfillment | — | — | U | U | U | ✓ |
| Registrar recebimento na loja (pedido pago na retirada) | — | — | U | U | U | ✓ |
| Registrar dados do Trier (venda, NF) | — | — | U | U | U | ✓ |
| Reenviar link de pagamento | — | — | U | U | U | ✓ |
| Reabrir pedido expirado | — | — | — | — | U | ✓ |
| Cancelar pedido pago | — | — | — | — | U | ✓ |
| Reembolso total/parcial | — | — | — | — | U | ✓ |
| Ver lista de clientes/contatos | — | — | — | — | U | ✓ |
| Dados legais da loja / textos de privacidade | — | — | — | — | — | ✓ |
| Unidades, horários, feriados | — | — | — | — | U | ✓ |
| Flags (`store.enabled`, `checkout.enabled`) | — | — | — | — | U (checkout) | ✓ |
| Kill switch "unidade fechada temporariamente" | — | — | U | U | U | ✓ |
| Política de pedidos (SLA, TTLs, mínimo) | — | — | — | — | U | ✓ |
| `orders.confirmationMode` | — | — | — | — | — | ✓ |
| Configurações de pagamento | — | — | — | — | — | ✓ |
| Configurações de entrega (faixas, slots) | — | — | — | — | U | ✓ |
| Configurações de notificação | — | — | — | — | U | ✓ |
| Gerenciar equipe (convites, papéis, unidades) | — | — | — | — | — | ✓ |
| Chaves da API de integração | — | — | — | — | — | ✓ |
| Ver auditoria | — | — | — | — | U | ✓ |
| Relatórios | — | — | — | — | U | ✓ |

## Regras
- Equipe: 2FA TOTP obrigatório; criação só por convite; nenhum papel altera o próprio papel; mudança de papel/unidade grava auditoria; desativar revoga sessões.
- Atendente vê apenas dados de cliente presentes no pedido que opera (nome, contato, endereço de entrega).
- Toda rota com ID tem teste de IDOR (cliente A não acessa pedido do cliente B; staff da unidade X não acessa a unidade Y).
- Link de acesso autoriza **só** o pedido do token e só as ações do escopo (`view` lê; `pay` paga).
- "Relatórios" está na matriz por compatibilidade, mas **não há tela de relatórios na V1** (D-5).
