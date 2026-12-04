<!-- docs/specs/F3b-02-link-e-pagina-de-pagamento.md -->
# F3b-02 — Link de pagamento e página `/pagar` (Pix)
Fase: 3b · Depende de: F3b-01 · Tamanho: L · Protegido: não · ADRs: 007, 010

## Objetivo
Depois da confirmação da loja, o cliente recebe o link, paga com Pix e vê o resultado sem criar conta.

## Escopo
- Habilitar o modo `online` no painel: **Confirmar** com pagamento online gera reserva, `expires_at = agora + orders.paymentLinkTtlMinutes`, e-mail `order.payment_link` (token `pay` + `view` gerado no envio). Reenviar link (e-mail) e botão "Enviar no WhatsApp" (`buildWhatsAppShareLink`, escopo `pay`).
- `/pagar/[publicId]`: exige cookie `pay` válido (ou cliente logado dono); mostra resumo (número, itens em quantidade, total), prazo do link e o pagamento. **Pix**: ação `startPixPayment` cria o pagamento; página mostra **QR code** e **"copia e cola"** (EMV) com botão copiar, contagem regressiva (`payments.pixTtlMinutes`, nunca além de `expires_at`) e polling de status a cada 3 s (`getPaymentStatus`, rate limit 30/min por cookie).
- QR gerado **localmente** a partir do EMV (dependência `qrcode` ou equivalente leve, justificar). Nada de script/imagem externos.
- Pix expirado: o pagamento vai a `EXPIRED`; enquanto o link do pedido valer, "Gerar novo Pix". Link vencido: página informa e orienta a contatar a loja.
- Ao pagar: tela de sucesso, redirecionamento para `/pedido/[publicId]`, e-mail `order.paid`, pedido `PAID`.
- **Pagamento tardio/duplicado**: Pix antigo pago depois de outro já ter quitado, ou após expirar/cancelar o pedido → cria `refund` `requested` e alerta gerente (reuso do tratamento da F3b-01).
- Cabeçalhos da rota: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `noindex`; CSP estrita com nonce.
- Rate limit: iniciar pagamento 5/10 min por pedido.

## Fora de escopo
Cartão (3c), adapters reais (usar o fake via `payments.pix.provider = fake` apenas fora de produção), reembolso.

## Critérios de aceite
- **AC-1** E2E com fake: abrir link do e-mail → gerar Pix → simular webhook → ver sucesso; pedido `PAID`; e-mail enviado.
- **AC-2** Cookie `view` (sem `pay`) não abre `/pagar` (teste de escopo).
- **AC-3** Pagamento do pedido A não é acessível com cookie do pedido B (IDOR).
- **AC-4** Pix expirado → pagamento `EXPIRED`; novo Pix é gerado; o anterior, se pago depois, gera reembolso `requested`.
- **AC-5** Link vencido/revogado mostra página genérica e não permite iniciar pagamento.
- **AC-6** Valor exibido e valor cobrado batem com o total do pedido em centavos.
- **AC-7** `payments.pix.provider = fake` é rejeitado em produção (validação de env/config).
- **AC-8** A página não faz requisições a origens externas (verificação por e2e) e não registra token/EMV em logs.
- **AC-9** Reenvio do link gera novo token; WhatsApp grava auditoria.
- **AC-10** Axe e e2e mobile sem violações sérias.

## Checklist de segurança / LGPD
- [ ] Escopo `pay`  - [ ] Sem recursos externos  - [ ] `no-referrer`/`no-store`  - [ ] Auditoria do envio por WhatsApp
