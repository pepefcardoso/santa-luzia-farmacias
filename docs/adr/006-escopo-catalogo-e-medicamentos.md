<!-- docs/adr/006-escopo-catalogo-e-medicamentos.md -->

# ADR-006 — Escopo de catálogo V1 e bloqueio de medicamentos

Status: Aceito · 2026-11-30

## Contexto

Venda remota de medicamentos tem exigências sanitárias próprias (AFE com o site, farmacêutico RT, vedações de controlados).
A V1 evita esse escopo. A farmácia confirmou que perfumaria/higiene não exige nada além do já levantado.

## Decisão

- Vendável: perfumaria, cosméticos, higiene pessoal, shampoos/cremes cosméticos, fraldas e afins.
- Bloqueio técnico: allowlist de categorias; publicar produto exige categoria da allowlist.
- Importação/cadastro: linha com `principio_ativo`, indicador de manipulado, registro MS ou departamento fora da allowlist vai para **quarentena**;
  só farmacêutico/admin aprova. Teste automatizado cobre o bloqueio.
- Textos sem alegação de tratamento/cura/diagnóstico; revisão do RT antes de publicar produto dermatológico.
- Medicamento que aparecer por engano: despublicação imediata + `audit_log`.
- Rodapé exibe dados legais configuráveis (razão social, CNPJ, RT/CRF, licença).

## Consequências

Qualquer expansão para medicamentos exige novo ADR, validação regulatória (RT/vigilância/jurídico) e revisão de LGPD.
