<!-- docs/ops/delivery-providers.md -->
# Operação — Provedores de CEP, Geocodificação e Rotas (F3d-02)

Guia operacional para os provedores externos usados em `quoteDelivery` (`modules/fulfillment/providers/`).

## Provedores ativos

| Papel | Principal | Fallback | Dados enviados |
| --- | --- | --- | --- |
| Consulta de CEP | ViaCEP (`https://viacep.com.br/ws/{cep}/json/`) | BrasilAPI CEP v2 (`https://brasilapi.com.br/api/cep/v2/{cep}`) | Apenas 8 dígitos do CEP |
| Geocodificação | OpenRouteService (`GET /geocode/search/structured`) | Centro do CEP (BrasilAPI v2) | Logradouro, número, cidade, UF, CEP (`country=BR`) |
| Distância de rota | OpenRouteService (`POST /v2/directions/driving-car`) | Aproximação (Haversine × 1,4 + `delivery.approxMarginM`) | Coordenadas da unidade e do destino |

**Nunca** são enviados nome, telefone, e-mail, CPF, número do pedido ou IDs internos.

## Cotas do OpenRouteService (plano gratuito) e circuito

Referência da documentação oficial do OpenRouteService (plano gratuito HeiGIT):
- **Geocode:** 1.000 requisições/dia — circuito abre preventivamente em **900/dia** (90%).
- **Directions:** 2.000 requisições/dia — circuito abre preventivamente em **1.800/dia** (90%).
- O circuito também abre imediatamente se o ORS responder `403` ou `429` (cota/limite excedido).
- Contadores ficam em PostgreSQL (`rate_limit`, janela diária UTC de 86.400 s), seguros com múltiplas instâncias, e reabrem automaticamente na virada do dia UTC (`00:00Z`).
- Nota: a cota real do ORS usa janela deslizante de 24 h a partir da primeira requisição após o último reset; se o circuito local reabrir antes do reset do ORS, o primeiro `403`/`429` reabre o circuito novamente sem derrubar o checkout.

## O que acontece quando a cota esgota ou o provedor cai

1. **Rota indisponível / timeout (3 s) / circuito aberto:** `quoteDelivery` calcula distância aproximada (`Math.round(haversine * 1.4) + delivery.approxMarginM`), retorna `approx = true` e aplica `feeForDistance` normalmente (o checkout não quebra).
2. **ViaCEP indisponível:** fallback automático para BrasilAPI v2.
3. **Ambos provedores de CEP indisponíveis:** retorna erro controlado com mensagem amigável e o WhatsApp da unidade (`unit_profile.whatsapp`).
4. **Provedor `delivery.distanceProvider = "google"`:** não suportado nesta versão; retorna erro controlado (`UNSUPPORTED_PROVIDER`).

## O que fazer ao atingir cota frequentemente

1. Verificar taxa de acerto do cache (`geocode_cache`: 90 dias; `route_cache`: 30 dias; limpos diariamente às 03:30 America/Sao_Paulo por `maintenance.cleanup`).
2. Verificar abuso por IP nos logs de rate limit da cotação (`quote_delivery:<ip>`, limite 20 req / 10 min / IP).
3. Avaliar migração do OpenRouteService para plano pago (Standard) ou instância self-hosted (Docker/JAR) conforme termos comerciais da HeiGIT.

## Rotação da chave `ORS_API_KEY`

1. Gere uma nova chave no painel da conta OpenRouteService (HeiGIT).
2. Atualize `ORS_API_KEY` no arquivo `.env` da VPS (fora do repositório; nunca commitar).
3. Reinicie o container da aplicação (`docker compose up -d --force-recreate web`).
4. Valide uma cotação de entrega na unidade piloto e revogue a chave antiga no painel do ORS.
5. `ORS_API_KEY` é enviada exclusivamente no cabeçalho HTTP `Authorization` e redigida pelo logger (`lib/logger.ts`).
