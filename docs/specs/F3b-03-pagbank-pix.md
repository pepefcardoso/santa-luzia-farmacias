<!-- docs/specs/F3b-03-pagbank-pix.md -->
# F3b-03 — Adapter PagBank (Pix)
Fase: 3b · Depende de: F3b-02 · Tamanho: L · Protegido: sim (`modules/payments/providers`) · ADRs: 004

## Objetivo
Cobrança Pix via PagBank, atrás da interface comum, passando na suíte de contrato.

## Escopo
- `modules/payments/providers/pagbank/`: cliente HTTP próprio (fetch, timeout 5 s, Zod nas respostas, sem SDK), mapeamento de status para o domínio, `createPix`, `getPayment`, `refund`, `verifyWebhook`, `parseWebhook`. **Seguir a documentação oficial atual** (developer.pagbank.com.br) e registrar no PR as páginas usadas. Usar **somente a API de Pedidos** (não misturar com a API Pix/Charges, que tem webhooks distintos).
- `reference_id` = chave de idempotência do pagamento; `notification_urls` = `<APP_URL>/api/webhooks/pagbank`; expiração do QR = `min(payments.pixTtlMinutes, tempo restante do link)`. A expiração do Pix **não depende** de webhook (a documentação não deixa clara notificação de expiração): job próprio na F3b-05.
- Webhook: `app/api/webhooks/pagbank/route.ts` fino (lê o corpo **bruto**, chama `handleProviderEvent`, responde 200 rápido). Autenticidade conforme a documentação do PagBank; mesmo autenticado, o estado vem de `getPayment`.
- Env: `PAGBANK_ENV` (`sandbox|production`), `PAGBANK_BASE_URL`, `PAGBANK_TOKEN` (segredo). Validação só quando o provedor está habilitado.
- Dados enviados ao PagBank: **o mínimo exigido**. Verificar quais campos do cliente o Pix exige; **se exigir CPF/CNPJ, parar e registrar em "Dúvidas"** (decisão de LGPD pendente: coletar CPF só para pagamento online, com consentimento específico, ou outra solução).
- Fixtures sintéticas em `tests/fixtures/pagbank/` (respostas e webhooks) e servidor HTTP de teste local; script manual `pnpm test:sandbox:pagbank` (ignorado por padrão) contra o sandbox.
- `payment_event.payload` guarda só ids, status e valores.

## Fora de escopo
Cartão (F3c-02).

## Critérios de aceite
- **AC-1** `paymentProviderContract()` verde contra o servidor de teste.
- **AC-2** Mapeamento de status coberto por tabela (aguardando, pago, cancelado, em análise, expirado).
- **AC-3** Corpo bruto adulterado → `verifyWebhook` falha (fixture).
- **AC-4** Timeout/5xx do PagBank → erro controlado e retry pelo job; criação de pagamento é idempotente (mesmo `reference_id`).
- **AC-5** Token e dados do cliente nunca aparecem em logs (captura do logger).
- **AC-6** Sandbox manual: criar Pix, pagar, receber webhook e confirmar (evidência no PR).
- **AC-7** Com o provedor desabilitado, a ausência de credenciais não impede o start.

## Ações humanas
Habilitar e homologar o e-commerce no PagBank (prazo em dias úteis); obter credenciais de sandbox e produção; cadastrar a URL de notificação; **registrar a cotação de taxas por escrito** (pré-requisito do gate da 3b).
