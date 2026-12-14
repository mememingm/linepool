-- Standalone non-transactional production maintenance script for NoonPing (duplex) scale indexes.
-- Run directly via psql OUTSIDE any transaction block (NEVER inside BEGIN...COMMIT or migrateDatabase()):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/core/db/maintenance/20261211_duplex_scale_indexes.sql
--
-- Safe & idempotent: uses short lock_timeout and CREATE INDEX CONCURRENTLY IF NOT EXISTS.

SET lock_timeout = '3s';

-- Keyset pagination for GET /ownline/admin/deliveries (unfiltered & outcome-filtered)
CREATE INDEX CONCURRENTLY IF NOT EXISTS ownline_message_deliveries_occurred_idx
  ON ownline_message_deliveries (occurred_at DESC, provider ASC, external_message_id ASC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS ownline_message_deliveries_outcome_occurred_idx
  ON ownline_message_deliveries (outcome, occurred_at DESC, provider ASC, external_message_id ASC);

-- Storefront-scoped order listing & daily overview scans
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_sales_storefront_created_idx
  ON orders (sales_storefront_id, created_at DESC);

-- Target-scoped admin audit lookups
CREATE INDEX CONCURRENTLY IF NOT EXISTS admin_audit_target_created_idx
  ON admin_audit (target_id, created_at DESC);
