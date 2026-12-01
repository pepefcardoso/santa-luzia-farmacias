<!-- docs/specs/F0-08-staging-e-deploy.md -->

# F0-08 — Staging e pipeline de deploy

Fase: 0 · Depende de: F0-03, F0-06, F0-07 · Tamanho: L · Protegido: sim · ADRs: 001

## Objetivo

Merge na `main` publica imagem e implanta em staging; produção exige aprovação e faz rollback automático se a saúde falhar.

## Escopo

- Workflow `deploy.yml`: build da imagem → push para GHCR com tag do SHA → deploy em staging; produção em Environment `production` com revisor obrigatório.
- Deploy por SSH com chave restrita (comando forçado) a `scripts/deploy.sh` na VPS: `pull` da tag, `compose up -d`, espera `healthy`, rollback para a tag anterior se falhar.
- Staging em `staging.<domínio>`: Traefik com basic-auth, `X-Robots-Tag: noindex`, banco/segredos separados do de produção, gateways em sandbox, dados sintéticos.
- Firewall da VPS: apenas 80/443 e SSH. Migrations rodam no deploy com a role `migrator` **antes** de subir a nova versão (forward-only).
- `docs/ops/deploy.md`: procedimento, rollback e variáveis.

## Fora de escopo

Blue/green (recriação com downtime de segundos é aceitável).

## Critérios de aceite

- **AC-1** Merge trivial chega ao staging sem intervenção.
- **AC-2** Imagem propositalmente quebrada dispara rollback automático.
- **AC-3** Produção não implanta sem aprovação humana.
- **AC-4** Staging não é indexável nem acessível sem credencial.

## Ações humanas

DNS do staging, chaves SSH, Environments e segredos no GitHub, firewall da VPS.
