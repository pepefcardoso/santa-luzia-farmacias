<!-- docs/design/security-design.md -->
# Segurança e LGPD — desenho (Fases 1–3)

## Realms de autenticação (ADR-009)
| | Cliente | Equipe |
|---|---|---|
| Instância Better Auth | `customerAuth` (`/api/auth/customer/*`) | `staffAuth` (`/api/auth/staff/*`) |
| Cadastro | público (e-mail + senha, verificação obrigatória), Google opcional (fase posterior) | **somente por convite**; sem login social |
| Senha | mín. 10 caracteres | mín. 12 caracteres |
| 2FA | opcional (fora da V1) | **TOTP obrigatório** no primeiro login + 8 códigos de recuperação de uso único |
| Cookie | `__Secure-slc` (`slc` em dev), `HttpOnly`, `SameSite=Lax` | `__Secure-sls`, `HttpOnly`, `SameSite=Lax` |
| Sessão | 14 dias, renovação deslizante | 12 h absoluta; renovação ≤ 1 h |
| Segredo | `AUTH_CUSTOMER_SECRET` | `AUTH_STAFF_SECRET` |
| Rate limit | login: 5/min/IP+e-mail; reset/verify: 3/h/e-mail | login: 5/15 min/IP+e-mail, bloqueio temporário após 5 falhas |
A confirmação da API do Better Auth (opções de instância, `advanced.cookies`, plugins `twoFactor`) é verificada contra a **versão instalada**; se algo não for suportado, o agente para e registra em "Dúvidas" (não improvisar).

## Autorização
- `Actor = { realm: 'staff'|'customer', id, role?, unitIds?, isAdmin }`. Obtido por `getStaffActor()` / `getCustomerActor()` (exportados por `identity/queries.ts`).
- Matriz em `docs/security/permissions.md` é **a fonte**. `modules/identity/permissions.ts` replica em código e um teste lê o markdown e compara célula a célula.
- Escopo de unidade (`U`): atendente/farmacêutico/gerente só operam unidades em `staff_unit`; `admin` opera todas. Toda query/command de dado por unidade recebe `unitId` e chama `authorize(actor, action, { unitId })`.
- `proxy.ts` faz só redirecionamento otimista (presença do cookie). **Nunca** é a fronteira de segurança.
- Server Actions são envolvidas por `withStaffAction(action, handler)` / `withCustomerAction(handler)`: valida o Actor, Zod, autoriza, captura erros, registra auditoria e devolve `Result` serializável (sem stack/PII).

## Links de acesso a pedido (ADR-010)
- Token: 32 bytes aleatórios (base64url). Banco: SHA-256 em `order_access_token.token_hash`. Escopos: `view`, `pay`.
- **Token em claro só existe na memória de quem envia e no e-mail/WhatsApp.** Nunca em fila, log, outbox ou analytics. O job de e-mail gera o token no momento do envio.
- Troca: `GET /acesso/[token]` (Route Handler) → valida hash/validade/revogação, rate limit por IP, grava `last_used_at`, define cookie `sl_oa` (HMAC com `ORDER_ACCESS_COOKIE_SECRET`, `HttpOnly`, `SameSite=Lax`, `Path=/`, TTL 2 h para `pay`, 7 dias para `view`) e redireciona para `/pagar/[publicId]` ou `/pedido/[publicId]`. Resposta com `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`.
- Token inválido/expirado: mesma tela genérica (sem revelar se o pedido existe).

## Cabeçalhos e CSP
- `Referrer-Policy: strict-origin-when-cross-origin` (padrão), `no-referrer` nas rotas de acesso/pagamento. `X-Content-Type-Options: nosniff`, `Permissions-Policy` restritivo, `frame-ancestors 'none'`.
- Rotas dinâmicas sensíveis (`/admin`, `/conta`, `/pagar`, `/pedido`, `/checkout`): CSP estrita com **nonce** via `proxy.ts`.
- Rotas públicas estáticas/ISR: CSP base sem `unsafe-eval`. Se Next exigir `unsafe-inline` para hidratação nelas, registrar como risco aceito até um ADR de hashes. JSON-LD (`type=application/ld+json`) é bloco de dados e não precisa de nonce.
- Scripts de provedor de pagamento (3b/3c) só são liberados nas rotas `/pagar/*`.

## Criptografia de campo
`lib/crypto.ts` (F3a-04): AES-256-GCM com `node:crypto`, chave `FIELD_ENCRYPTION_KEY` (32 bytes em base64), formato `v1:<iv>:<tag>:<ciphertext>` para rotação futura. Usado em CPF na nota, segredo TOTP e payload do outbox.

## Mapa de dados pessoais
| Dado | Onde | Base legal | Retenção | Quem acessa |
|---|---|---|---|---|
| Nome, e-mail, telefone do cliente | `customer_user` | execução de contrato | até exclusão da conta (anonimização) | cliente; gerente/admin (lista mínima) |
| Contato do pedido (convidado) | `order.contact_*` | execução de contrato | período fiscal definido pelo contador; depois anonimizar | equipe da unidade |
| Endereço de entrega | `order.delivery_address`, `customer_address` | execução de contrato | idem pedido / até exclusão | equipe da unidade |
| CPF na nota (opcional) | `order.invoice_cpf_enc` | consentimento | apagado `privacy.cpfRetentionDays` após `COMPLETED` | atendente que lança a NF |
| Histórico de compras | `order*` | execução de contrato | idem | equipe; cliente (próprios) |
| Consentimentos | `consent` | obrigação de prova | permanente (sem PII além do ref) | admin |
| Logs/erros | pino, GlitchTip | legítimo interesse (segurança) | 30 dias | admin; **sem PII** (redact) |
Itens de perfumaria/higiene/fraldas podem permitir inferir saúde ou situação familiar: tratar o histórico como dado a minimizar (sem perfilamento, sem pixels de terceiros com itens, sem marketing sem consentimento).

## Terceiros (operadores) a listar na política de privacidade
Gateways de pagamento (PagBank, Cielo), provedor de e-mail/SMTP, hospedagem (VPS), provedor de rotas/geocoding (3d: recebe só rua, número, cidade e CEP; nunca nome/telefone), backup (B2/R2, criptografado), GlitchTip (self-hosted).

## Direitos do titular
Exportação (JSON dos dados do cliente e pedidos) e exclusão (anonimização) via `privacy_request`; processamento por admin (F3a-07). Exclusão mantém o registro financeiro do pedido sem PII (nome/e-mail/telefone/endereço substituídos por marcador). Cada módulo registra um `PrivacyEraser`/`PrivacyExporter` (F1-08, F3a-07).

## Incidentes
`docs/ops/incident-response.md` (a criar em F1-07): quem decide, como isolar (revogar sessões, rotacionar segredos), registro, e comunicação a titulares/ANPD (o prazo vigente deve ser confirmado com o jurídico).
