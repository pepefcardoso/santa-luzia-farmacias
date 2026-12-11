<!-- docs/specs/F3c-04-cielo-sop-script-oficial.md -->

# F3c-04 — Cielo Silent Order Post via Script Oficial Self-Hosted

Fase: 3c · Depende de: F3c-01, F3c-03 · Tamanho: M · Protegido: sim (`modules/payments/**`, `docs/security/**`, `.env*`, `eslint.config.mjs`) · ADRs: 004, 005

## Objetivo

Substituir o `fetch` JSON não documentado de `CieloCardCapture` pela integração oficial do Silent Order Post (`silentorderpost-1.0.min.js`) em modo self-hosted com `nonce`, CSP restrita a uma única origem por `(provider, environment)` e flag de cartão mantida desligada até validação manual em sandbox e confirmação por escrito da Cielo.

## Escopo

- Versionar o script oficial `silentorderpost-1.0.min.js` **sem modificar nem reformatar** em `public/vendor/cielo/silentorderpost-1.0.min.js` (protegido contra conversão de fim de linha em `.gitattributes`), com teste unitário de integridade (SHA-256 `dbfadad173585405e1ab39280f89b026059da08330ddd1eeefb530847655637b`, `8.689` bytes com BOM UTF-8, `Last-Modified: Thu, 22 Oct 2026 21:17:06 GMT`, `ETag: "0359bb06a62dd1:0"`) cobrindo o arquivo em disco e o blob no Git.
- Documentar em `docs/ops/cielo-sop-script.md` o registro do artefato (hash, tamanho, `Last-Modified`/`ETag`, data do download, URLs oficiais) e o procedimento de atualização (baixar, comparar, revisar diff estático, aprovação humana, atualizar hash).
- Carregar `silentorderpost-1.0.min.js` em `/pagar/[publicId]` via `<Script src="/vendor/cielo/silentorderpost-1.0.min.js" nonce={nonce} />` (nonce lido de `x-nonce` emitido por `proxy.ts`) **somente** quando cartão Cielo estiver ativo na página; tratar `onError`/script não carregado com mensagem genérica PT-BR e orientação para Pix.
- Atualizar `CieloCardCapture.tsx` para invocar `window.bpSop_silentOrderPost(options)` conforme o código real do script baixado:
  - Classes lidas pelo script: `.bp-sop-cardholdername`, `.bp-sop-cardnumber`, `.bp-sop-cardexpirationdate`, `.bp-sop-cardcvv` (não `.bp-sop-cardsecuritycode` nem `.bp-sop-cardcvvc`).
  - Opções: `accessToken`, `environment`, `provider`, `language: "PT"`, `cvvrequired: true`, `enableBinQuery: false`, `enableVerifyCard: false`, `enableTokenize: false`, `onSuccess`, `onError`, `onInvalid`.
  - Inputs sem atributo `name`, fora de `<form action>`, `autoComplete` adequado, limpos em sucesso, erro e desmontagem; normalização pura e testada de nome (ASCII `[A-Za-z ]` até 64 chars), número (somente dígitos) e validade (`MM/YY` ou `MM/YYYY` → `MM/YYYY`).
  - `onSuccess` lê apenas o token opaco (`PaymentToken`), limpa todos os campos de cartão e chama `onTokenReady`; `onError`/`onInvalid` exibem apenas mensagens genéricas PT-BR por categoria sem jamais exibir, logar ou armazenar dados retornados pelo script ou PAN/CVV/token.
  - Tipagem TypeScript mínima para `window.bpSop_silentOrderPost` (sem `any`).
- Configuração (`modules/payments/dto.ts`, `modules/payments/env.ts`, `modules/payments/providers/registry.ts`, `.env.example`): remover `tokenizeUrl` JSON hardcoded de `CieloSopClientConfig`, passando a expor `environment`, `provider` (`"braspag"` padrão, sobrescrevível por variável de ambiente opcional `CIELO_SOP_PROVIDER` validada por Zod) e `accessToken`; preservar a emissão server-side do `AccessToken` v2.
- CSP (`modules/payments/providers/cielo/csp.ts`, `app/_composition/payments-csp.ts`): derivar `connect-src` com a **única** origem usada pelo script para o par `(provider, environment)` ativo (para `braspag`: `https://www.pagador.com.br` em produção ou `https://transactionsandbox.pagador.com.br` em sandbox; para `cielo`: `https://transaction.cieloecommerce.cielo.com.br` em produção ou `https://transactionsandbox.cieloecommerce.cielo.com.br` em sandbox); `script-src` sem origem externa (`'self' 'nonce-<n>' 'strict-dynamic'`), `frame-src 'none'`, `form-action 'self'`, sem curingas, somente em `/pagar/*` quando cartão Cielo estiver ativo.
- Mock e E2E: interceptar a origem real de `connect-src` via Playwright `page.route`, validando método `POST`, caminho `/post/api/public/v1/card`, `Content-Type: application/x-www-form-urlencoded`, `Accept: application/json` e respondendo `415` a `application/json`; manter `MockCieloServer` para o lado do servidor (OAuth2, `accesstoken` v2, `/1/sales`).
- Atualizar `docs/security/pci.md` refletindo o script oficial self-hosted, as origens reais de `connect-src`, o controle de integridade (PCI DSS v4.0 Req. 6.4.3 e 11.6.1 como hipótese a confirmar com a Cielo), mantendo SAQ A-EP como hipótese e "Revisado por / Data" em branco.

