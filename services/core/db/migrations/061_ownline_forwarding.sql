-- Lease-family buyer forwarding targets, verification challenges, durable jobs and local mock deliveries.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN
    RETURN;
  END IF;

  CREATE TABLE ownline_forward_targets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    channel text NOT NULL CHECK (channel IN ('EMAIL','TELEGRAM','WEBHOOK','FEISHU','WECOM')),
    destination text NOT NULL CHECK (length(destination) <= 2048),
    webhook_secret_encrypted bytea,
    scope text NOT NULL CHECK (scope IN ('ALL','LEASE')),
    lease_id uuid REFERENCES ownline_leases(id),
    content_mode text NOT NULL DEFAULT 'CODE_ONLY' CHECK (content_mode IN ('CODE_ONLY','FULL')),
    status text NOT NULL DEFAULT 'PENDING_VERIFY' CHECK (status IN ('PENDING_VERIFY','ACTIVE','PAUSED','DISABLED')),
    verified_at timestamptz,
    consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope='ALL' AND lease_id IS NULL) OR (scope='LEASE' AND lease_id IS NOT NULL)),
    CHECK ((channel IN ('WEBHOOK','FEISHU','WECOM')) = (webhook_secret_encrypted IS NOT NULL)),
    CHECK (channel<>'TELEGRAM' OR destination='' OR destination ~ '^-?[0-9]{1,20}$'),
    CHECK (status NOT IN ('ACTIVE','PAUSED') OR verified_at IS NOT NULL)
  );
  CREATE INDEX ownline_forward_targets_user_status ON ownline_forward_targets(user_id,status,created_at DESC);
  CREATE INDEX ownline_forward_targets_lease ON ownline_forward_targets(lease_id) WHERE scope='LEASE' AND status<>'DISABLED';

  CREATE FUNCTION guard_ownline_forward_target() RETURNS trigger LANGUAGE plpgsql AS $function$
  BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'OwnLine forward target history cannot be deleted'; END IF;
    IF TG_OP='UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.channel IS DISTINCT FROM OLD.channel OR NEW.scope IS DISTINCT FROM OLD.scope OR NEW.lease_id IS DISTINCT FROM OLD.lease_id
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR (NEW.destination IS DISTINCT FROM OLD.destination AND NOT
          (OLD.channel='TELEGRAM' AND OLD.destination='' AND NEW.destination<>'' AND OLD.status='PENDING_VERIFY'))
        OR NEW.webhook_secret_encrypted IS DISTINCT FROM OLD.webhook_secret_encrypted THEN
        RAISE EXCEPTION 'OwnLine forward target identity is immutable';
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users u JOIN shops s ON s.id=NEW.shop_id AND s.site_id IN ('ownline','duplex') AND s.status='ACTIVE'
      WHERE u.id=NEW.user_id AND u.auth_kind='LOCAL' AND u.role='USER' AND u.account_status='ACTIVE'
        AND u.shop_id IS NOT DISTINCT FROM CASE WHEN s.kind='OFFICIAL' THEN NULL::uuid ELSE s.id END) THEN
      IF TG_OP<>'UPDATE' THEN
        RAISE EXCEPTION 'OwnLine forward target requires a local buyer in the matching shop'; END IF;
      IF NEW.status<>'DISABLED' OR NEW.content_mode IS DISTINCT FROM OLD.content_mode
        OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
        OR NEW.consecutive_failures IS DISTINCT FROM OLD.consecutive_failures THEN
        RAISE EXCEPTION 'OwnLine forward target requires a local buyer in the matching shop'; END IF;
    END IF;
    IF NEW.scope='LEASE' AND NOT EXISTS (SELECT 1 FROM ownline_leases l
      WHERE l.id=NEW.lease_id AND l.user_id=NEW.user_id AND l.shop_id=NEW.shop_id) THEN
      RAISE EXCEPTION 'OwnLine forward lease must belong to its buyer and shop';
    END IF;
    IF NEW.status IN ('ACTIVE','PAUSED') AND NEW.verified_at IS NULL THEN
      RAISE EXCEPTION 'OwnLine forward target must be verified before activation';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END
  $function$;
  CREATE TRIGGER ownline_forward_target_guard BEFORE INSERT OR UPDATE OR DELETE ON ownline_forward_targets
    FOR EACH ROW EXECUTE FUNCTION guard_ownline_forward_target();

  CREATE TABLE ownline_forward_verifications (
    target_id uuid PRIMARY KEY REFERENCES ownline_forward_targets(id),
    kind text NOT NULL CHECK (kind IN ('EMAIL','TELEGRAM')),
    token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX ownline_forward_verification_expiry ON ownline_forward_verifications(expires_at) WHERE consumed_at IS NULL;

  CREATE TABLE ownline_forward_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    target_id uuid NOT NULL REFERENCES ownline_forward_targets(id),
    message_id uuid NOT NULL REFERENCES ownline_messages(id),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','RETRYING','FAILED','SKIPPED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    aggregate_count integer NOT NULL DEFAULT 1 CHECK (aggregate_count >= 1),
    is_aggregate boolean NOT NULL DEFAULT false,
    last_error varchar(300),
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    UNIQUE (message_id,target_id)
  );
  CREATE INDEX ownline_forward_jobs_due ON ownline_forward_jobs(status,next_attempt_at,created_at);
  CREATE INDEX ownline_forward_jobs_target_sent ON ownline_forward_jobs(target_id,sent_at DESC) WHERE status='SENT';
  CREATE INDEX ownline_forward_jobs_target_pending ON ownline_forward_jobs(target_id,next_attempt_at) WHERE status IN ('PENDING','RETRYING');

  CREATE TABLE ownline_forward_mock_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid UNIQUE REFERENCES ownline_forward_jobs(id),
    target_id uuid NOT NULL REFERENCES ownline_forward_targets(id),
    kind text NOT NULL CHECK (kind IN ('MESSAGE','TEST')),
    channel text NOT NULL CHECK (channel IN ('EMAIL','TELEGRAM','WEBHOOK','FEISHU','WECOM')),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE ownline_forward_worker_state (
    key text PRIMARY KEY,
    value text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
END
$ownline$;
