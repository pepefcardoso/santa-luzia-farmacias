<!-- docs/design/ui-guidelines.md -->
# Guia de UI e Acessibilidade (F1-07)

## Princípios

- **Zero bibliotecas externas de UI**: todos os primitivos vivem em `app/_ui/` com HTML semântico + Tailwind CSS 4.
- **Tokens oficiais** (definidos no `@theme inline` de `app/globals.css`, nunca cores soltas):
  - Primária: `brand-700` (`#15803d`), hover `brand-800` (`#166534`), bordas `brand-200`, superfícies suaves `brand-50` / `surface` (`#f8fdf9`).
  - Destaque / erro / ação destrutiva: `accent-700` (`#be123c`), fundo `accent-50` / `accent-100`, texto `accent-900`.
  - Texto: `ink` (`#1a2e1e`) e `ink-muted` (`#4a6355`) sobre fundo branco/surface (contraste ≥ 4.5:1 AA).
  - Tipografia: `font-display` (Nunito) em títulos e `font-body` (Nunito Sans) em corpo.

## Componentes em `app/_ui/`

- **Ações**: `Button` (`primary`, `secondary`, `danger`, `ghost`; tamanhos `sm`, `md`).
- **Formulários**: `Label`, `Input`, `Select`, `Textarea`, `Checkbox`, `FormField` (associa `htmlFor`, `aria-invalid`, `aria-describedby` e `role="alert"` em erros).
- **Sobreposição**: `Dialog` baseado em `<dialog>` nativo (`showModal()`, ESC fecha, foco gerenciado pelo navegador).
- **Exibição**: `Table` (com `<caption>` acessível e `scope="col"`), `Badge`, `Toast` (`role="status"` / `role="alert"`), `Pagination` (por cursor).

## Mobile-first e Acessibilidade (WCAG AA)

- Toda página do admin inclui link **"Pular para o conteúdo"** (`sr-only focus:not-sr-only`) apontando para `#admin-content`.
- Navegação adaptativa: barra superior + menu lateral/horizontal em desktop e barra inferior fixa em celular (`390×844`).
- Foco visível obrigatório (`focus-visible:outline-2 focus-visible:outline-offset-2`).
- Testado automaticamente com `@axe-core/playwright` (zero violações `serious` ou `critical`) em desktop e `390×844`.
