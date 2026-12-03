#!/usr/bin/env bash
set -euo pipefail

# docs/security/evidencias-fase-1.sh — rodar contra o staging (acrescente CURL_AUTH="-u user:pass" se houver basic-auth)
BASE="${BASE:-https://staging.santaluziafarmacias.com.br}"
CURL_ARGS=()
if [[ -n "${CURL_AUTH:-}" ]]; then
  # shellcheck disable=SC2206
  CURL_ARGS=($CURL_AUTH)
fi

echo "== cabeçalhos (cada um deve vir UMA vez) =="
curl -sI "${CURL_ARGS[@]}" "$BASE/conta/entrar" | grep -iE "content-security-policy|referrer-policy|x-content-type-options|permissions-policy|strict-transport|frame-ancestors|x-robots"

echo "== auth/get-session: no-store e sem cookie =="
curl -sI "${CURL_ARGS[@]}" "$BASE/api/auth/customer/get-session" | grep -iE "cache-control|set-cookie"

echo "== X-Forwarded-For forjado NÃO pode zerar o limite (esperado: 429 no fim) =="
for i in $(seq 1 120); do
  curl -s "${CURL_ARGS[@]}" -o /dev/null -w "%{http_code} " -H "X-Forwarded-For: 198.51.100.$((i%250+1))" "$BASE/api/auth/customer/get-session"
done; echo

echo "== cabeçalho interno forjado também é ignorado (esperado: 429 no fim) =="
for i in $(seq 1 120); do
  curl -s "${CURL_ARGS[@]}" -o /dev/null -w "%{http_code} " -H "x-sl-client-ip: 203.0.113.$((i%250+1))" "$BASE/api/auth/customer/get-session"
done; echo

echo "== rotas fora da allowlist respondem 404 =="
curl -s "${CURL_ARGS[@]}" -o /dev/null -w "%{http_code}\n" -X POST "$BASE/api/auth/customer/sign-up/email" -H 'content-type: application/json' -d '{}'
curl -s "${CURL_ARGS[@]}" -o /dev/null -w "%{http_code}\n" -X POST "$BASE/api/auth/staff/sign-up/email" -H 'content-type: application/json' -d '{}'
