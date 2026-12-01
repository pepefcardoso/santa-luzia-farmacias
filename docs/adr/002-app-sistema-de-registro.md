<!-- docs/adr/002-app-sistema-de-registro.md -->

# ADR-002 — App como sistema de registro; estoque manual

Status: Aceito · 2026-11-30

## Contexto

O estoque do Trier está incorreto. O Trier emite NF e controla o caixa; a integração futura não pode ser pré-requisito.

## Decisão

- Produtos, preços, disponibilidade, clientes e pedidos vivem no app. Atendentes lançam a venda e emitem a NF no Trier manualmente.
- Estoque é **manual e permanente** (ADR-008), mesmo após integração futura (`stock.source = manual` até haver reconciliação).
- Preparação para integração: portas `CatalogSource`, `StockSource`, `SalesSink` (implementações V1: manual/noop);
  tabela `external_ref(provider, entity_type, entity_id, external_id, synced_at, hash)`;
  tabela `domain_event` append-only; configuração `catalog.source = manual | trier`.
- Pedido tem dois trilhos: fulfillment e fiscal (`NOT_ENTERED → ENTERED → INVOICED`, preenchido à mão).

## Consequências

- Funciona sem depender do Trier. Integração futura automatiza só o trilho fiscal e o catálogo.
  − Dupla digitação (site + Trier) até a Fase 5. Mitigação: tela "Lançar no Trier" com copiar por campo.
  Nenhum código fora de `modules/integrations/trier/` pode conhecer DTOs da Trier.
