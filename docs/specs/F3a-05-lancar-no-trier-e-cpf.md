<!-- docs/specs/F3a-05-lancar-no-trier-e-cpf.md -->
# F3a-05 — "Lançar no Trier", trilho fiscal e CPF na nota
Fase: 3a · Depende de: F3a-04 · Tamanho: M · Protegido: sim (`lib/crypto.ts`) · ADRs: 002 · Leia `docs/integrations/trier/field-mapping.md`

## Objetivo
Reduzir o retrabalho de lançar o pedido no Trier à mão e registrar o andamento fiscal, com CPF opcional protegido.

## Escopo
- `lib/crypto.ts` (protegido): AES-256-GCM com `node:crypto`; chave `FIELD_ENCRYPTION_KEY` (32 bytes, base64; segredo); formato `v1:<iv>:<tag>:<ciphertext>` (rotação futura); testes de ida e volta, adulteração e chave errada.
- **Painel "Lançar no Trier"** no detalhe do pedido: tabela de itens com **copiar** por campo (`trier_code`, EAN, nome, quantidade, preço unitário, desconto), totais, frete, forma de pagamento/valor, nome/telefone, endereço de entrega, e "Copiar tudo" em texto simples. O formato final vem de `docs/design/trier-launch-fields.md`, escrito a partir da amostra real de uma venda (**ação humana**). Sem a amostra, entregar com o formato provisório documentado.
- **Trilho fiscal**: ações "Marquei no Trier" (informa nº da venda → `ENTERED`) e "NF emitida" (nº da NF e, opcional, chave de 44 dígitos com validação de dígito verificador → `INVOICED`); voltar de `ENTERED`/`INVOICED` com motivo; evento `order.fiscal_updated`; filtro "pendente de lançamento" na lista de pedidos (pedidos confirmados com `fiscal_status = NOT_ENTERED`). O trilho **não** bloqueia o fulfillment.
- **CPF na nota (opcional)**: campo no checkout (validação de CPF), cifrado em `order.invoice_cpf_enc`; exibido mascarado; "Revelar CPF" no painel fiscal exige a ação e grava auditoria `order.cpf_revealed` (sem o CPF no payload). Texto de consentimento específico no checkout. Expurgo na F3a-06.

## Fora de escopo
Integração com a API da Trier (Fase 5), geração de XML/NF.

## Critérios de aceite
- **AC-1** `encrypt`/`decrypt` ida e volta; texto adulterado ou chave diferente → erro; dois encrypts do mesmo valor geram saídas diferentes.
- **AC-2** CPF nunca aparece em log, `audit_log`, `domain_event`, e-mail ou página pública (varredura automatizada com CPF sintético).
- **AC-3** "Revelar CPF" grava auditoria com ator e pedido, sem o valor.
- **AC-4** Chave de NF com dígito verificador inválido é rejeitada; válida é aceita.
- **AC-5** Transições fiscais respeitam a ordem; voltar exige motivo e grava auditoria.
- **AC-6** Texto de "Copiar tudo" contém exatamente os itens e quantidades atuais do pedido (após revisões).
- **AC-7** Atendente de outra unidade não vê o painel (404).
- **AC-8** Fiscal não bloqueia a conclusão do pedido (teste).
- **AC-9** Checkout sem CPF funciona; CPF inválido é rejeitado com mensagem clara.

## Checklist de segurança / LGPD
- [ ] Criptografia de campo  - [ ] Revelação auditada  - [ ] Consentimento específico  - [ ] Sem CPF em lugar algum fora do campo cifrado

## Ações humanas
Gerar `FIELD_ENCRYPTION_KEY` por ambiente e guardá-la fora do repositório (perder a chave = perder os CPFs, aceitável por serem temporários); fornecer a amostra/prints da tela de venda do Trier para fechar `trier-launch-fields.md`.
