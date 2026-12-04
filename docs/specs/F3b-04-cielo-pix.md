<!-- docs/specs/F3b-04-cielo-pix.md -->
# F3b-04 — Adapter Cielo (Pix)
Fase: 3b · Depende de: F3b-02 · Tamanho: L · Protegido: sim · ADRs: 004

## Objetivo
Cobrança Pix via Cielo e-commerce, passando na mesma suíte de contrato.

## Escopo
- `modules/payments/providers/cielo/`: cliente HTTP próprio (fetch, timeout 5 s, Zod), `createPix`, `getPayment`, `refund`, `parseWebhook`. **Seguir a documentação atual da Cielo (API e-commerce 3.0)** e registrar as páginas no PR. Cabeçalhos de credencial, URL de transação e URL de consulta separadas por env.
- Notificação: a Cielo envia um aviso mínimo com o identificador do pagamento; **tratar como dica não autenticada**: rota `app/api/webhooks/cielo/route.ts` aceita, valida formato, aplica rate limit, localiza o pagamento conhecido e confirma por `getPayment`. Identificadores desconhecidos são ignorados (200 sem efeito).
- **O sandbox da Cielo mantém o Pix pendente**: o ponta a ponta se testa com servidor HTTP de teste e fixtures; o sandbox serve só para validar criação/consulta.
- Env: `CIELO_MERCHANT_ID`, `CIELO_MERCHANT_KEY` (segredo), `CIELO_API_URL`, `CIELO_QUERY_URL`.
- Mesmo cuidado de dados do PagBank: enviar o mínimo; se o cliente exigir CPF, **parar e registrar**.
- Fixtures em `tests/fixtures/cielo/`; script manual `pnpm test:sandbox:cielo`.

## Critérios de aceite
- **AC-1** `paymentProviderContract()` verde.
- **AC-2** Notificação com PaymentId desconhecido é ignorada sem erro e sem criar registro.
- **AC-3** Notificação forjada para PaymentId conhecido só tem efeito se `getPayment` confirmar.
- **AC-4** Chave do comerciante nunca aparece em logs/erros (captura).
- **AC-5** Troca de `payments.pix.provider` de `pagbank` para `cielo` funciona sem alterar código de domínio (teste de integração com os dois fakes HTTP).
- **AC-6** Rate limit do endpoint de notificação (429).

## Ações humanas
Habilitar e-commerce/Pix na Cielo, credenciais de sandbox/produção, cadastrar a URL de notificação, **cotação de taxas por escrito**.
