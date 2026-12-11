<!-- MODELO — revisão jurídica obrigatória -->
# Política de Privacidade — MODELO (revisão jurídica obrigatória)

> **ATENÇÃO:** Este documento é um **modelo estrutural** para apoio à redação. Não constitui aconselhamento jurídico e **não deve ser publicado como definitivo** sem revisão e aprovação do departamento jurídico / encarregado de dados (DPO) da farmácia.

## Checklist antes de aprovar
- [ ] Preencher todos os marcadores `[[PREENCHER]]` e validar cada ponto marcado com `[[CONFIRMAR COM JURÍDICO]]`.
- [ ] Confirmar razão social, CNPJ, endereços das unidades e e-mail oficial do Encarregado de Dados (DPO) em `/admin/configuracoes`.
- [ ] Validar os prazos de retenção de dados com o contador e o jurídico.
- [ ] Confirmar a lista de operadores ativos antes de ligar a loja.
- [ ] Atualizar `STATUS` para `"approved"` e sincronizar `legal.privacyVersion` com `CONTENT_VERSION`.

---

## 1. Controlador dos dados
- **Razão social:** `[[PREENCHER — preenchido automaticamente de store.legal.legalName]]`
- **CNPJ:** `[[PREENCHER — preenchido automaticamente de store.legal.cnpj]]`
- **Unidades físicas:** `[[PREENCHER — preenchido automaticamente do cadastro de unidades]]`
- **Canal do Encarregado pelo Tratamento de Dados Pessoais (DPO):** `[[PREENCHER — preenchido automaticamente de store.legal.dpoEmail]]`

## 2. Dados coletados, finalidades e bases legais
`[[CONFIRMAR COM JURÍDICO: revisar finalidades, bases legais e dados efetivamente coletados em cada etapa]]`

| Etapa | Dados tratados | Finalidade | Base legal (a confirmar) |
| --- | --- | --- | --- |
| Cadastro e acesso à conta | Nome, e-mail, telefone (opcional), hash de senha | Identificação do cliente, autenticação e comunicação sobre a conta | `[[CONFIRMAR COM JURÍDICO]]` |
| Pedidos e retirada/entrega | Nome, e-mail, telefone, endereço de entrega (quando aplicável), itens do pedido | Separação, confirmação, entrega ou retirada em loja em Tubarão-SC | `[[CONFIRMAR COM JURÍDICO]]` |
| CPF opcional no pedido | CPF (armazenado cifrado, somente se informado pelo cliente) | Emissão fiscal na loja física quando solicitado pelo cliente | `[[CONFIRMAR COM JURÍDICO]]` |
| Comunicação promocional (opcional) | E-mail e registro de aceite | Envio de ofertas e novidades somente mediante opt-in expresso | `[[CONFIRMAR COM JURÍDICO]]` |
| Segurança e prevenção a fraudes | Endereço IP (parcial/mascarado nos registros), data/hora, logs técnicos de erro | Proteção contra abuso, controle de taxa e auditoria de segurança | `[[CONFIRMAR COM JURÍDICO]]` |

**Dados que NÃO coletamos na loja online:**
- Dados completos de cartão de crédito/débito (PAN e CVV nunca transitam pelo servidor da loja).
- Receitas médicas ou prescrições (a loja online não comercializa medicamentos).

## 3. Operadores e compartilhamento
Os dados pessoais podem ser tratados por operadores estritamente necessários ao funcionamento da loja:
- **Hospedagem e infraestrutura:** servidor próprio da operação (VPS dedicada Contabo; `[[CONFIRMAR COM JURÍDICO: detalhamento contratual de transferência internacional, se aplicável]]`).
- **Envio de e-mails transacionais (SMTP):** Amazon SES (região `sa-east-1` — São Paulo, com fallback Resend).
- **Meios de pagamento (quando habilitados):** provedores de pagamento responsáveis pelo processamento seguro de Pix e cartão (`[[PREENCHER: gateways ativos]]`).
- **Cálculo de rotas e entrega (quando habilitado na etapa de entrega):** OpenRouteService (HeiGIT — geocodificação estruturada e cálculo de distância de rota) e serviços públicos de consulta de CEP (ViaCEP e BrasilAPI como fallback), recebendo exclusivamente CEP, logradouro, número, cidade e UF — nunca nome, telefone, e-mail ou número do pedido (`[[CONFIRMAR COM JURÍDICO: validar plano/termos do OpenRouteService e listagem de operadores antes de habilitar entregas]]`).
- **Monitoramento técnico de erros:** instância própria de monitoramento (GlitchTip auto-hospedado), sem envio de dados pessoais identificáveis.

Não comercializamos dados pessoais nem compartilhamos informações de produtos visualizados com redes de anúncios sem consentimento prévio e específico.

## 4. Cookies utilizados
A loja utiliza apenas cookies estritamente necessários ao funcionamento de autenticação, preferência de unidade selecionada e segurança. A tabela técnica atualizada de cookies é gerada diretamente a partir do catálogo oficial da aplicação (`lib/auth-constants.ts`).

## 5. Prazos de retenção
- **Conta e registros de consentimento:** `[[PREENCHER / CONFIRMAR COM JURÍDICO]]`.
- **Registros de pedidos e obrigações fiscais:** `[[PREENCHER / CONFIRMAR COM JURÍDICO]]`.
- **Endereço de entrega (snapshot do pedido e endereços salvos):** utilizado exclusivamente para cotação de frete, agendamento e realização da entrega em Tubarão-SC; retido pelo prazo do pedido/conta e anonimizado em solicitações de eliminação (LGPD) (`[[PREENCHER: prazo de retenção — CONFIRMAR COM JURÍDICO]]`).
- **CPF opcional informado em pedido:** apagado automaticamente após `[[PREENCHER: N dias — confirmar com jurídico/contador]]`.
- **Logs técnicos de segurança e auditoria:** `[[PREENCHER / CONFIRMAR COM JURÍDICO]]`.

## 6. Direitos do titular e canal de atendimento
O titular pode solicitar confirmação de tratamento, acesso, correção, portabilidade, revogação de consentimento ou eliminação de dados pela área **Minha Conta > Privacidade** ou diretamente pelo e-mail do Encarregado (DPO) informado na seção 1.
- **Prazo de resposta previsto:** `[[PREENCHER / CONFIRMAR COM JURÍDICO]]`.

## 7. Atualizações desta política
Alterações relevantes serão publicadas com nova identificação de versão e data de vigência.
