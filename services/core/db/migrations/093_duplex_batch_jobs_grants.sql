-- Ensure runtime role duplex_app has table privileges on migration 092 batch job tables
-- (for fresh, staging, and DR databases applying migrations automatically without manual grants).
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE duplex_batch_jobs, duplex_batch_job_items TO duplex_app;
  END IF;
END $duplex$;
