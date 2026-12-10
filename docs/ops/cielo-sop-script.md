<!-- docs/ops/cielo-sop-script.md -->

# Operação — Script Self-Hosted Cielo Silent Order Post (SOP)

Referência: spec `F3c-04` (`docs/specs/F3c-04-cielo-sop-script-oficial.md`), `docs/security/pci.md`.

## Artefato versionado atualmente

| Campo | Valor verificado |
|---|---|
| **Caminho no repositório** | `public/vendor/cielo/silentorderpost-1.0.min.js` |
| **Proteção de bytes no Git** | `.gitattributes` (`public/vendor/cielo/*.js -text`) |
| **URL oficial (Produção — F3)** | `https://www.pagador.com.br/post/scripts/silentorderpost-1.0.min.js` |
| **URL oficial (Sandbox — F4)** | `https://transactionsandbox.pagador.com.br/post/Scripts/silentorderpost-1.0.min.js` |
| **Data do download** | `2026-12-10` |
| **Tamanho exato** | `8.689` bytes (com BOM UTF-8 `ef bb bf`, exatamente como servido) |
| **SHA-256** | `dbfadad173585405e1ab39280f89b026059da08330ddd1eeefb530847655637b` |
| **`Last-Modified`** | `Thu, 22 Oct 2026 21:17:06 GMT` |
| **`ETag`** | `"0359bb06a62dd1:0"` |
| **Paridade Prod × Sandbox** | Byte a byte idênticos na data do download |

## Controle de integridade

- O teste unitário `AC-1` (`modules/payments/providers/cielo/sop-script-integrity.test.ts`) calcula o SHA-256 e o tamanho em bytes tanto do arquivo em disco quanto do blob versionado no Git (`git ls-files -s` / `git cat-file blob`), falhando imediatamente caso haja qualquer modificação ou conversão de fim de linha/encoding.
- O arquivo **nunca** deve ser editado, reformatado ou minificado manualmente.

## Procedimento de atualização

1. **Baixar o arquivo bruto (sem conversão)** das duas URLs oficiais (produção e sandbox):
   ```bash
   curl -sSL -D headers-prod.txt https://www.pagador.com.br/post/scripts/silentorderpost-1.0.min.js -o sop-prod.js
   curl -sSL -D headers-sbx.txt https://transactionsandbox.pagador.com.br/post/Scripts/silentorderpost-1.0.min.js -o sop-sbx.js
   ```
2. **Comparar hash, tamanho e paridade prod × sandbox:**
   - Calcular SHA-256 e tamanho de `sop-prod.js` e `sop-sbx.js`.
   - Se prod e sandbox divergirem, **não atualizar** sem confirmação por escrito do suporte Cielo.
   - Se o SHA-256 for igual ao atual, nenhuma ação é necessária.
3. **Revisão estática obrigatória do diff:**
   - Formatar uma cópia temporária (fora do git) apenas para leitura do diff contra a versão anterior.
   - Verificar explicitamente ausência de: `eval`, `new Function`, `setTimeout`/`setInterval` com string, `import()`, criação de `<script>`/`<iframe>`/`<form>`/`<img>`, `sendBeacon`, `WebSocket`, `fetch`, `postMessage`, `document.cookie`, `localStorage`/`sessionStorage`/`IndexedDB` e seletores fora das classes `.bp-sop-*`.
   - Conferir se os hosts de `bpSop_getUrl` / `bpSop_getCieloUrl`, as classes `.bp-sop-*`, os nomes de opções (`cvvrequired`, `language`, `provider`, etc.) e as regras de validação continuam compatíveis com `CieloCardCapture.tsx` e `modules/payments/providers/cielo/csp.ts`.
4. **Atualizar e aprovar:**
   - Substituir `public/vendor/cielo/silentorderpost-1.0.min.js` pelo arquivo bruto baixado (preservando BOM/bytes exatos).
   - Atualizar o hash, tamanho, `Last-Modified`, `ETag` e data neste documento e no teste `AC-1`.
   - Abrir PR com rótulo **`needs-human`** anexando o resumo da revisão estática e evidência de teste em sandbox (`AC-8`).
   - **Quem aprova:** responsável técnico / revisor humano do repositório (obrigatório por tocar caminho protegido de pagamentos/PCI).
