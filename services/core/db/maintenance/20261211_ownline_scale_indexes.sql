-- OwnLine Phase 2 (100-agent scale hardening): non-transactional concurrent index script.
-- IMPORTANT: Run directly with psql OUTSIDE any transaction block (NOT via services/core/db/migrate.ts).
-- Safe to re-run (IF NOT EXISTS) with a bounded lock timeout to avoid blocking live traffic.

SET lock_timeout = '3s';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ownline_message_deliveries_occurred_keyset
  ON ownline_message_deliveries (occurred_at DESC, provider ASC, external_message_id ASC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ownline_message_deliveries_outcome_keyset
  ON ownline_message_deliveries (outcome, occurred_at DESC, provider ASC, external_message_id ASC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_storefront_created
  ON orders (sales_storefront_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_admin_audit_target_created
  ON admin_audit (target_id, created_at DESC);
