<!-- docs/ops/pilotos-3b-3c-3d.md -->
# Pilotos das Fases 3b, 3c e 3d

## Comum
Antes de cada piloto: backup recente + restore drill do mês; `store.enabled` e `checkout.enabled` só na unidade piloto; contato de plantão; plano de recuo (desligar o método em `payments.*.enabled` ou `delivery.enabled`).
Cada piloto roda com **valores baixos e pessoas conhecidas**, e registra cada transação em planilha: pedido, valor, provedor, tempo até confirmar, divergências.

## 3b — Pix
- Pré: cotações de taxas por escrito (PagBank e Cielo) arquivadas; provedor do piloto = primeiro homologado (D-9); URL de notificação cadastrada; `payments.pix.enabled` ligado só em staging até o piloto.
- Meta: 10 Pix reais (incluir 1 expirado, 1 pagamento duplicado simulado em sandbox, 1 reembolso total, 1 parcial).
- Sucesso: 100% dos pagamentos conciliados com o extrato do provedor; zero pedido pago sem `PAID`; reembolsos concluídos sem intervenção no provedor.

## 3c — Cartão
- Pré: `docs/security/pci.md` e `docs/ops/chargebacks.md` revisados; política de verificação de documento na retirada decidida pela loja.
- Meta: 10 transações (aprovadas, recusadas, uma em análise se o sandbox permitir, 1 estorno).
- Sucesso: nenhum dado de cartão no nosso servidor/log (auditoria de tráfego e logs); mensagens de recusa genéricas.

## 3d — Entrega
- Pré: faixas de frete e janelas definidas pela loja; chave do provedor de rotas; conferência do código IBGE de Tubarão.
- Meta: **frete conferido em 20 endereços reais** (comparar com o trajeto do entregador) e 10 entregas.
- Sucesso: erro de distância tolerável acordado com a loja (ex.: ≤ 1 faixa); nenhum endereço fora de Tubarão aceito; capacidade de janela respeitada.
