<!-- docs/specs/F2-01-configuracoes-e-unidades.md -->
# F2-01 — Motor de configurações, unidades, horários e dados legais
Fase: 2 · Depende de: F1-07 · Tamanho: L · Protegido: não · ADRs: 005

## Objetivo
Configurações tipadas no banco com tela de edição, perfil/horários das unidades e funções puras de horário de funcionamento.

## Escopo
- `modules/settings`: `registry.ts` (chave → schema Zod, default, escopo, papel mínimo, `sensitive`, `pii`), `getSetting(key, { unitId? })`, `setSetting(key, value, { unitId?, expectedVersion })` com validação, versão otimista, `audit_log` (antes/depois, sensíveis mascarados) e invalidação de cache por tag (usar o mecanismo de cache do Next **da versão instalada**; documentar no PR). Tabelas: `app_setting`, `unit_profile`, `unit_hours`, `unit_closure` (`data-model.md`). Migration única.
- O registro ganha a flag `pii`. Para chaves `pii` (e-mails, telefones), a auditoria grava **só** `{ key, scope, versionBefore, versionAfter, changed: true }`, nunca os valores (o guard de `audit` barra e-mail como valor).
- **Seed de referência** na própria migration: `unit_profile` e `unit_hours` de `km60` e `morrotes` com os dados de `lib/data.ts`, `lib/schedule.ts` e do JSON-LD de `app/layout.tsx` (endereço, telefone/WhatsApp, lat/lng, horários). Divergências entre essas fontes vão para "Dúvidas". Teste que compara o seed com `lib/data.ts`.
- `lib/business-hours.ts` (puro, sem I/O): `isOpenAt`, `nextOpening`, `businessMinutesBetween(hours, closures, a, b)`. Fuso `America/Sao_Paulo` (`lib/time.ts`), intervalos múltiplos por dia, fechamentos pontuais. Usado depois por SLA (3a) e slots (3d).
- Tela `/admin/configuracoes` (abas conforme permissão): **Loja** (dados legais `store.legal.*`, versões dos textos; só admin), **Unidades** (perfil, WhatsApp, e-mail, retirada/entrega habilitadas), **Horários e feriados**, **Flags** (`store.enabled`, `unit.temporarilyClosed`). Cada fase seguinte acrescenta seu bloco (catálogo em `settings-catalog.md`).
- Botão "Fechar unidade temporariamente" no início do admin (atendente+), com confirmação e auditoria.
- Chave `catalog.importMapping` (jsonb, gerente) usada pela F2-06; acrescentar ao catálogo.
- `getSetting`/`getSettingWithMeta` aceitam `{ fresh: true }` (sem cache). Regra: **toda decisão de bloqueio** (`store.enabled`, `checkout.enabled`, `unit.temporarilyClosed`, `orders.*` usados em validação) lê com `fresh: true`; o cache só serve a renderização.

## Fora de escopo
Alterar a landing para ler horários do banco.

## Critérios de aceite
- **AC-1** Toda chave do registro tem schema, default e papel mínimo; chave fora do registro é rejeitada (teste de registro).
- **AC-2** `setSetting` com `expectedVersion` desatualizada falha sem gravar; com a correta incrementa a versão e grava auditoria com antes/depois.
- **AC-3** Papel insuficiente é negado (ex.: atendente não altera `store.legal.*`; gerente não altera dados legais).
- **AC-4** `isOpenAt`: KM 60 sábado 12:30 fechado, 13:45 aberto; Morrotes sábado 15:00 fechado; feriado em `unit_closure` fecha o dia; fuso correto na virada de dia (relógio fixo).
- **AC-5** `businessMinutesBetween` conta só o tempo útil atravessando almoço, noite e domingo.
- **AC-6** Valor `sensitive` aparece mascarado na auditoria.
- **AC-7** Intervalos sobrepostos no mesmo dia são rejeitados.
- **AC-8** Teste do seed: horários e telefones das duas unidades coincidem com `lib/data.ts`.
- **AC-9** Alterar `orders.notifyEmails` grava auditoria sem valores e sem lançar `SensitivePayloadError`.
- **AC-10** Depois de `toggleUnitTemporarilyClosed(true)`, uma leitura `fresh` reflete o valor imediatamente.

## Checklist de segurança
- [ ] Toda action com `withStaffAction`  - [ ] Auditoria  - [ ] Segredos não entram aqui (revisão do registro)

## Configurações entregues
`store.enabled`, `store.noticeBanner`, `store.legal.*`, `legal.*Version`, `unit.temporarilyClosed`, `catalog.importMapping`.

## Ações humanas
Conferir os dados seedados de cada unidade no staging e preencher os dados legais (razão social, CNPJ, AFE, licença, RT/CRF, encarregado).
