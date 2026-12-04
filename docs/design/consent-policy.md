<!-- docs/design/consent-policy.md -->
# Política de Consentimento e Trackers (F2-08)

## Princípio padrão (V1)

- A loja online opera **sem trackers opcionais de marketing/analytics** na V1.
- Apenas cookies **estritamente necessários** (listados em `APP_COOKIES_CATALOG` em `lib/auth-constants.ts`) são utilizados, portanto não há banner de cookies na V1.

## Regra para adicionar qualquer tracker opcional no futuro

Antes de adicionar qualquer pixel, analytics de terceiros ou cookie não essencial:

1. **ADR obrigatório** justificando finalidade, base legal, controlador/operador e retenção.
2. **Banner de consentimento** com recusa tão simples quanto o aceite (opt-in explícito, sem dark patterns) e bloqueio técnico de carregamento do script antes do aceite.
3. **Proibição absoluta de dados de saúde/produto**: nenhum evento enviado a terceiros pode conter nome de produto, categoria de saúde, termos de busca ou PII (LGPD / ADR-006).
4. Atualizar `APP_COOKIES_CATALOG` e a Política de Privacidade com nova `CONTENT_VERSION`.
