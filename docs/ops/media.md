<!-- docs/ops/media.md -->
# Operação e Smoke Test de Mídia de Produtos (F2-03)

## Arquitetura resumida

- Upload via Server Action (`product.edit`), limite de 5 MB por arquivo, até 3 arquivos por envio e 8 imagens por produto.
- Processamento via `sharp` (`concurrency(1)`, `cache(false)`, `limitInputPixels = 24 MP`, saída sRGB WebP em `320`, `640` e `1200` px, sem EXIF).
- Armazenamento em `UPLOADS_DIR` (`/app/uploads` em produção/staging; volume nomeado `app_uploads` / `app_staging_uploads`) com nomes endereçados por SHA-256 (`{hash[0:2]}/{hash}-{largura}.webp`).
- Entrega somente leitura (GET/HEAD) em `/media/[...path]` com `Cache-Control: public, max-age=31536000, immutable`, `ETag` e `X-Content-Type-Options: nosniff`.
- Remoção no admin apaga apenas a linha em `product_image`; arquivos órfãos são coletados após 7 dias pelo job `maintenance.cleanup` (F3a-06).

## Smoke test em staging (AC-8)

Após rebuild e deploy em staging:

1. Acessar `/admin/produtos`, abrir (ou criar) um produto de teste e ir na aba **Imagens**.
2. Enviar uma imagem JPEG/PNG/WebP (≤ 5 MB) com texto `alt`.
3. Confirmar que a miniatura renderiza e abrir a URL `/media/<2-hex>/<hash>-640.webp` diretamente:
   - Status `200`, `Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, `ETag` presente.
   - Repetir com `If-None-Match: <ETag>` e confirmar status `304`.
4. Confirmar permissões e dono não-root dentro do container:
   ```bash
   docker exec santaluzia-staging-web ls -ln /app/uploads
   docker exec santaluzia-staging-web find /app/uploads -maxdepth 2 -ls
   ```
   Os arquivos devem pertencer ao UID/GID `1001:1001` (`nextjs:nodejs`).
5. Conferir cobertura de backup do volume (`santaluzia-prod_app_uploads` em produção, `UPLOADS_VOLUME=santaluzia-staging_app_staging_uploads` em staging):
   ```bash
   UPLOADS_VOLUME=santaluzia-staging_app_staging_uploads INTERNAL_NETWORK=santaluzia-staging_internal docker compose -f compose.backup.yaml config
   ```

## Registro de execução

- [ ] Staging validado em: `____-__-__` · Responsável: `__________`
