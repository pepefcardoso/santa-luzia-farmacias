<!-- docs/ops/launch-v1-morrotes.md -->
# Checklist de Lançamento V1 — Unidade Piloto Morrotes

> **Escopo V1:** retirada em loja com pagamento na retirada (`pay_at_store`), **somente na unidade Morrotes** (`morrotes`).
> A unidade **KM 60** (`km60`) permanece com `checkout.enabled = false`.
> Flags desligadas por design na V1: `payments.pix.enabled = false`, `payments.card.enabled = false`, `delivery.enabled = false`.
> **Nenhuma caixa abaixo pode ser marcada sem evidência real verificada por um humano.**

## 1. Dados legais e textos aprovados (bloqueante)

- [ ] `store.legal.legalName`, `store.legal.cnpj`, `store.legal.afe`, `store.legal.sanitaryLicense`, `store.legal.rtName`, `store.legal.rtCrf` e `store.legal.dpoEmail` preenchidos em `/admin/configuracoes?aba=loja` (`docs/ops/launch-human-inputs.md`).
- [ ] Textos legais (`Termos de Uso`, `Política de Privacidade`, `Trocas e Devoluções`) aprovados pelo jurídico, sem marcadores `[[PREENCHER]]` / `[[CONFIRMAR COM JURÍDICO]]`, atualizados em `lib/legal-documents.ts` (`status: "approved"`, `hasPlaceholders: false` e bump de `version`) e com `legal.termsVersion`, `legal.privacyVersion` e `legal.returnsVersion` sincronizadas em `/admin/configuracoes?aba=loja`. Texto institucional `Sobre a Loja Online` (`app/(site)/legal/_content/about-store.tsx`) revisado e aprovado pelo Farmacêutico RT e pelo jurídico (aprovado apenas por revisão; não é verificado pelo painel de prontidão).
- [ ] Categorias vendáveis (perfumaria, cosméticos, higiene, fraldas) revisadas e aprovadas pelo Farmacêutico RT; auditoria SQL da Fase 2 (`docs/security/checklist-fase-2.md`) com **0 medicamentos publicáveis**.

## 2. Catálogo, estoque e equipe (Morrotes)

- [ ] Revisão de estoque da unidade **Morrotes** executada e salva em `/admin/estoque/revisao` — **Data:** `____-__-__` · **Responsável:** `__________`.
- [ ] Amostra da tela de venda do Trier registrada em `docs/design/trier-launch-fields.md` (substituindo o marcador `[LAYOUT PROVISÓRIO]`, sem dados reais de clientes).
- [ ] Contas da equipe de Morrotes e administrador criadas via convite com **2FA TOTP ativo** e testado.
- [ ] Equipe de Morrotes treinada (2 sessões de 30 min: fila `/admin/pedidos`, SLA de 60 min úteis, confirmar/ajustar, "Lançar no Trier", cancelar).
- [ ] `orders.notifyEmails` da unidade Morrotes preenchido e testado; alertas de pedido pendente configurados (aviso em **30 min úteis**, escalação em **60 min úteis**).

## 3. Infraestrutura, e-mail, backup e plantão

- [ ] Amazon SES (`sa-east-1`) fora do sandbox, domínio `mail.santaluziafarmacias.com.br` verificado com **SPF + DKIM + DMARC**, credenciais SMTP em `.env` e e-mail real de teste entregue.
- [ ] Backups ativos na VPS Contabo: `scripts/backup.sh hourly` (RPO ≤ 1 h, heartbeat Uptime Kuma 2 h) e `scripts/backup.sh nightly` (DB + uploads, heartbeat 26 h).
- [ ] Restore drill executado e aprovado (`scripts/restore-drill.sh` / `docs/runbooks/restore-drill.md`, RTO ≤ 4 h) — **Data:** `____-__-__` · **RTO registrado:** `____`.
- [ ] Monitores do Uptime Kuma (`/` + `/api/health?deep=1` + heartbeats + TLS + disco) e alerta de pico de erros no GlitchTip ativos (`docs/ops/observability.md`).
- [ ] Plantão técnico confirmado (dono do repositório — resposta ≤ 30 min em horário comercial, próximo dia útil fora do expediente; `docs/ops/on-call.md`).
- [ ] Teste real do kill switch validado: desligar `checkout.enabled = false` em Morrotes bloqueia novos pedidos em segundos e religar restaura o fluxo.

## 4. Ativação controlada do piloto

- [ ] Painel de prontidão (`/admin/configuracoes?aba=prontidao`) 100% verde nos bloqueadores, exibindo `payments.pix.enabled`, `payments.card.enabled` e `delivery.enabled` como **"Desligado por design"**.
- [ ] `store.enabled = true` (global) e `checkout.enabled = true` **exclusivamente em Morrotes** (`km60` confirmado com `checkout.enabled = false`).
- [ ] Link da loja compartilhado apenas com o grupo fechado do piloto (meta: 10 pedidos reais registrados em `docs/ops/pilot-log-template.md`, mediana de confirmação ≤ 60 min úteis e p90 ≤ 120 min úteis).
- [ ] **Pós-piloto (NÃO fazer antes do encerramento do piloto):** adicionar link público da loja na landing page (mudança manual e revisada em PR separado) e decidir abertura da unidade KM 60.
