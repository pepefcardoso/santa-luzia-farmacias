<!-- docs/ROADMAP.md -->
# Roadmap e gates

## Corte da V1

A **V1** compreende exclusivamente até a **Fase 3a** (retirada em loja com pagamento na retirada), iniciando o piloto na unidade **Morrotes** (KM 60 permanece com `checkout.enabled=false`). Pagamentos online (Pix/cartão) e entrega em domicílio embarcam **desligados atrás de feature flags** (`payments.pix.enabled=false`, `payments.card.enabled=false`, `delivery.enabled=false`) para liberação progressiva pós-V1.

| Fase | Entrega | Escopo | Gate de saída |
|---|---|---|---|
| 0 Fundação | F0-00…F0-10 (concluída) | V1 | CI verde, staging no ar, backup restaurado, landing idêntica |
| 1 Identidade | F1-00…F1-09: dois realms, 2FA da equipe, papéis/unidades, policies, rate limit, CSP, shell admin, conta do cliente, imagem `tools` | V1 | Matriz 100% testada (código = markdown); IDOR testado; 2FA obrigatório e2e; checklist `docs/security/checklist-fase-1.md` |
| 2 Config + catálogo + estoque | F2-01…F2-08: configurações, unidades/horários, catálogo, mídia, estoque, revisão de estoque, import com quarentena, vitrine, páginas legais | V1 | Nenhum medicamento publicável (testes + auditoria manual); amostra real do CSV valida o mapeador; textos legais aprovados |
| 3a Pedido com confirmação, retirada na loja | F3-00, F3a-01…F3a-08: jobs, pedido, checkout, painel, "Lançar no Trier", acompanhamento, expiração, clientes/LGPD | **V1 (Morrotes)** | Piloto fechado em Morrotes: 10 pedidos reais lançados no Trier sem retrabalho; mediana de confirmação ≤ 60 min úteis (p90 ≤ 120 min úteis); política de troca publicada |
| 3b Pix | F3b-01…F3b-06: domínio de pagamento, link, PagBank, Cielo, webhooks/reconciliação/reembolso, arquivamento WAL/PITR (RPO ≤ 15 min) | Pós-V1 (flag) | E2E sandbox + piloto de baixo valor + WAL/PITR drill (F3b-06) aprovado + cotações de taxa registradas |
| 3c Crédito | F3c-01…F3c-05 (F3c-02 PagBank cartão+3DS; F3c-05 antifraude/3DS; F3c-03/04 Cielo SOP congelados até decisão de provedor) | Pós-V1 (flag) | Gate 3b + spec `F3c-05` (antifraude + 3DS + `IN_REVIEW`) aprovada e implementada + política de conferência de documento na retirada |
| 3d Entrega | F3d-01…F3d-05: 4 faixas de distância, CEP/rotas, checkout/agendamento, operação de entregas, conferência de documento na retirada | Pós-V1 (flag) | Piloto em 1 unidade; frete conferido em 20 endereços reais |
| 4 Evolução | Cupons, relatórios, recompra, WhatsApp Cloud API | Pós-V1 | Dados do piloto |
| 5 Integração Trier | Conector de saída + API de integração por pull | Pós-V1 | Sandbox/token Trier + permissão para rodar o conector |

Fora da V1: Pix, cartão online, entrega em domicílio, integração Trier, medicamentos, débito/3DS, boleto, cupons, relatórios, WhatsApp automático, mapa na entrega, app nativo.
Pré-requisitos humanos por fase: `docs/specs/README.md` e `docs/ops/launch-human-inputs.md`.
Repositório de portfólio: PDFs/tokens da Trier e dados reais nunca entram no repo.
