<!-- docs/ops/pilotos-3b-3c-3d.md -->
# Pilotos Pós-V1 — Fases 3b, 3c e 3d (atrás de feature flags)

> Estes pilotos ocorrem **após** o encerramento bem-sucedido do piloto V1 em Morrotes (`docs/ops/piloto-fase-3a.md`).
> Pré-requisitos comuns (plantão técnico, kill switch por unidade/flag, política de privacidade, logs sem PII e treinamento da equipe) seguem o mesmo padrão de `piloto-fase-3a.md` e não são repetidos aqui.

## Regra comum aos pilotos pós-V1

- Cada funcionalidade entra primeiro em **Morrotes** (ou unidade piloto designada), com valores baixos e pessoas conhecidas, mantendo o plano de recuo imediato via flag (`payments.pix.enabled = false`, `payments.card.enabled = false` ou `delivery.enabled = false`).
- Registrar cada transação do piloto: pedido, valor, provedor/modalidade, tempo até confirmação (minutos úteis), divergências e eventuais estornos.

## 3b — Pix (flag `payments.pix.enabled`)

- **Pré-requisitos adicionais:**
  - Arquivamento contínuo de WAL e drill de PITR aprovados (**RPO ≤ 15 min**, spec `F3b-06`).
  - Cotações de taxas por escrito (PagBank e Cielo) arquivadas; provedor do piloto = primeiro homologado (D-9); URL de webhook cadastrada.
- **Meta:** 10 Pix reais (incluindo 1 expirado, 1 webhook duplicado simulado em sandbox, 1 reembolso total e 1 parcial).
- **Critérios de sucesso:** 100% dos pagamentos conciliados com o extrato do provedor; zero pedido pago sem `PAID`; reembolsos concluídos sem intervenção manual no painel do provedor.

## 3c — Cartão de crédito online (flag `payments.card.enabled`)

- **Pré-requisitos adicionais:**
  - Spec `F3c-05` (antifraude + 3DS + estado `IN_REVIEW`) aprovada e implementada; `F3c-02` (PagBank cartão + 3DS) concluída.
  - `docs/security/pci.md` e `docs/ops/chargebacks.md` revisados.
  - Política de conferência de documento com foto na retirada (`docs/ops/pickup-id-policy.md` e spec `F3d-05`) em vigor: conferir sempre nome do documento com foto × nome do pedido; terceiros precisam de autorização do comprador; registrar apenas "documento verificado" + atendente na auditoria (nunca número de documento).
- **Meta:** 10 transações (aprovadas, recusadas, uma em análise `IN_REVIEW` se o sandbox permitir, 1 estorno).
- **Critérios de sucesso:** nenhum dado de cartão (PAN/CVV) no servidor ou logs (auditoria de tráfego e logs); mensagens de recusa genéricas; 3DS/antifraude operando conforme `F3c-05`.

## 3d — Entrega local em Tubarão-SC (flag `delivery.enabled`)

- **Pré-requisitos adicionais:**
  - Exatamente **4 faixas de distância** cadastradas no admin por unidade (`docs/ops/delivery-bands.md`), janelas configuradas, chave do provedor de rotas (`ORS_API_KEY`) ativa e código IBGE de Tubarão (`4218707`) conferido.
- **Meta:** **frete conferido em 20 endereços reais** (comparar com o trajeto do entregador) e 10 entregas completas.
- **Critérios de sucesso:** erro de distância tolerável acordado com a loja (≤ 1 faixa); nenhum endereço fora de Tubarão aceito; capacidade por janela respeitada.