## Fora de escopo

- 3DS / autenticação forte do portador.
- Antifraude (Cybersource / ClearSale / `BrowserFingerprint`).
- Checkout hospedado da Cielo ou Link de Pagamento.
- PagBank (F3c-02).
- Alterações no adapter server-side (`createCardCharge`, `getPayment`, `refund`, `mapper`) ou na máquina de estados de pagamento/pedido.
- Mudanças em F3b (Pix) ou F3d (entrega).
- Habilitar `payments.card.enabled` por padrão (permanece `false`).

## Modelo de dados / contratos

- **Banco de dados / Migrations:** Nenhuma.
- **DTO (`modules/payments/dto.ts`):**
  - `CieloSopProvider = "braspag" | "cielo"`
  - `CieloSopClientConfig = { environment: "sandbox" | "production"; provider: CieloSopProvider; accessToken: string | null }` (remove `tokenizeUrl`).
- **Env (`modules/payments/env.ts`):**
  - `CIELO_SOP_PROVIDER` opcional (`z.enum(["braspag", "cielo"]).default("braspag")`), preguiçosa, sem valor real em `.env.example`.
- **CSP (`modules/payments/providers/cielo/csp.ts`):**
  - `resolveCieloCspOrigins(environment, provider)` retorna `CspExtraOrigins` com exatamente 1 origem em `connectSrc` e listas vazias em `scriptSrc`, `frameSrc`, `imgSrc`.

## Riscos

- **CORS não documentado:** a documentação oficial da Cielo não especifica política de CORS nem eventual allowlist de `Origin` em `/post/api/public/v1/card` (embora `application/x-www-form-urlencoded` + `Accept: application/json` seja uma *CORS simple request*, sem preflight `OPTIONS`).
- **Divergência de hosts entre fontes oficiais:** `integrando-com-o-sop` cita `transaction.pagador.com.br` na etapa 2 (`accesstoken` v2), enquanto o script `silentorderpost-1.0.min.js` envia `/post/api/public/v1/card` para `www.pagador.com.br` (`provider="braspag"`, padrão) ou `transaction.cieloecommerce.cielo.com.br` (`provider="cielo"`). Requer confirmação por escrito da Cielo antes de produção.
- **Alteração silenciosa do script pela Cielo:** a URL do script não é versionada por hash; o modo self-hosted protege contra alteração inesperada em runtime, mas exige rotina manual de verificação/atualização (`docs/ops/cielo-sop-script.md`).

## Critérios de aceite

