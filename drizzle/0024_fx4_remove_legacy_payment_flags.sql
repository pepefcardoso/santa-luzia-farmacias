-- FX4: remove unused legacy duplicate payment flags from app_setting.
-- Real V1+ flags are `payments.pix.enabled` and `payments.card.enabled` (default false).
-- Note: `audit_log` is append-only (immutable) and intentionally untouched.
DELETE FROM "app_setting"
WHERE "key" IN ('payment.pixEnabled', 'payment.cardEnabled');
