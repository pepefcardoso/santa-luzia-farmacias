<!-- docs/ops/client-ip.md -->
# IP real do cliente atrás do Traefik (F1-06)

## Como o app resolve o IP (`lib/client-ip.ts`)

1. O app **nunca** confia no primeiro IP (mais à esquerda) de `X-Forwarded-For`, pois qualquer cliente pode enviá-lo forjado.
2. Com Traefik na frente da VPS (`TRUSTED_PROXY_HOPS=1`, padrão), o Traefik acrescenta o IP real da conexão TCP ao final de `X-Forwarded-For` e sobrescreve `X-Real-IP`.
   - `getClientIpFromHeaders()` lê `X-Forwarded-For` **da direita para a esquerda** descontando `TRUSTED_PROXY_HOPS`.
   - Se o cliente enviar `X-Forwarded-For: 1.2.3.4`, o Traefik encaminha `X-Forwarded-For: 1.2.3.4, <ip-real>` e o app extrai `<ip-real>`.
3. Se houver Cloudflare na frente do Traefik (com firewall da VPS bloqueando origem fora dos IPs da Cloudflare), configure `CLIENT_IP_HEADER=cf-connecting-ip` (ou `TRUSTED_PROXY_HOPS=2`). Sem essa variável, `CF-Connecting-IP` é ignorado.
4. Nas rotas HTTP do Better Auth (`/api/auth/customer/*` e `/api/auth/staff/*`), `advanced.ipAddress.ipAddressHeaders` usa `["x-real-ip"]` em vez do `X-Forwarded-For` padrão da biblioteca.

## Validação obrigatória em staging

Execute a partir de uma máquina externa enviando um `X-Forwarded-For` forjado e confirme nos logs/rate-limit que o IP forjado (`1.2.3.4`) **não** burla o limite:

```bash
for i in $(seq 1 6); do
  curl -s -o /dev/null -w "req $i -> %{http_code}\n" \
    -H "X-Forwarded-For: 1.2.3.$i" \
    https://<staging>/conta/entrar
done
```
