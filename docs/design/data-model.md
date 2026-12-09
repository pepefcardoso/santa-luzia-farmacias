<!-- docs/design/data-model.md -->
# Modelo de dados (Fases 1–3)

Convenções: PK `uuid` (`gen_random_uuid()`), exceto tabelas do Better Auth (id `text`, gerado pela biblioteca).
`created_at`/`updated_at` `timestamptz`. Dinheiro em **centavos** (`integer`, `CHECK >= 0`, nome `*_cents`). Fuso só na exibição.
Enums fechados = `pgEnum` (adicionar valor = migration expand). Soft delete só onde indicado. Nenhuma PII em colunas de log.
Tabelas append-only: `REVOKE UPDATE, DELETE, TRUNCATE` da role `app` + trigger `prevent_append_only_mutation()` (já existe na migration 0000).
Cada migration que cria tabela concede o necessário à role `app` (o default privileges do harness só cobre DML; conferir `docker/db/init/01-roles.sh`).

## Plataforma (`lib/db/schema.ts`)
- `audit_log`, `domain_event` (existem).
- `unit(id, slug unique, name, short_name, active bool, created_at)` — migration insere `km60` e `morrotes` (dado de referência, não PII).
- `rate_limit(key text, window_start timestamptz, count int, PK(key, window_start))` — upsert atômico; job de limpeza.

## identity — dois realms (ADR-009)
Better Auth gera o esquema base; prefixos de tabela distintos por realm.
- Cliente: `customer_user(id, name, email unique lower, email_verified, phone null, created_at, updated_at, anonymized_at null)`, `customer_session`, `customer_account`, `customer_verification`.
- Equipe: `staff_user(id, name, email unique lower, email_verified, role staff_role, active bool, two_factor_enabled bool, invited_by, created_at, updated_at)`, `staff_session`, `staff_account`, `staff_verification`, `staff_two_factor(secret cifrado, backup_codes hash)`.
- `staff_role`: `attendant | pharmacist | manager | admin`.
- `staff_unit(staff_id → staff_user, unit_id → unit, PK(staff_id, unit_id))`. `admin` enxerga todas as unidades sem linhas.
- `staff_invitation(id, email, role, unit_ids uuid[], token_hash bytea unique, expires_at, accepted_at, revoked_at, invited_by)`.
- `customer_address(id, customer_id → customer_user, label, cep, street, number, complement, neighborhood, city, ibge_code, reference, is_default, created_at)`.

## privacy
- `consent(id, subject_type 'customer'|'guest', subject_ref, purpose 'terms'|'privacy'|'marketing_email', granted bool, document_version, created_at)` append-only.
- `privacy_request(id, customer_id → customer_user null, contact_email, type 'export'|'erasure', status 'pending_verification'|'open'|'in_progress'|'done'|'rejected', verify_token_hash bytea null, requested_at, verified_at null, processed_by text, processed_at, notes)`. Pedidos de titular sem conta exigem verificação por e-mail antes de virarem `open`.

## settings
- `app_setting(key, scope 'global'|'unit', scope_id uuid null, value jsonb, version int, updated_by text, updated_at, PK(key, scope, coalesce(scope_id, zero-uuid)))`.
- `unit_profile(unit_id PK → unit, legal_name, cnpj, address_line, neighborhood, city, state, cep, lat numeric(9,6), lng numeric(9,6), phone, whatsapp, email, pickup_enabled, delivery_enabled, temporarily_closed, notes)`.
- `unit_hours(id, unit_id, weekday 0-6, opens time, closes time)` — vários intervalos por dia (intervalo de almoço). Sem sobreposição (constraint ou validação testada).
- `unit_closure(id, unit_id null=todas, date, opens time null, closes time null, reason)` — feriados/exceções; sem horário = fechado o dia todo.

## catalog
- `category(id, parent_id null, slug unique, name, sort int, sellable bool default false, requires_review bool default false, published bool)`.
- `brand(id, slug unique, name)`.
- `product(id, slug unique, name, description, category_id, brand_id null, ean text null, sku text null, trier_code int null, price_cents, promo_price_cents null, promo_starts_at null, promo_ends_at null, max_per_cart int default 10, status 'draft'|'published'|'archived'|'quarantined', quarantine_reason null, reviewed_by text null, reviewed_at null, search_vector tsvector (gerado), created_by, created_at, updated_at)`.
  Índices: unique parcial em `ean`, `sku`, `trier_code` (onde não nulo); GIN em `search_vector`; trigram em `name`.
  EAN é **texto** (GTIN-8/12/13/14, preserva zeros à esquerda). `trier_code` é o "código reduzido" da Trier.
- `product_image(id, product_id, storage_key, width, height, alt, sort, is_primary)`.
- `import_batch(id, filename, status 'uploaded'|'mapped'|'validated'|'applied'|'failed', mapping jsonb, stats jsonb, created_by, created_at, applied_at)`.
- `import_row(batch_id, row_no, raw jsonb, normalized jsonb, status 'ok'|'error'|'quarantine'|'skipped', errors jsonb, PK(batch_id,row_no))`.

