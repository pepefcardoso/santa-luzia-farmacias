<!-- docs/ops/launch-human-inputs.md -->
# Pendências Humanas para Lançamento da V1 (Dados Legais, Fiscais e Operacionais)

Este documento consolida **todos os marcadores `[[PREENCHER]]` e `[[CONFIRMAR COM JURÍDICO]]`** que permanecem intencionalmente abertos no repositório e dependem de fornecimento ou aprovação humana (direção da farmácia, Farmacêutico RT, contador ou jurídico/DPO) antes de ativar a loja em produção.

> **Regra:** Valores técnicos conhecidos (infra Contabo, SMTP Amazon SES `sa-east-1` / fallback Resend, unidade piloto Morrotes, SLA 60 min úteis) já foram preenchidos nos documentos. Nenhum dado legal, CNPJ, CRF ou política jurídica é inventado por agentes.

## 1. Configurações em banco (`/admin/configuracoes`)

| Chave | Descrição | Responsável | Status |
|---|---|---|---|
| `store.legal.legalName` | Razão social oficial da farmácia | Direção / Contador | [ ] Pendente |
| `store.legal.cnpj` | CNPJ principal da empresa | Direção / Contador | [ ] Pendente |
| `store.legal.afe` | Número da AFE / Anvisa | Farmacêutico RT | [ ] Pendente |
| `store.legal.sanitaryLicense` | Número do Alvará Sanitário vigente | Farmacêutico RT | [ ] Pendente |
| `store.legal.rtName` | Nome completo do(a) Farmacêutico(a) Responsável Técnico(a) | Farmacêutico RT | [ ] Pendente |
| `store.legal.rtCrf` | Número de registro no CRF-SC | Farmacêutico RT | [ ] Pendente |
| `store.legal.dpoEmail` | E-mail oficial do Encarregado de Dados (DPO / LGPD) | Direção / Jurídico | [ ] Pendente |
| `orders.notifyEmails` (Morrotes) | Lista de e-mails da equipe de Morrotes para alertas de pedido/SLA | Gerência Morrotes | [ ] Pendente |
| `orders.pickupHoldHours` e `orders.confirmationMode` | Valores oficiais e registro de quem decidiu (padrão: `48` h e `manual`) | Direção / Gerência Morrotes | [ ] Pendente |
| `privacy.cpfRetentionDays` | Prazo de retenção do CPF opcional na nota — configurável em `/admin/configuracoes?aba=loja` (padrão: 30 dias — validar com contador/jurídico) | Contador / Jurídico | [ ] Pendente |
| Perfil, horários e feriados de Morrotes | Endereço, telefone, WhatsApp, horários e feriados em `/admin/configuracoes?aba=horarios` | Gerência Morrotes | [ ] Pendente |
| Fluxo e responsável LGPD (`/admin/privacidade`) | Quem responde às solicitações de titulares e em quantos dias | DPO / Jurídico | [ ] Pendente |

## 2. Textos legais e aprovações jurídicas (`lib/legal-documents.ts`)

Enquanto qualquer documento em `LEGAL_DOCUMENTS` (`terms`, `privacy`, `returns`) estiver com `status: "draft"` ou `hasPlaceholders: true`, a página fica `noindex`, fora do sitemap e bloqueia a prontidão da loja (F2-08). Os arquivos em `app/(site)/legal/_content/*.tsx` apenas reexportam os metadados de `lib/legal-documents.ts`.

| Documento / Arquivo | Marcadores pendentes | Responsável | Status |
|---|---|---|---|
| `docs/legal/templates/termos.md` + `app/(site)/legal/_content/terms.tsx` | Razão social, CNPJ, RT/CRF (via settings), área de atendimento, idade mínima/capacidade civil, validade de preços, regras de estorno/cancelamento, formas de pagamento V1 (pagamento na retirada), prazo `orders.pickupHoldHours`, propriedade intelectual e foro | Jurídico | [ ] Pendente |
| `docs/legal/templates/privacidade.md` + `app/(site)/legal/_content/privacy.tsx` | Razão social, CNPJ, unidades, DPO (via settings), bases legais por finalidade, transferência internacional (VPS Contabo se fora do Brasil), gateways futuros, termos OpenRouteService (pós-V1), prazos de retenção (conta, pedidos, entrega, CPF, logs) e prazo de resposta ao titular | Jurídico / DPO | [ ] Pendente |
| `docs/legal/templates/trocas-e-devolucoes.md` + `app/(site)/legal/_content/returns.tsx` | Canais de atendimento e horários, prazos de solicitação/arrependimento (CDC), prazos e meios de devolução/estorno (pagamento na loja na V1; Pix/cartão pós-V1) | Jurídico / Direção | [ ] Pendente |
| `app/(site)/legal/_content/about-store.tsx` | Dados legais via `store.legal.*` e revisão do texto institucional ("não vendemos medicamentos"). **Aprovado apenas por revisão** (não possui entrada em `LEGAL_DOCUMENTS` nem bloqueia a prontidão) | Farmacêutico RT / Jurídico | [ ] Pendente |

