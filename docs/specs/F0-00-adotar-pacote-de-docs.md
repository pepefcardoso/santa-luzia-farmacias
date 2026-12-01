<!-- docs/specs/F0-00-adotar-pacote-de-docs.md -->

# F0-00 — Adotar o pacote de documentação

Fase: 0 · Depende de: — · Tamanho: S · Protegido: sim · ADRs: todos

## Objetivo

Repositório contém AGENTS.md, CLAUDE.md, ADRs, templates, matriz de permissões, docs Trier, CODEOWNERS e PR template.

## Escopo

- Criar os arquivos do pacote sem alterar código. Adicionar `docs/integrations/trier/vendor/` ao `.gitignore`.

## Fora de escopo

- Qualquer mudança em `app/`, `lib/`, Dockerfile.

## Critérios de aceite

- **AC-1** Dado clone limpo, Quando listo `docs/adr`, Então existem ADR-001…008 e README.
- **AC-2** `git check-ignore docs/integrations/trier/vendor/x.pdf` retorna ignorado.
- **AC-3** CODEOWNERS com seu usuário real; nenhum `@OWNER` restante.

## Ações humanas

Substituir `@OWNER`; colocar os PDFs da Trier em `vendor/` localmente.
