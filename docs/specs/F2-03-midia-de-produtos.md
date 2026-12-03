<!-- docs/specs/F2-03-midia-de-produtos.md -->
# F2-03 — Mídia de produtos (upload, processamento e entrega)
Fase: 2 · Depende de: F2-02 · Tamanho: L · Protegido: sim (Dockerfile) · ADRs: 013

## Objetivo
Imagens de produto seguras, leves e servidas de um volume local.

## Escopo
- Dependência: `sharp` (declarar uso; lint: só em `modules/catalog/**`).
- Tabela `product_image` + migration única. Env `UPLOADS_DIR` (padrão `./uploads` em dev; `/app/uploads` em produção).
- **Dockerfile**: criar `/app/uploads` com dono `nextjs:nodejs` antes do `USER nextjs`, para o volume nomeado ser gravável. Conferir `compose.backup.yaml` cobre o volume `app_uploads` (e `app_staging_uploads`); corrigir se não.
- Upload por Server Action (`product.edit`): **1 arquivo por requisição** (a UI envia vários em sequência), ≤ 5 MB por arquivo, até 8 imagens por produto (verificado dentro da transação com lock na linha do produto; `is_primary` único por produto via índice único parcial). Validar `file.size` (≤ 5 MB) e o tipo declarado **antes** de `arrayBuffer()`; JPEG/PNG/WebP **validados por assinatura de bytes** (sem animação e sem SVG), `limitInputPixels` = 24 MP (≈ 100 MB descomprimido por imagem), `sharp.concurrency(1)`, `sharp.cache(false)`, processar **um arquivo por vez** (container web tem limite de 1 GB), `rotate()` por EXIF, saída em sRGB (`toColourspace('srgb')`) com **remoção de metadados**, saída WebP em 320/640/1200 px. Nome = SHA-256 do arquivo original; caminho `{hash[0:2]}/{hash}-{largura}.webp`. Escrita atômica (arquivo temporário no mesmo diretório + `rename`; `mkdir -p`; se o hash já existir, não reescrever). Rate limit por ator (30 uploads/h).
- **Limite de corpo:** configurar `experimental.serverActions.bodySizeLimit` = `"6mb"` em `next.config.ts` (vale para **todas** as actions; 16 MB amplifica DoS nas anônimas), com `needs-human`.
- Entrega: `app/media/[...path]/route.ts` (somente GET/HEAD; `params` assíncrono no Next 16). Caminho validado por regex estrita (`^[0-9a-f]{2}/[0-9a-f]{64}-(320|640|1200)\.webp$`), sem `..`; `Cache-Control: public, max-age=31536000, immutable`, `ETag` constante derivado do nome (`"<hash>-<largura>"`) com 304 em `If-None-Match`, `Content-Length` via `stat`, stream com `Readable.toWeb`, `X-Content-Type-Options: nosniff`, `Content-Type: image/webp`. 404 genérico.
- UI (aba **Imagens**): enviar, definir principal, reordenar (botões acessíveis além de arrastar), `alt` obrigatório (padrão = nome do produto), remover.
- **Exclusão sem corrida:** remover uma imagem apaga **só a linha** `product_image`. Os arquivos órfãos são coletados pelo job `maintenance.cleanup` (F3a-06) após 7 dias sem referência.
- **Última imagem:** produto `published` não pode perder a última imagem (a remoção é recusada).
- Componente `ProductImage` com `<img srcset sizes width height loading>` (sem `next/image`, as variantes já existem). Atualizar `publishProduct`: exige ≥ 1 imagem.

## Fora de escopo
CDN, vídeo, imagens por variação, upload de receita/documento.

## Critérios de aceite
- **AC-1** PNG com EXIF/GPS → arquivos gravados sem metadados (conferir com `sharp(...).metadata()`).
- **AC-2** Arquivo `.jpg` que é HTML/SVG/EXE é rejeitado pela assinatura.
- **AC-3** Imagem acima do limite de pixels ou de 5 MB é rejeitada sem consumir memória excessiva (teste com imagem sintética grande).
- **AC-4** `/media/../../etc/passwd`, `%2e%2e`, nome fora da regex → 404.
- **AC-5** Resposta de `/media/...` traz cache imutável, `nosniff`, `ETag`; `If-None-Match` retorna 304.
- **AC-6** Remover a imagem de um produto apaga apenas a linha `product_image` (arquivos ficam intactos para coleta assíncrona na F3a-06, sem corrida); remover a última imagem de produto `published` é recusado.
- **AC-7** Publicar sem imagem é recusado; com imagem, aceito.
- **AC-8** Smoke test em container (staging): upload + exibição funcionam com usuário não-root (documentar passos em `docs/ops/media.md`).
- **AC-9** `pnpm lint` falha se `sharp` for importado fora do módulo (fixture).
- **AC-10** 3 uploads simultâneos do mesmo produto no limite de 8 imagens nunca ultrapassam 8.
- **AC-11** Re-enviar a mesma imagem (mesmo hash) não duplica arquivos e cria a nova linha corretamente.
- **AC-12** Teste com arquivo de 5 MB confirma que o envio passa pelo limite de corpo configurado.
- **AC-13** Requisição com corpo > 6 MB a qualquer action é rejeitada sem processar.

## Checklist de segurança
- [ ] Path traversal  - [ ] Assinatura de bytes  - [ ] Decompression bomb  - [ ] Metadados removidos  - [ ] Rate limit  - [ ] `nosniff`

## Ações humanas
Reconstruir/implantar a imagem em staging e validar escrita no volume; conferir o backup do volume.
