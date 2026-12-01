<!-- docs/specs/README.md -->

# Specs e fluxo de execução

## Prompt para despachar um agente

```text
Leia AGENTS.md e os ADRs citados na spec docs/specs/<ID>-<slug>.md.
Implemente somente essa spec. Escreva o plano (3–6 linhas) na descrição do PR antes de codar.
Cumpra os critérios de aceite com testes e rode `pnpm check`. Se algo faltar ou for ambíguo, pare e registre em "Dúvidas".
Abra PR para a branch feat/<ID>-<slug> seguindo o template. Não toque em caminhos protegidos sem rotular `needs-human`.
```

## Fluxo

spec aprovada por você → agente implementador → agente revisor (contexto limpo, checklist do template) → CI → merge humano
(obrigatório em caminho protegido).

## Ordem da Fase 0

F0-00 → F0-01 → F0-02 → (F0-03 ∥ F0-04) → F0-05 → F0-06 → F0-07 → F0-08 → F0-09 → F0-10
