<!-- docs/adr/003-sem-tunel-conector-de-saida.md -->

# ADR-003 — Sem túnel; integração futura por conector de saída

Status: Aceito · 2026-11-30

## Contexto

A API do Trier (SGF/PDV) roda na máquina da loja (porta 4647, Bearer). A máquina liga seg–sex 08–18,
não aceita instalar VPN/Tailscale e não tem IP estável. A doc sugere IP fixo/DDNS + redirecionamento de porta.

## Decisão

- Não expor o servidor da loja à internet (sem DDNS/port-forward). A VPS não acessa a loja.
- Integração futura: **conector de saída** rodando em um PC da LAN da loja (consulta a SGF pelo IP interno) e falando
  com nosso app por HTTPS de saída, via API de integração por **pull** (`/api/integration/v1`), documentada em
  `docs/integrations/trier/bridge-api.md`. Fila absorve as horas desligadas.
- Nesta fase: **apenas documentação e portas**. Nada é construído.

## Consequências

- Sem superfície de ataque nova; sem dependência de rede da loja. − Latência de sync depende do expediente.
  Pendências com a Trier em `open-questions.md` (relay/nuvem, sandbox, códigos de status, baixa de estoque).
