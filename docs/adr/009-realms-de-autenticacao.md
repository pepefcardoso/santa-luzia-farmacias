<!-- docs/adr/009-realms-de-autenticacao.md -->
# ADR-009 — Dois realms de autenticação (cliente e equipe)
Status: Aceito · 2026-12-01

## Contexto
A equipe acessa dados pessoais de clientes. Cliente tem cadastro público, convidado no checkout e sessões longas; a equipe precisa de 2FA, convite e sessão curta.

## Decisão
Duas instâncias do Better Auth (`customerAuth`, `staffAuth`) com tabelas, cookies, segredos e políticas separados (ver `docs/design/security-design.md`).
Equipe: sem cadastro público, sem login social, TOTP obrigatório, 12 h de sessão. Autorização por matriz (`docs/security/permissions.md`), com escopo por unidade.
Fallback proibido sem novo ADR: uma instância única com campo `role`.

## Consequências
+ Comprometer o realm do cliente não dá sessão de equipe; políticas independentes; auditoria por realm.
− Duplicação de tabelas e de rotas; dois conjuntos de testes. Aceitável pelo risco (acesso a PII).
Se a biblioteca não suportar duas instâncias na versão instalada, **parar e registrar**: a decisão volta para revisão.

## Alternativas
Instância única + `role`: mais simples, porém cookie/política compartilhados e e-mail em tabela única (convite de staff com e-mail já usado por cliente).
