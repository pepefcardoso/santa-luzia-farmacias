<!-- docs/specs/F0-01-higiene-do-repositorio-e-build.md -->

# F0-01 — Higiene do repositório e build

Fase: 0 · Depende de: F0-00 · Tamanho: S · Protegido: sim (Dockerfile) · ADRs: 001

## Objetivo

`pnpm i --frozen-lockfile && pnpm lint && pnpm build` e `docker build` passam em clone limpo; landing inalterada.

## Escopo

- Verificar antes de criar (relatar no PR o que existia): `next.config.ts` com `output: "standalone"` e `poweredByHeader: false`;
  `pnpm-lock.yaml` commitado; `.gitignore`; `.dockerignore`; `packageManager`/`engines` (Node LTS fixo + `.nvmrc`);
  `eslint.config.mjs` (flat config, next core-web-vitals + typescript); `.env.example`; diretório `public/` (se ausente, **apenas reportar**).
- Remover `SETUP.md` (GitHub Pages obsoleto) e escrever `README.md` (dev, build, deploy Docker/Traefik).
- Fixar versões exatas das dependências existentes.

## Fora de escopo

- Novas dependências, mudança visual, refactors.

## Critérios de aceite

- **AC-1** Clone limpo: install, lint e build saem com código 0.
- **AC-2** `docker build` gera a imagem; container responde 200 em `/`.
- **AC-3** Diff não altera conteúdo renderizado (conferido por screenshot manual até F0-05).

## Plano de testes

Execução dos comandos em contêiner limpo (CI na F0-03).

## Notas

Ler Dockerfile e compose atuais antes de editar; manter labels do Traefik e usuário não-root.
