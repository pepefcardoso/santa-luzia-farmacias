<!-- docs/security/checklist-fase-1.md -->
# Checklist de segurança — gate da Fase 1

Executar em **staging** antes do merge do último PR da Fase 1. Marcar com data e responsável; anexar evidência (print/saída).

## Autenticação
- [ ] Cookies `__Secure-slc` e `__Secure-sls`: `HttpOnly`, `Secure`, `SameSite=Lax`, nomes distintos
- [ ] Cadastro e reset do cliente respondem igual para e-mail existente/inexistente (status, corpo)
- [ ] Equipe sem cadastro público; convite expira em 72 h e só funciona uma vez
- [ ] 2FA obrigatório: sem TOTP não há acesso a nenhuma rota `/admin` além de `/admin/2fa/setup`
- [ ] Código de recuperação de uso único
- [ ] 5 falhas bloqueiam 15 min; limite por IP validado com `X-Forwarded-For` forjado
- [ ] Desativar usuário/trocar papel/trocar senha revoga sessões

## Autorização
- [ ] Teste de paridade matriz × código verde
- [ ] IDOR: cliente A × B (endereços, privacidade); staff unidade X × Y (auditoria, seletor de unidade)
- [ ] Menu do admin por papel confere com a matriz
- [ ] Nenhuma Server Action fora de `withStaffAction`/`withCustomerAction`

## Cabeçalhos e frontend
- [ ] CSP com nonce nas rotas sensíveis; zero violações
- [ ] `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`
- [ ] `robots.txt` bloqueia `/admin`, `/conta`, `/api`; páginas sensíveis com `noindex`
- [ ] `/api/auth/*` com `no-store`

## Dados e logs
- [ ] Logs/auditoria sem e-mail, senha, token ou telefone (amostragem de 50 linhas)
- [ ] GlitchTip sem PII (erro forçado)
- [ ] `audit_log` append-only continua valendo (UPDATE/DELETE falham)
- [ ] Backup antes do deploy + restore drill em staging

## Operação
- [ ] Primeiro admin criado em produção; códigos de recuperação guardados
- [ ] `docs/ops/incident-response.md` revisado
