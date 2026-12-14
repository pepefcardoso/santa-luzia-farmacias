<!-- docs/ops/piloto-fase-3a.md -->
# Piloto da Fase 3a (V1) — retirada com pagamento na loja (Unidade Morrotes)

## Escopo do corte V1

- **Unidade piloto:** **Morrotes** (`morrotes`). A unidade **KM 60** (`km60`) permanece com `checkout.enabled = false` durante o piloto.
- **Modalidade e pagamento:** somente retirada em loja com pagamento na retirada (`pay_at_store`).
- **Flags desligadas por design na V1:** `payments.pix.enabled = false`, `payments.card.enabled = false`, `delivery.enabled = false`.
- **Backup V1:** RPO 1 h (dump horário) / RTO 4 h (dump noturno completo com uploads + dump pré-deploy).
- **Plantão técnico e kill switch:** dono do repositório (resposta em até 30 min em horário comercial; próximo dia útil fora do expediente); kill switch operacional = `checkout.enabled = false` por unidade.

## Pré-requisitos (todos marcados antes de ligar `checkout.enabled` em Morrotes)

- [ ] Gate da Fase 2 aprovado; catálogo da unidade Morrotes publicado e **estoque revisado** na página de revisão (data registrada)
- [ ] Política de trocas/arrependimento, termos e privacidade aprovados pelo jurídico e publicados (D-8); dados legais completos (`docs/ops/launch-human-inputs.md`); `store.enabled` ligado somente quando o painel de prontidão estiver verde
- [ ] Amazon SES (`sa-east-1`, subdomínio `mail.`, SPF + DKIM + DMARC) validado fora do sandbox e `orders.notifyEmails` de Morrotes preenchido
- [ ] Atendentes de Morrotes convidadas, com 2FA TOTP ativo e treinadas (2 sessões de 30 min: painel, confirmar/ajustar, "Lançar no Trier", cancelar)
- [ ] Amostra da tela de venda do Trier registrada em `docs/design/trier-launch-fields.md`
- [ ] Backup horário + noturno ativos (heartbeats verdes) e restore drill do mês aprovado (`docs/runbooks/restore-drill.md`)
- [ ] Plantão técnico confirmado e teste de kill switch (`checkout.enabled = false` em Morrotes) validado

## Execução

1. Ligar `checkout.enabled = true` **somente em Morrotes**; divulgar o link a um grupo pequeno (não alterar a landing ainda).
2. Meta: **10 pedidos reais** de ponta a ponta: pedido → confirmação em até 1 hora útil → separação → retirada → pagamento na loja → NF no Trier.
3. Registrar cada pedido na planilha/log do piloto (`docs/ops/pilot-log-template.md`): tempo de confirmação (minutos úteis via horário de Morrotes), itens ajustados, divergência de estoque, retrabalho no Trier e problemas de UX.

## Critérios de sucesso

- 10 pedidos lançados no Trier **sem retrabalho** (sem refazer lançamento por falta de dado)
- **Mediana de confirmação ≤ 60 minutos úteis** (com teto **p90 ≤ 120 minutos úteis**; revisitar meta para 15 min úteis apenas após análise dos dados do piloto)
- Zero pedido com item indisponível descoberto apenas na retirada
- Zero incidente de dado pessoal; logs (`pino`) e GlitchTip sem PII (amostragem)

## Encerramento

- Retrospectiva com as atendentes de Morrotes; ajustar specs/backlog
- Decidir abertura para a unidade KM 60 e inclusão do link da loja na landing (mudança manual e revisada)
- Só então iniciar as releases pós-V1 atrás de flags (3b/3c/3d — ver `docs/ops/pilotos-3b-3c-3d.md`)

## Indexação da vitrine durante o piloto (`store.indexingEnabled`)

- Enquanto `store.indexingEnabled = false` (padrão, em `/admin/configuracoes?aba=loja`), a vitrine **não aparece no `sitemap.xml`** e as páginas `/produtos`, `/produtos/c/<slug>` e `/produtos/<slug>` emitem `noindex, nofollow`/`noindex`. As páginas `/carrinho`, `/checkout`, `/pagar`, `/pedido` e `/busca` já são sempre `noindex`.
- Isso **não impede** que quem tenha a URL acesse a loja ou faça pedido (risco aceito, ver ADR-014).
- Ligar `store.indexingEnabled = true` **somente no lançamento público**, no mesmo passo do PR que adiciona o link da loja na landing, depois do encerramento do piloto.
- Verificação: `curl -s https://<domínio>/sitemap.xml` sem URLs `/produtos`, e `curl -s https://<domínio>/produtos | grep -i robots` com `noindex`.
