<!-- docs/specs/README.md -->
# Specs e fluxo de execução

Leia antes: `docs/design/phase-1-3-overview.md`, `data-model.md`, `order-lifecycle.md`, `security-design.md`, `settings-catalog.md`, `notifications-catalog.md`.

## Prompt para despachar um agente
```text
Leia AGENTS.md, docs/design/phase-1-3-overview.md e os ADRs/documentos citados na spec docs/specs/<ID>-<slug>.md.
Implemente somente essa spec. Escreva o plano (3–6 linhas) na descrição do PR antes de codar.
Cumpra os critérios de aceite com testes (nomeie cada teste com o ID do AC) e rode `pnpm check`; rode `pnpm test:int` e `pnpm test:e2e` quando a spec exigir.
Se algo faltar ou for ambíguo, pare e registre em "Dúvidas" no PR. Não invente requisito nem dependência.
Abra PR para a branch feat/<ID>-<slug> seguindo o template. Caminho protegido tocado = rótulo `needs-human`.
```

## Fluxo
spec aprovada por você → agente implementador → agente revisor (contexto limpo, checklist do template) → CI → merge humano (obrigatório em caminho protegido).
Revisor confere também: invariantes do AGENTS.md, matriz de permissões, ausência de PII em logs, nomes de testes com o ID do AC.

## Ordem
Ver `docs/design/phase-1-3-overview.md` (seção "Ordem de execução e paralelismo").

## Fase 1 — Identidade
F1-00 ajustes de fundação · F1-01 base de dados e auditoria · F1-02 e-mail transacional · F1-03 realm do cliente · F1-04 realm da equipe · F1-05 autorização · F1-06 rate limit e cabeçalhos · F1-07 shell admin, equipe e auditoria · F1-08 conta do cliente e LGPD

## Fase 2 — Configuração, catálogo e estoque
F2-01 configurações e unidades · F2-02 catálogo · F2-03 mídia · F2-04 ledger de estoque · F2-05 revisão de estoque · F2-06 importação e quarentena · F2-07 vitrine pública · F2-08 páginas legais e consentimento

## Fase 3a — Pedido com retirada
F3-00 jobs · F3a-01 domínio do pedido · F3a-02 acesso, acompanhamento e e-mails de pedido · F3a-03 carrinho e checkout · F3a-04 painel de pedidos · F3a-05 Lançar no Trier e CPF na nota · F3a-06 jobs do ciclo de vida · F3a-07 clientes e LGPD admin · F3a-08 alertas push (opcional)

## Fase 3b/3c/3d (pós-V1, atrás de feature flags — ver ADR-014)
- **3b Pix:** F3b-01…05 pagamentos Pix · **F3b-06** arquivamento WAL + PITR drill (RPO ≤ 15 min, pré-requisito bloqueante para ligar Pix)
- **3c Crédito:** F3c-01 fluxo de cartão · **F3c-02** (re-escopada) PagBank cartão + 3DS · **F3c-05** (aguardando aprovação) antifraude + 3DS · F3c-03/04 Cielo SOP (**CONGELADAS** até decisão de provedor; não deletar)
- **3d Entrega:** F3d-01…04 entrega (4 faixas de distância) · **F3d-05** conferência de documento na retirada (`order.pickup_id_verified`) e autorização de terceiros

## Pré-requisitos humanos (calendário sugerido)
| Quando | O quê |
|---|---|
| Antes de F1-02 | Conta SMTP (SES, Resend ou outro) com domínio verificado (SPF/DKIM) para `MAIL_FROM`; segredos de auth em `.env`/`.env.staging` |
| Antes de F1-04 | Decidir e-mail do primeiro admin (`scripts/create-admin.ts`) |
| Durante a Fase 2 | Texto de privacidade/termos/trocas (jurídico/contador); categorias vendáveis aprovadas pelo RT; amostra de CSV/XLSX do Trier |
| Antes de F3a piloto | Escolher unidade do piloto, e-mails de alerta da unidade, política de troca publicada |
| Durante a 3a | Cotação de taxas de e-commerce (Pix e crédito) do PagBank e da Cielo, por escrito; solicitar habilitação/homologação de e-commerce (o PagBank informa prazo de dias úteis) |
| Antes de F3b-03/04 | Credenciais de sandbox dos provedores |
| Antes de F3d-02 | Chave do provedor de rotas (OpenRouteService) e conferência do código IBGE de Tubarão |
