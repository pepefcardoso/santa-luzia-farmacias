<!-- docs/adr/001-construir-monolito-modular.md -->

# ADR-001 — Construir no app atual (monólito modular) e stack

Status: Aceito · 2026-11-30

## Contexto

2 farmácias em Tubarão-SC, volume baixo, equipe de 1 desenvolvedor + agentes de IA, VPS própria de 8 GB.
Objetivos: operar a loja online, ganhar experiência e portfólio, manter controle dos dados (LGPD).

## Decisão

Expandir o app Next.js existente como monólito modular (`modules/<domínio>`), sem microserviços.
Stack: PostgreSQL 17 (container na VPS), Drizzle, Better Auth (+ plugins `twoFactor`, `admin`), Zod,
pg-boss (jobs/outbox em Postgres, sem Redis), Vitest, Playwright, pino, GlitchTip (self-host), Uptime Kuma.
Busca: Postgres FTS + `pg_trgm`. Imagens: volume local servido pelo app + backup externo.

## Consequências

- Custo de infra incremental ≈ zero; um único deploy; fronteiras impostas por lint.
  − Manutenção, segurança e backup são nossos. Sem painel/plugins prontos de e-commerce.
  Reavaliar se: volume > ~1k pedidos/dia, mais de 3 unidades, ou a manutenção superar o benefício.

## Alternativas rejeitadas

SaaS (Nuvemshop/Tray) ou módulo do ERP: mais rápido, porém menos controle e sem o objetivo de portfólio.
Medusa/Saleor/Payload: duplicam catálogo/estoque/admin e exigem adaptações para Pix, entrega por distância e fluxo de confirmação.