### Como aprovar um texto legal

1. Substituir todos os marcadores `[[PREENCHER]]` e `[[CONFIRMAR COM JURÍDICO]]` no texto correspondente em `app/(site)/legal/_content/{terms,privacy,returns}.tsx` (e manter o template em `docs/legal/templates/` alinhado).
2. Em `lib/legal-documents.ts`, para a entrada do documento aprovado (`terms`, `privacy` ou `returns`), alterar `status` para `"approved"`, `hasPlaceholders` para `false` e incrementar `version` (ex.: `"1.0"`).
3. Abrir PR com a alteração, obter revisão/aprovação jurídica e fazer merge e deploy.
4. No painel `/admin/configuracoes?aba=loja`, atualizar a chave correspondente (`legal.termsVersion`, `legal.privacyVersion` ou `legal.returnsVersion`) para exatamente o mesmo valor de `version` definido em `lib/legal-documents.ts`.
5. Conferir no painel de prontidão (`/admin/configuracoes?aba=prontidao`): o check `legal_versions` exige que os 3 documentos em `LEGAL_DOCUMENTS` tenham `status === "approved"`, `hasPlaceholders === false` e que `legal.*Version` no banco seja idêntico ao `version` publicado em código. O texto `about-store.tsx` é aprovado apenas por revisão (Farmacêutico RT + jurídico) e não entra nesse gate.

## 3. Catálogo, estoque e Trier (Morrotes)

| Item | Onde registrar | Responsável | Status |
|---|---|---|---|
| Amostra real de exportação CSV/XLSX do Trier para validar mapeador | Validação em staging (nunca commitar amostra no Git) | Gerência / RT | [ ] Pendente |
| Categorias vendáveis (perfumaria, cosméticos, higiene, fraldas) aprovadas | `/admin/categorias` (`sellable = true`) | Farmacêutico RT | [ ] Pendente |
| Contagem/revisão inicial de estoque da unidade Morrotes | `/admin/estoque/revisao` | Equipe Morrotes | [ ] Pendente |
| Importação real do catálogo de Morrotes em produção | `/admin/produtos` (quantidade publicada, % com foto, revisão prévia) | Gerência Morrotes / RT | [ ] Pendente |
| Amostra da tela de venda do Trier para confirmar layout "Lançar no Trier" | `docs/design/trier-launch-fields.md` (sem dados reais de clientes) | Gerência Morrotes | [ ] Pendente |

## 4. Infraestrutura, e-mail e contatos de plantão

| Item | Onde configurar | Responsável | Status |
|---|---|---|---|
| Domínio `mail.santaluziafarmacias.com.br` verificado no Amazon SES (`sa-east-1`), SPF + DKIM + DMARC e saída do sandbox | Console AWS SES + DNS + `.env` na VPS | Dono do repo | [ ] Pendente |
| Bucket privado B2/R2 + `RESTIC_PASSWORD` em cofre externo + `.env.backup` na VPS | VPS `/opt/santaluzia/.env.backup` | Dono do repo | [ ] Pendente |
| Contatos de emergência preenchidos no cofre (gerência Morrotes, DPO, plantão) | Cofre privado (ref. `docs/ops/incident-response.md`) | Direção / Dono do repo | [ ] Pendente |
| Critérios de go/no-go, decisor e mensagem de contingência (kill switch) | `docs/ops/launch-v1-morrotes.md` §4 | Direção / Gerência Morrotes | [ ] Pendente |
| Contagem diária de pedidos do piloto e revisão ao atingir 15 pedidos | `docs/ops/pilot-log-template.md` (ref. ADR-014) | Gerência Morrotes | [ ] Pendente |
