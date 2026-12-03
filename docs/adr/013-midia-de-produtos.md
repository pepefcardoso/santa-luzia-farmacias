<!-- docs/adr/013-midia-de-produtos.md -->
# ADR-013 — Mídia de produtos em volume local, servida por rota própria
Status: Aceito · 2026-12-01

## Decisão
- Upload por Server Action (≤ 5 MB; JPEG/PNG/WebP validados por assinatura de bytes, não pelo `Content-Type`). Reprocessar com `sharp` (remove EXIF, converte para WebP, gera 3 larguras) e gravar em `UPLOADS_DIR` (`/app/uploads`, volume `app_uploads`).
- Nome do arquivo = hash de conteúdo (imutável). Servir por `app/media/[...path]/route.ts` com `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, proteção contra path traversal.
- Backup do volume já coberto pelo `compose.backup.yaml` (conferir na F2-03).
- Sem upload de receita ou documento (LGPD/escopo).

## Consequências
+ Zero custo e dependência externa. − Disco da VPS e backup são nossos; CDN pode ser posta na frente depois (cache longo já ajuda).
Route Handler `/media/*` entra na lista permitida do AGENTS.md (F1-00).
