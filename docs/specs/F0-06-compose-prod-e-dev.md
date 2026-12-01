<!-- docs/specs/F0-06-compose-prod-e-dev.md -->

# F0-06 — Compose de produção e desenvolvimento

Fase: 0 · Depende de: F0-01 · Tamanho: M · Protegido: sim · ADRs: 001

## Objetivo

Postgres e worker (placeholder) rodando ao lado do web, com limites e sem exposição externa do banco.

## Escopo

- Compose de produção: `web`, `db` (postgres:17-alpine, volume nomeado, healthcheck, `shm_size`), `worker` (mesma imagem, desligado por `profiles` até haver jobs).
  Mantém labels do Traefik. Rede interna para o banco; **sem `ports:` no db**. `restart: unless-stopped`, rotação de logs, usuário não-root.
- Limites iniciais: web 1 GB, db 2 GB, worker 512 MB. `postgresql.conf` conservador para VPS compartilhada (`shared_buffers≈1GB`, `effective_cache_size≈3GB`, `max_connections≈50`).
- `compose.dev.yaml`: Postgres + Mailpit; `pnpm dev` documentado no README.
- Segredos por `env_file`/Docker secrets fora do repo; `.env.example` atualizado.

## Fora de escopo

Schema, migrations, backups.

## Critérios de aceite

- **AC-1** `docker compose up` sobe `db` saudável antes do `web`.
- **AC-2** Porta do banco inacessível fora da rede do compose (teste por varredura local do host).
- **AC-3** Reiniciar containers preserva os dados do volume.

## Ações humanas

Criar `.env`/secrets na VPS; revisar limites de memória com o uso real do host.
