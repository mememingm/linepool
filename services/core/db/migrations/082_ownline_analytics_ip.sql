-- 2026-12-03: visitor IP on analytics events (admin drill-down only). Country is filled from Cloudflare CF-IPCountry.
ALTER TABLE ownline_analytics_events ADD COLUMN IF NOT EXISTS ip inet;
