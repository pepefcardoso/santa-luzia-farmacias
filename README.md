# Santa Luzia Farmácias

Site institucional e plataforma de loja online (retirada e entrega em Tubarão-SC) das duas unidades da Santa Luzia Farmácias.

## Requisitos

- Node.js 22 LTS (ver `.nvmrc`)
- pnpm 10 (`pnpm@10.28.2`, definido em `packageManager` no `package.json`, via Corepack: `corepack enable`)
- Docker e Docker Compose (para Postgres local e deploy em produção)

## Desenvolvimento local

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local

# Subir banco de dados e Mailpit locais (a partir da F0-06)
docker compose -f compose.dev.yaml up -d

# Iniciar servidor de desenvolvimento
pnpm dev
```

Acesse [http://localhost:3000](http://localhost:3000).

## Comandos principais

```bash
pnpm dev            # Servidor de desenvolvimento
pnpm build          # Build de produção (Next.js standalone)
pnpm lint           # Verificação ESLint + regras de arquitetura
pnpm typecheck      # Verificação TypeScript estrita
pnpm test           # Testes unitários (Vitest)
pnpm test:int       # Testes de integração (Postgres real)
pnpm test:e2e       # Testes E2E e baseline visual (Playwright)
pnpm check          # Gate obrigatório: typecheck + lint + unit
```

## Build e deploy (Docker + Traefik)

A imagem de produção usa build multi-stage com `output: "standalone"` e usuário não-root (`nextjs`).

```bash
# Build local da imagem
docker build -t santaluzia-web:local .

# Subir stack na VPS (rede externa traefik-public já existente)
docker compose up -d
```

## Documentação

- [AGENTS.md](AGENTS.md) — Regras e invariantes do projeto
- [docs/ROADMAP.md](docs/ROADMAP.md) — Roadmap e gates por fase
- [docs/design/](docs/design/phase-1-3-overview.md) — Arquitetura, modelo de dados, segurança e catálogos (Fases 1–3)
- [docs/adr/](docs/adr/README.md) — Architecture Decision Records (ADRs)
- [docs/specs/](docs/specs/README.md) — Especificações executáveis
