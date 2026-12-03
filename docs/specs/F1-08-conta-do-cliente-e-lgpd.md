<!-- docs/specs/F1-08-conta-do-cliente-e-lgpd.md -->
# F1-08 — Conta do cliente, endereços, consentimentos e pedidos LGPD
Fase: 1 · Depende de: F1-05, F1-06 · Tamanho: M · Protegido: não · ADRs: 009

## Objetivo
Cliente gerencia seus dados, registra consentimentos e solicita exportação/exclusão.

## Escopo
- Módulo `privacy`: tabelas `consent` (append-only) e `privacy_request` (migration única). Constantes temporárias `LEGAL_VERSIONS` (substituídas por configuração na F2-08).
- Cadastro (F1-03) passa a exigir aceite de termos/privacidade (checkbox obrigatório, `consent` gravado com a versão) e oferece marketing e-mail **desmarcado** (opcional).
- Páginas `(conta)/conta/`: `perfil` (nome, telefone, trocar senha, sessões ativas com revogar), `enderecos` (CRUD de `customer_address`; CEP validado só por formato; padrão único marcado), `privacidade` (consentimentos atuais, solicitar exportação, solicitar exclusão, excluir conta).
- **Exclusão de conta** (self-service): anonimiza `customer_user` (nome "Cliente removido", e-mail `deleted+<id>@invalid`, telefone nulo, `anonymized_at`), remove endereços, revoga sessões, registra `privacy_request` concluído. Precondição: sem pedidos abertos (gancho `canErase(customerId)`; hoje sempre verdadeiro; a F3a-07 o liga aos pedidos).
- **Composição de apagadores/exportadores** na camada de app (`app/_composition/privacy.ts`) para não criar dependência cíclica; `modules/privacy` define as interfaces `PrivacyEraser`/`PrivacyExporter` e o orquestrador.
- Páginas mínimas `/privacidade` e `/termos` em `(site)` com aviso "em elaboração" e `noindex` (conteúdo real na F2-08), para os links do cadastro não darem 404.

## Fora de escopo
Processamento administrativo de pedidos LGPD (F3a-07).

## Critérios de aceite
- **AC-1** Cadastro sem aceite dos termos é recusado; com aceite grava `consent` com versão e data.
- **AC-2** Cliente A não lê/edita endereços de B (IDOR).
- **AC-3** Só um endereço padrão por cliente (constraint + teste).
- **AC-4** Exclusão anonimiza e revoga sessões; login com o e-mail antigo falha e o e-mail pode ser reutilizado em novo cadastro.
- **AC-5** Solicitação de exportação cria `privacy_request` `open` visível ao cliente, sem expor dados de outros.
- **AC-6** Nenhum dado pessoal em `audit_log.payload` (só ids).

## Checklist de segurança / LGPD
- [ ] Consentimento versionado  - [ ] Minimização (sem CPF)  - [ ] Anonimização verificada em integração  - [ ] Autorização `own`
