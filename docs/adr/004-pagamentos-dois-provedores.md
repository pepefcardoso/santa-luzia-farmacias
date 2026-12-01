<!-- docs/adr/004-pagamentos-dois-provedores.md -->

# ADR-004 — Pagamentos com dois provedores (PagBank e Cielo)

Status: Aceito · 2026-11-30

## Contexto

A farmácia já tem contrato com PagBank, Cielo e Caixa. Escopo V1: Pix + crédito (à vista/parcelado). Sem débito/3DS e sem boleto.

## Decisão

- Domínio próprio: `payment`, `payment_event` (inbox, unique `(provider, event_id)`), `refund`.
- Interface `PaymentProvider`: `createPix`, `createCardCharge(token)`, `getPayment`, `refund`, `verifyWebhook`, `parseWebhook`, `capabilities`.
- Status normalizados: `PENDING | IN_REVIEW | PAID | FAILED | EXPIRED | CANCELLED | PARTIALLY_REFUNDED | REFUNDED`.
- Webhook é gatilho; `getPayment` confirma. Expiração do Pix é job nosso (não depender de webhook de expiração).
- Cartão: componente `CardCapture` por provedor devolve token opaco; CSP libera o script de cada provedor. PAN/CVV nunca no servidor.
- Provedor por método via configuração (`payments.pix.provider`, `payments.card.provider`); credenciais dos dois em env.
- PagBank: usar só a API de Pedidos (`notification_urls`), nunca misturar com a API Pix/Charges.
- Qualidade: `paymentProviderContract()` roda contra um fake por provedor (com simulador de webhook); sandbox real só em job manual.
  O sandbox da Cielo mantém Pix pendente, então Pix ponta a ponta é testado com fake.
- Piloto usa o primeiro provedor homologado; o outro fica pronto atrás da configuração.

## Consequências

- Troca de provedor por configuração. − Duas homologações. Caixa fora da V1 (sem informação de uso em e-commerce).
  Taxas de e-commerce (Pix e crédito) devem ser cotadas por escrito antes da Fase 3b.