- **AC-1** Dado o script vendorizado em `public/vendor/cielo/silentorderpost-1.0.min.js`, Quando o teste unitário calcula o SHA-256 e o tamanho em bytes do arquivo em disco e do blob versionado no Git, Então ambos correspondem exatamente ao hash e tamanho fixados (`dbfadad173585405e1ab39280f89b026059da08330ddd1eeefb530847655637b`, `8.689` bytes) e o teste falha se o arquivo for alterado.
- **AC-2** Dado `/pagar/[publicId]` com cartão Cielo ativo em E2E, Quando o cliente finaliza pagamento com cartão, Então o navegador envia ao nosso domínio **apenas** `token` opaco, `installments`, `publicId` e `attemptId` — interceptando todas as requisições ao nosso domínio e afirmando ausência de PAN, CVV, validade e titular na URL, corpo e cabeçalhos.
- **AC-3** Dado `/pagar/[publicId]` com cartão Cielo ativo em E2E, Quando o cliente submete o cartão, Então o script envia `POST` `application/x-www-form-urlencoded` com `Accept: application/json` para `/post/api/public/v1/card` no host esperado do ambiente, e nosso código não executa nenhum `fetch` próprio com `application/json` ao endpoint de tokenização (interceptação retorna `415` para `application/json`).
- **AC-4** Dado `/pagar/[publicId]` com cartão Cielo ativo, Quando os cabeçalhos HTTP são inspecionados, Então `connect-src` contém exatamente a única origem de `csp.ts` (sem curingas), `script-src` não contém origem externa e `frame-src` é `'none'`; `/checkout` e demais rotas não contêm origens da Cielo; com cartão desligado ou provider `fake`, `/pagar` não contém origens da Cielo.
- **AC-5** Dado `CieloCardCapture`, Quando renderizado e utilizado em sucesso, erro e desmontagem, Então os inputs de cartão não possuem atributo `name`, estão fora de `<form action>`, são limpos (`value = ""`) em sucesso, erro e desmontagem; console, `localStorage`, `sessionStorage` e logs do servidor (`pino`) não contêm PAN, CVV, token nem mensagem devolvida pelo script.
- **AC-6** Dado o módulo puro de normalização e mapeamento de opções do SOP, Quando testado em tabela unitária, Então cobre nome com acento/cedilha/hífen/apóstrofo/vazio, número com espaços/hífen, validade `MM/YY` e `MM/YYYY`, entradas inválidas e mapeamento completo das opções de `bpSop_silentOrderPost` derivadas do script baixado.
- **AC-7** Dado falhas do script (`400`, `5xx`, timeout, `onInvalid`), `onSuccess` com token ausente/malformado ou script não carregado, Quando ocorrem na página `/pagar/[publicId]`, Então a UI exibe mensagens genéricas em PT-BR (com opção de usar Pix quando indisponível/não carregado) e nada é enviado ao servidor quando o token é inválido.
- **AC-8** *(Manual — sandbox)* Roteiro e espaço de evidência na descrição do PR conforme seção 6.2 do spike (emissão do `AccessToken`; CSP sem violações; tokenização com cartão de teste da doc oficial verificando URL, `POST`, `Content-Type: application/x-www-form-urlencoded`, `201`, sem erro de CORS; autorização/consulta/estorno com `pnpm test:sandbox:cielo:card`), com evidência sanitizada sem PAN/CVV/token. **Observações obrigatórias a registrar em sandbox (pós-revisão):** (1) corpo e código HTTP/erro devolvidos pelo endpoint quando um `AccessToken` já utilizado é reutilizado; (2) se uma resposta HTTP `400` no `/post/api/public/v1/card` consome o `AccessToken`; (3) tempo real de expiração do `AccessToken` (comparado ao padrão de 20 min); (4) formato e fuso reais de `Issued` e `ExpiresIn` e o TTL real no sandbox.

## Adendo pós-revisão

- **AC-9** *(REV-1 — AccessToken de uso único e TTL 20 min)* Dado um `AccessToken` SOP emitido pelo servidor com validade derivada de `ExpiresIn`, Quando ocorre qualquer tentativa que chegou à Cielo (`onSuccess` seguido de recusa/erro ou `onError` de rede/400/401/5xx) ou o token entra na margem de renovação antes de expirar (`CIELO_SOP_TOKEN_REFRESH_MARGIN_MS = 2 min`), Então o cliente solicita um novo `AccessToken` ao servidor (mantendo os campos de cartão limpos durante a renovação, com rate limit por pedido/IP, resposta IDOR idêntica e zero segredos no navegador); `onInvalid` (validação local sem requisição) não consome o token; e se o pedido estiver bloqueado (3 falhas/30 min), não pagável ou com cartão Cielo desligado, o servidor **não** reemite token.
- **AC-10** *(REV-2 — Estado preso do script vendorizado)* Dado que `silentorderpost-1.0.min.js` pode não disparar callback em resposta não-JSON (`400`/`201` HTML de proxy/WAF) ou conexão pendurada (timeout de 15 s), Quando `sopAwaitingSettlement` fica ativo, Então a UI mantém a guarda contra sobrescrita de `bpsilentOptions`, mantém os campos de cartão limpos, exibe mensagem genérica PT-BR clara com botão **"Recarregar página"** (`window.location.reload()`) ao lado de **"Pagar com Pix"**, sem exibir nem logar nada devolvido pelo script, e o formulário volta a funcionar após o reload.

## Adendo pós-revisão 2 (FIX-A..FIX-G)