## inventory
- `stock_level(unit_id, product_id, on_hand int >= 0, version int, counted_at, updated_by text, updated_at, PK(unit_id, product_id))`.
- `stock_movement(id, unit_id, product_id, delta int, before int, after int, reason 'MANUAL_EDIT'|'REVIEW_PAGE'|'IMPORT'|'ORDER_PICKED'|'ORDER_RETURNED', reference_type, reference_id, actor_id text, note, created_at)` **append-only**.
- `stock_reservation(id, unit_id, product_id, qty int > 0, reference_type, reference_id uuid, status 'active'|'committed'|'released', expires_at, created_at, closed_at)`. `reservado` = soma das `active`.

## orders
- `order(id, number text unique 'SL-000123' (sequence), public_id text unique (22+ chars aleatórios), unit_id, customer_id null → customer_user, contact_name, contact_email, contact_phone, fulfillment_type 'pickup'|'delivery', payment_mode 'online'|'pay_at_store', status order_status, fiscal_status 'not_entered'|'entered'|'invoiced', subtotal_cents, discount_cents, shipping_cents, total_cents, refunded_cents default 0, customer_note, delivery_address jsonb null (snapshot), delivery_distance_m null, delivery_slot_start null, delivery_slot_end null, delivery_approx bool default false, expires_at null, confirmed_at, paid_at, ready_at, completed_at, cancelled_at, cancel_reason, revision int default 0, trier_sale_number text null, trier_invoice_number text null, trier_invoice_key text null, invoice_cpf_enc text null, idempotency_key unique, created_at, updated_at)`.
- `order_item(id, order_id, product_id, name_snapshot, ean_snapshot, trier_code_snapshot, unit_price_cents, original_quantity, quantity, line_total_cents, unavailable_reason null)`.
- `order_revision(id, order_id, revision_no, actor_id, reason, before jsonb, after jsonb, total_before_cents, total_after_cents, created_at)` append-only.
- `order_status_history(id, order_id, from_status, to_status, actor_type 'staff'|'customer'|'system', actor_id, note, created_at)` append-only.
- `order_access_token(id, order_id, token_hash bytea unique, scopes text[], label text, expires_at, revoked_at, last_used_at, created_at)`.
- Enum `order_status`: `PENDING_CONFIRMATION, AWAITING_PAYMENT, CONFIRMED_PAY_AT_STORE, PAID, PREPARING, READY, OUT_FOR_DELIVERY, COMPLETED, REJECTED, EXPIRED, CANCELLED, REFUNDED`.

## payments (3b/3c)
- `payment(id, order_id, provider 'pagbank'|'cielo'|'fake', method 'pix'|'credit_card', status payment_status, amount_cents, installments int default 1, provider_ref, pix_emv text null, pix_expires_at null, failure_code null, needs_review bool default false, review_reason text null, idempotency_key unique, paid_at null, created_at, updated_at)`. `payment_status`: `PENDING|IN_REVIEW|PAID|FAILED|EXPIRED|CANCELLED|PARTIALLY_REFUNDED|REFUNDED`. Índice único parcial `(order_id) WHERE method = 'pix' AND status = 'PENDING'` garante no máximo um Pix pendente por pedido.
- `payment_event(id, provider, event_id, payload jsonb (apenas campos necessários, sem PAN), received_at, processed_at, UNIQUE(provider,event_id))` (inbox).
- `refund(id, payment_id, order_id, amount_cents, status 'requested'|'pending'|'done'|'failed', provider_ref, reason, requested_by text, created_at, updated_at)`.
- Grants da role `app`: `SELECT, INSERT, UPDATE` em `payment`, `payment_event` e `refund` (sem `DELETE` em nenhuma das três).

## fulfillment (3d)
- `delivery_fee_band(id, unit_id, max_distance_m, fee_cents, sort)`.
- `delivery_slot_rule(id, unit_id, weekday, starts time, ends time, slot_minutes, capacity)`.
- `delivery_slot_booking(id, order_id unique, unit_id, slot_date date, starts time, ends time, status 'tentative'|'confirmed'|'released')`. Capacidade usa `tentative` + `confirmed`.
- `geocode_cache(key_hash text PK, lat, lng, provider, precision 'address'|'cep', expires_at)`; `route_cache(key_hash PK, distance_m, duration_s, provider, expires_at)`.

## notifications
- E-mails transacionais usam a fila `job` (`notifications.send_email` com `dedupe_key`, ADR-012) — sem tabela `email_outbox` separada. **Sem PII e sem token no payload**: destinatário, dados e link de acesso são carregados/gerados no momento do envio (ADR-010).
- `push_subscription(id, staff_id → staff_user, endpoint unique, p256dh, auth, created_at)` (F3a-08).

## jobs
- `job(id uuid, name text, data jsonb, status 'pending'|'running'|'done'|'failed', priority int default 0, run_at timestamptz, attempts int default 0, max_attempts int default 3, locked_at timestamptz null, locked_by text null, last_error_code text null, dedupe_key text unique null, created_at timestamptz, finished_at timestamptz null)` + índice parcial `(run_at) WHERE status = 'pending'`. Fila própria em Postgres (ADR-012), sem pg-boss, sem DDL em runtime; `enqueue(tx, ...)` participa da transação do chamador. Payload validado por Zod e sem PII/token.

## FKs entre módulos
Declaradas no `schema.ts` com `.references()` (permitido schema→schema, F1-00). Teste `tests/integration/schema-graph.test.ts` valida: (a) todas as FKs esperadas existem; (b) o grafo de imports de schema é acíclico.
