<!-- docs/ops/piloto-fase-3a.md -->
# Piloto da Fase 3a — retirada com pagamento na loja (1 unidade)

## Pré-requisitos (todos marcados antes de ligar `checkout.enabled`)
- [ ] Gate da Fase 2 aprovado; catálogo da unidade publicado e **estoque revisado** na página de revisão (data registrada)
- [ ] Política de trocas/arrependimento e privacidade publicadas (D-8); dados legais completos; `store.enabled` ligado só quando o painel de prontidão estiver verde
- [ ] E-mail de produção validado (SPF/DKIM) e `orders.notifyEmails` da unidade preenchido
- [ ] Atendentes convidadas, com 2FA ativo e treinadas (2 sessões de 30 min: painel, confirmar/ajustar, "Lançar no Trier", cancelar)
- [ ] Amostra da tela de venda do Trier registrada em `docs/design/trier-launch-fields.md`
- [ ] Backup recente e restore drill do mês ok
- [ ] Contato de plantão definido (quem responde se o painel cair); plano: desligar `checkout.enabled`

## Execução
1. Ligar `checkout.enabled` **só na unidade piloto**; divulgar o link a um grupo pequeno (não alterar a landing ainda).
2. Meta: **10 pedidos reais** (podem incluir os de amigos/família) de ponta a ponta: pedido → confirmação → separação → retirada → pagamento na loja → NF no Trier.
3. Registrar a cada pedido: tempo de confirmação (min úteis), itens ajustados, divergência de estoque, retrabalho no Trier, problemas de UX.

## Critérios de sucesso
- 10 pedidos lançados no Trier **sem retrabalho** (sem refazer lançamento por falta de dado)
- Mediana de confirmação ≤ 15 min úteis
- Zero pedido com item indisponível descoberto só na retirada
- Zero incidente de dado pessoal; logs/GlitchTip sem PII (amostragem)

## Encerramento
- Retrospectiva com as atendentes; ajustar specs/backlog
- Decidir: abrir para a segunda unidade e linkar a loja na landing (mudança manual e revisada)
- Só então iniciar a 3b
