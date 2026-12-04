<!-- docs/ROADMAP.md -->
# Roadmap e gates

| Fase | Entrega | Gate de saída |
|---|---|---|
| 0 Fundação | F0-00…F0-10 (concluída) | CI verde, staging no ar, backup restaurado, landing idêntica |
| 1 Identidade | F1-00…F1-08: dois realms, 2FA da equipe, papéis/unidades, policies, rate limit, CSP, shell admin, conta do cliente | Matriz 100% testada (código = markdown); IDOR testado; 2FA obrigatório e2e; checklist `docs/security/checklist-fase-1.md` |
| 2 Config + catálogo + estoque | F2-01…F2-08: configurações, unidades/horários, catálogo, mídia, estoque, revisão de estoque, import com quarentena, vitrine, páginas legais | Nenhum medicamento publicável (testes + auditoria manual); amostra real do CSV valida o mapeador; textos legais aprovados |
| 3a Pedido com confirmação, retirada na loja | F3-00, F3a-01…F3a-08: jobs, pedido, checkout, painel, "Lançar no Trier", acompanhamento, expiração, clientes/LGPD | Piloto fechado em 1 unidade: 10 pedidos reais lançados no Trier sem retrabalho; política de troca publicada |
| 3b Pix | F3b-01…F3b-05: domínio de pagamento, link, PagBank, Cielo, webhooks/reconciliação/reembolso | E2E sandbox + piloto de baixo valor + restore de backup testado + cotações de taxa registradas |
| 3c Crédito | F3c-01…F3c-03 | Idem + antifraude/`IN_REVIEW` exercitado |
| 3d Entrega | F3d-01…F3d-04 | Piloto em 1 unidade; frete conferido em 20 endereços reais |
| 4 Evolução | Cupons, relatórios, recompra, WhatsApp Cloud API | Dados do piloto |
| 5 Integração Trier | Conector de saída + API de integração por pull | Sandbox/token Trier + permissão para rodar o conector |

Fora da V1: integração Trier, medicamentos, débito/3DS, boleto, cupons, relatórios, WhatsApp automático, mapa na entrega, app nativo.
Pré-requisitos humanos por fase: `docs/specs/README.md`.
Repositório de portfólio: PDFs/tokens da Trier e dados reais nunca entram no repo.
