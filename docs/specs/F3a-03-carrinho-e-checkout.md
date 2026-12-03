<!-- docs/specs/F3a-03-carrinho-e-checkout.md -->
# F3a-03 — Carrinho e checkout (retirada, pagar na loja)
Fase: 3a · Depende de: F3a-02 · Tamanho: L · Protegido: não · ADRs: 007, 011

## Objetivo
Cliente monta o carrinho por unidade e envia o pedido para confirmação da loja.

## Escopo
- **Carrinho no cliente** (`localStorage` `sl_cart_v1`: `{ unitSlug, items: [{ productId, qty }] }`; **sem preço**). Trocar de unidade com itens pede confirmação e esvazia. Página `/carrinho` e mini-carrinho.
- Server Action `quoteCart(unitSlug, items)`: devolve linhas com preço/promoção atuais, rótulo de disponibilidade, limite máximo (`min(disponível, max_per_cart)`), avisos (indisponível, preço mudou, removido), totais, status da unidade (aberta/fechada/`temporarilyClosed`). Rate limit.
- Botão "Adicionar ao carrinho" nas páginas da vitrine **quando** `checkout.enabled` da unidade; senão permanece o CTA de WhatsApp.
- `/checkout`: (1) unidade e **retirada** (entrega aparece desativada "em breve" até a 3d), (2) contato (nome, e-mail, telefone BR com DDD; pré-preenchido se logado), (3) pagamento: **"Pagar na loja"** (e, quando habilitado na 3b, "Pagar online — enviaremos o link após a confirmação"), (4) observação (≤ 200 caracteres, com aviso "não informe dados de saúde"), (5) aceite de termos/privacidade (checkbox, grava `consent` com `subject_type = guest`/`customer`), revisão e envio.
- Server Action `placeOrder`: Zod; rate limit (5/10 min/IP e 10/dia por e-mail); honeypot; recotação **no servidor** (ignora qualquer preço do cliente); valida `checkout.enabled`, `unit.temporarilyClosed`, `store.enabled`, `orders.minTotalCents`, `orders.maxItemsPerOrder`, `orders.maxOpenPerCustomer` (por cliente ou por e-mail+telefone) — **todas as leituras de configuração usadas em decisão de bloqueio/validação usam `getSetting(..., { fresh: true })`**; `idempotency_key` por tentativa (UUID em `sessionStorage`); cria o pedido (`PENDING_CONFIRMATION`), enfileira e-mails, define cookie de acesso `view` e redireciona para `/pedido/[publicId]`.
- Fora do expediente: permitido pedir; a tela informa "será confirmado a partir de <próxima abertura>" (`nextOpening`).
- Sem reserva de estoque neste momento (ADR-011).

## Fora de escopo
Entrega, pagamento online, cupons, carrinho persistente no servidor.

## Critérios de aceite
- **AC-1** Preço adulterado no cliente é ignorado: o pedido usa o preço do servidor (teste de integração).
- **AC-2** `placeOrder` repetido com a mesma chave não cria segundo pedido.
- **AC-3** Produto despublicado/indisponível entre o carrinho e o envio gera aviso e impede o envio até ajustar.
- **AC-4** Sem aceite dos termos o envio é recusado; com aceite o `consent` é gravado com a versão.
- **AC-5** Excedeu `maxOpenPerCustomer` → recusado com mensagem clara; 6º pedido em 10 min/IP → 429.
- **AC-6** Unidade `temporarilyClosed` ou `checkout.enabled = false` → checkout bloqueado com explicação.
- **AC-7** Campo honeypot preenchido → recusado sem pista ao bot.
- **AC-8** E2E (390×844 e desktop): adicionar, ajustar quantidade, checkout como convidado e logado, ver página do pedido.
- **AC-9** Nenhum dado pessoal em log/evento; observação do cliente não vai para log.
- **AC-10** Axe sem violações sérias em carrinho e checkout.

## Checklist de segurança / LGPD
- [ ] Recotação no servidor  - [ ] Idempotência  - [ ] Rate limit  - [ ] Minimização (sem CPF aqui; CPF na F3a-05)  - [ ] Consent versionado
