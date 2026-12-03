<!-- docs/specs/F3d-02-cep-geocodificacao-e-distancia.md -->
# F3d-02 — CEP, geocodificação e distância (cotação de frete)
Fase: 3d · Depende de: F3d-01 · Tamanho: L · Protegido: não · ADRs: 005

## Objetivo
Calcular o frete por distância de carro, limitado a Tubarão, com cache, fallback e mínimo envio de dados a terceiros.

## Escopo
- `fulfillment/providers/`: `CepProvider` (ViaCEP principal, BrasilAPI como fallback), `GeocodeProvider` e `RouteProvider` (OpenRouteService), por interface; seleção por `delivery.distanceProvider`. Sem dependências novas (fetch com timeout de 3 s, Zod nas respostas).
- `quoteDelivery(unitId, address)`: valida CEP; resolve logradouro/bairro/cidade/UF/IBGE; **recusa cidade fora de `delivery.allowedIbgeCodes`** com mensagem "Entregamos apenas em Tubarão"; geocodifica (logradouro + número + cidade + UF + CEP); calcula distância e duração da rota da unidade (`unit_profile.lat/lng`) ao destino; aplica `feeForDistance`; devolve `{ distanceM, feeCents, approx, eligible }`.
- **Precisão baixa** (só CEP/rua) ou **falha do provedor de rotas**: usa o centro do CEP e/ou distância em linha reta × 1,4 e soma `delivery.approxMarginM` (padrão 500 m); marca `approx = true` (exibido à equipe no pedido).
- Cache em `geocode_cache` (90 dias) e `route_cache` (30 dias) por hash do endereço normalizado; contador diário de uso do provedor e circuito aberto ao chegar perto da cota.
- **Privacidade**: ao provedor só vão logradouro, número, cidade, UF e CEP; nunca nome, telefone ou e-mail (teste captura a requisição de saída). Registrar o provedor na política de privacidade (F2-08).
- Env: `ORS_API_KEY` (segredo), `ORS_BASE_URL`. Rate limit da cotação: 20/10 min/IP.
- Tabelas `geocode_cache`, `route_cache` + migration única.

## Fora de escopo
Mapa na interface, roteirização de entregadores.

## Critérios de aceite
- **AC-1** CEP de outra cidade → inelegível sem chamar geocodificação/rotas.
- **AC-2** Segunda cotação do mesmo endereço não chama o provedor (cache).
- **AC-3** Falha/timeout do provedor de rotas → resposta com `approx = true` e valor coerente, sem erro ao cliente.
- **AC-4** A requisição de saída contém só logradouro, número, cidade, UF e CEP (servidor fake captura).
- **AC-5** ViaCEP indisponível → fallback BrasilAPI; ambos indisponíveis → mensagem amigável e opção de falar pelo WhatsApp.
- **AC-6** Respostas de terceiros inválidas são rejeitadas pelo Zod sem quebrar o checkout.
- **AC-7** Cota diária esgotada abre o circuito e usa o fallback aproximado.
- **AC-8** Teste de conformidade do frete: 20 endereços de fixture (sintéticos) geram valores nas faixas esperadas.

## Ações humanas
Criar a chave do OpenRouteService; **conferir o código IBGE de Tubarão** em fonte oficial antes de ligar `delivery.enabled`; registrar o provedor na política de privacidade.
