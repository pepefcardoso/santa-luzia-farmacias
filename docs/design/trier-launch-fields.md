<!-- docs/design/trier-launch-fields.md -->

# [LAYOUT PROVISÓRIO] Campos do Painel "Lançar no Trier" (F3a-05)

> **[LAYOUT PROVISÓRIO — NÃO FINAL]**
> Status: **layout provisório** — aguardando amostra real (prints/exportação de uma venda no PDV do Trier pela equipe da farmácia).
> Assim que a amostra real for registrada aqui (sem dados reais de clientes), revisar a ordem dos campos e o formato do texto de "Copiar tudo" antes de encerrar o piloto.

## Objetivo

Reduzir retrabalho e erros de digitação ao lançar manualmente um pedido da loja online no PDV Trier (ADR-002), garantindo que a atendente copie exatamente os **itens e quantidades atuais (pós-revisão)** do pedido.

## Campos exibidos no painel (com botão "Copiar" por campo)

### Cabeçalho do pedido
- **Número do pedido**: `order.number` (ex.: `SL-000123`)
- **Data/hora**: `order.createdAt` em `America/Sao_Paulo` (`pt-BR`)
- **Unidade**: `order.unitName`

### Cliente e entrega
- **Nome**: `order.contact.name`
- **Telefone**: `order.contact.phone`
- **Modalidade**: `Retirada na loja` ou `Entrega`
- **Endereço de entrega** (quando `fulfillmentType === "delivery"`): logradouro, número, complemento, bairro, cidade/UF, CEP, referência
- **CPF na nota** (opcional): exibido mascarado (`***.***.***-**`) por padrão; só é revelado sob demanda pela ação auditada `order.cpf_revealed` e **nunca** é incluído automaticamente no texto de "Copiar tudo"

### Itens atuais (somente `quantity > 0`, pós-revisão)
Cada linha exibe e permite copiar individualmente:
1. **Código Trier** (`trier_code_snapshot`, ou `—` se não preenchido)
2. **EAN** (`ean_snapshot`, ou `—`)
3. **Nome do produto** (`name_snapshot`)
4. **Quantidade atual** (`quantity`)
5. **Preço unitário** (`unit_price_cents` formatado em BRL)
6. **Desconto do item** (`R$ 0,00` na V1)
7. **Subtotal da linha** (`line_total_cents` formatado em BRL)

### Totais e pagamento
- **Subtotal**: `subtotal_cents`
- **Desconto**: `discount_cents`
- **Frete**: `shipping_cents`
- **Total**: `total_cents`
- **Forma de pagamento / valor**: modalidade (`Pagar na loja` / `Pagamento online`) e, quando já registrado na loja, meio (`Pix`, `Dinheiro`, `Cartão de débito`, `Cartão de crédito`) e valor recebido

## Formato provisório do texto "Copiar tudo" (texto simples)

```text
PEDIDO: SL-000123
UNIDADE: Santa Luzia KM 60
DATA: 04/12/2026, 20:15
MODALIDADE: Retirada na loja
CLIENTE: Maria Silva
TELEFONE: (48) 99999-1234
CPF NA NOTA: Solicitado (revelar no painel)
PAGAMENTO: Pagar na loja (R$ 49,90)

ITENS (ATUAIS):
1. [TRIER: 12345 | EAN: 7891234567890] Protetor Solar FPS 50 | Qtd: 2 | Unit: R$ 24,95 | Desc: R$ 0,00 | Subtotal: R$ 49,90

TOTAIS:
Subtotal: R$ 49,90
Desconto: R$ 0,00
Frete: R$ 0,00
TOTAL: R$ 49,90
```

> **Regra de privacidade:** o CPF em claro **nunca** entra no texto de "Copiar tudo" por padrão; a atendente copia o CPF separadamente após clicar em "Revelar CPF" (ação auditada).
