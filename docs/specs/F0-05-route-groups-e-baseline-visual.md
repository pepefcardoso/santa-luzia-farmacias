<!-- docs/specs/F0-05-route-groups-e-baseline-visual.md -->

# F0-05 — Route groups e baseline visual

Fase: 0 · Depende de: F0-02 · Tamanho: M · Protegido: não · ADRs: 001

## Objetivo

Separar `(site)`, `(loja)`, `(conta)`, `(admin)` sem alterar URL nem aparência da landing.

## Escopo

- **Primeiro commit:** baseline Playwright da landing (1280×800 e 390×844) e de cada rota pública existente (listar no PR), comparação com tolerância zero.
- Mover `app/page.tsx` e componentes da landing para `app/(site)/`; criar layouts vazios de `(loja)`, `(conta)`, `(admin)` com `noindex`.
- Fonte única dos números de WhatsApp (`lib/data.ts`) usada por componentes e por `/go/*`. URLs `/go/*` inalteradas.
- `robots.ts`: bloquear `/admin`, `/conta`, `/checkout`, `/pagar`, `/api`, `/go/`.

## Fora de escopo

Páginas funcionais das novas áreas.

## Critérios de aceite

- **AC-1** Todas as URLs existentes mantêm status e redirecionamentos (teste lista-e-compara).
- **AC-2** Screenshots pós-mudança idênticos ao baseline.
- **AC-3** `robots.txt` contém os novos `Disallow`; layouts novos emitem `noindex`.
- **AC-4** Alterar o número em `lib/data.ts` altera todos os pontos de uso (teste).
