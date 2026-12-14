<!-- docs/adr/README.md -->
# ADRs

Formato: Contexto → Decisão → Consequências → Alternativas. Status: Proposto | Aceito | Substituído.
ADR aceito só muda por novo ADR. Caminho protegido (revisão humana).

| # | Título | Status |
|---|---|---|
| 001 | Construir no app atual (monólito modular) e stack | Aceito |
| 002 | App como sistema de registro; estoque manual | Aceito |
| 003 | Sem túnel; integração futura por conector de saída | Aceito |
| 004 | Pagamentos com dois provedores (PagBank e Cielo) | Aceito |
| 005 | Configurações em banco com registro tipado | Aceito |
| 006 | Escopo de catálogo V1 e bloqueio de medicamentos | Aceito |
| 007 | Confirmação da loja antes do pagamento + link de pagamento | Aceito |
| 008 | Ledger de estoque e página de revisão | Aceito |
| 009 | Dois realms de autenticação (cliente e equipe) | Aceito |
| 010 | Links de acesso a pedido (ver e pagar) | Aceito |
| 011 | Pedido: carrinho no cliente, reserva na confirmação, baixa na separação | Aceito |
| 012 | Jobs: fila em Postgres, execução no processo do web | Aceito |
| 013 | Mídia de produtos em volume local, servida por rota própria | Aceito |
| 014 | Corte da V1 e política de feature flags | Aceito |
| 015 | E-mail transacional via Amazon SES (sa-east-1) e entregabilidade | Aceito |
| 016 | Política de backup V1 (RPO 1 h / RTO 4 h) e plano WAL/PITR pré-3b | Aceito |