- **TTL oficial de `AccessToken` (FIX-A):** o servidor calcula `accessTokenTtlSeconds` exclusivamente pela diferença `ExpiresIn - Issued` quando ambos casam com o formato documentado `AAAA-MM-DDTHH:MM:SS` (usando a mesma referência UTC, independente do fuso não documentado), limitado ao intervalo `[60 s, 3600 s]`. Qualquer formato não documentado, ausência ou valor fora da faixa faz fallback seguro para `1200 s` (20 min) com log estruturado apenas do motivo (`ttl_invalid` | `ttl_missing`), sem jamais logar o `AccessToken`.
- **Prazo monotônico no cliente (FIX-B):** o servidor envia `accessTokenTtlSeconds` (em vez de timestamp absoluto); o cliente calcula `deadlineMonotonicMs = performance.now() + accessTokenTtlSeconds * 1000` no recebimento/montagem e compara contra `performance.now()` com a margem `CIELO_SOP_TOKEN_REFRESH_MARGIN_MS = 2 min`, imune a defasagem de `Date.now()`.
- **Teto por pedido + guarda de geração (FIX-C, FIX-D, FIX-G):** `refreshCieloSopAccessTokenForOrder` aplica bucket por pedido (`10 / 10 min`) além do bucket `pedido + IP`, consumidos somente após validar pedido existente/pagável/não bloqueado (zero linhas em `rate_limit` para `publicId` inexistente ou IDOR). Respostas atrasadas são descartadas por `createLatestOnlyGuard()`, e erros `RATE_LIMITED` preservam a mensagem PT-BR e `retryAfterSeconds` ao lado do fallback Pix.

## Plano de testes

- **Unit:** integridade do script em disco e no blob Git (AC-1); normalização de titular/número/validade e mapeamento de opções do script (AC-6); resolução de CSP por `(environment, provider)` e `CIELO_SOP_PROVIDER` em `env.ts` (AC-4).
- **Integração (Postgres real):** cabeçalhos/CSP em `/pagar` vs `/checkout` e estados de `payments.card.enabled` / `payments.card.provider` (AC-4); regressão de `tests/integration/cielo-card.test.ts` (Pix, Cielo/fake, bloqueio de 3 falhas, estorno, captura do logger sem vazamento — AC-5).
- **E2E (Playwright, `390×844`):** fluxo completo Cielo SOP com `page.route` no host real de `connect-src` cobrindo AC-2, AC-3, AC-4, AC-5 (limpeza de inputs, console/storage limpos), AC-7 (400, 5xx, timeout, `onInvalid`, token malformado, script não carregado), axe-core sem violações sérias/críticas e regressão de `payment-card.spec.ts`.
- **Fixtures:** exclusivamente sintéticas; nenhum cartão de teste da documentação da Cielo versionado no repositório.

## Checklist de segurança / LGPD

- [ ] Autorização em policy mantida sem regressão (`startCardPayment`, `/pagar`)
- [ ] Zod nas bordas (`CIELO_SOP_PROVIDER`, `startCardPaymentInputSchema.strict()`, resposta do token)
- [ ] Sem PAN/CVV/validade/titular/token/mensagem do script em logs, URLs, console, storage ou servidor
- [ ] CSP estrita com `nonce` + `'strict-dynamic'`, 1 origem em `connect-src`, `frame-src 'none'`, sem curingas, somente em `/pagar/*` com Cielo ativo
- [ ] Integridade do script vendorizado verificada por SHA-256 em disco e no Git (AC-1) e revisão estática registrada
- [ ] `payments.card.enabled` permanece `false` por padrão

## Rollout e rollback

- **Rollout:** `payments.card.enabled` permanece `false`. Habilitação em staging/produção depende de aprovação humana após respostas por escrito da Cielo (7 perguntas) e execução manual do AC-8 em sandbox.
- **Migration:** nenhuma.
- **Rollback:** desligar `payments.card.enabled = false` em `/admin/configuracoes` (efeito imediato, sem deploy) ou reverter o PR.

## Configurações entregues (ADR-005)

Nenhuma chave nova em `app_setting`. Variável de ambiente opcional `CIELO_SOP_PROVIDER` (`braspag` | `cielo`, padrão `braspag`) documentada sem valor real em `.env.example`.

## Ações humanas

1. Enviar à Cielo as 7 perguntas técnicas (host e `provider` de produção; uso permitido do script self-hosted e sua licença/redistribuição; política de CORS; versão/hash oficial do arquivo servido hoje e se a atualização de 22/10/2026 mudou comportamento ou contrato; SAQ aplicável; exigência de antifraude/3DS; habilitação do SOP no sandbox) e anexar as respostas por escrito.
2. Executar o AC-8 em sandbox com navegador real + DevTools e `pnpm test:sandbox:cielo:card`, anexando evidência sanitizada.
3. Revisar o diff dos caminhos protegidos (`modules/payments/**`, `docs/security/**`, `.env.example`, `eslint.config.mjs`) e o hash/revisão estática de `public/vendor/cielo/silentorderpost-1.0.min.js`.
4. Atualizar o SAQ confirmado e preencher "Revisado por / Data" em `docs/security/pci.md`.
5. Somente após os itens 1–4, habilitar `payments.card.enabled = true` em staging.

## Dúvidas abertas

(Preenchidas no PR; ver seção "Dúvidas" — incluindo a divergência não reproduzível do hash registrado no spike, confirmação de `CIELO_SOP_PROVIDER`, e impacto de eventual exigência de antifraude sobre D-9.)
