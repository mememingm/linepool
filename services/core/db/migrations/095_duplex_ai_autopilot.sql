-- NoonPing (duplex) B2B 7x24 Cloud AI Autopilot (Lead Gen & Product Sales) + 6-Layer Anti-Risk Engine.
-- Strictly scoped to SITE_ID=duplex; grants runtime role duplex_app automatically.
-- Next migration after 094_duplex_team_workspace.sql (verified across all workspaces).
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Extend duplex_team_settings with B2B Autopilot global kill switch, daily AI call budget, and Telegram alert chat ID.
  ALTER TABLE duplex_team_settings
    ADD COLUMN IF NOT EXISTS autopilot_kill_switch boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS autopilot_daily_budget integer NOT NULL DEFAULT 2000 CHECK (autopilot_daily_budget BETWEEN 10 AND 100000),
    ADD COLUMN IF NOT EXISTS alert_telegram_chat_id text CHECK (alert_telegram_chat_id IS NULL OR alert_telegram_chat_id ~ '^-?[0-9]{1,20}$');

  -- 2. Reusable B2B Playbooks (persona, product highlights, FAQ, rotated CTA pool, cadence, anti-risk profile).
  CREATE TABLE IF NOT EXISTS duplex_autopilot_playbooks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id),
    name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
    business_mode text NOT NULL DEFAULT 'LEAD_GEN' CHECK (business_mode IN ('LEAD_GEN', 'PRODUCT_SALES', 'FOLLOWUP_NURTURE')),
    persona_name text NOT NULL DEFAULT 'Alex' CHECK (char_length(trim(persona_name)) BETWEEN 1 AND 40),
    persona_role text NOT NULL DEFAULT 'Account Specialist' CHECK (char_length(trim(persona_role)) BETWEEN 1 AND 80),
    tone text NOT NULL DEFAULT 'NATURAL' CHECK (tone IN ('NATURAL', 'POLITE', 'BRIEF')),
    product_summary text NOT NULL DEFAULT '' CHECK (char_length(product_summary) <= 2000),
    offer_highlights jsonb NOT NULL DEFAULT '[]'::jsonb,
    faq_items jsonb NOT NULL DEFAULT '[]'::jsonb,
    forbidden_claims jsonb NOT NULL DEFAULT '[]'::jsonb,
    conversion_goal text NOT NULL DEFAULT '' CHECK (char_length(conversion_goal) <= 500),
    cta_pool jsonb NOT NULL DEFAULT '[]'::jsonb,
    icebreak_intent_zh text NOT NULL DEFAULT '' CHECK (char_length(icebreak_intent_zh) <= 800),
    followup_schedule_hours integer[] NOT NULL DEFAULT ARRAY[24, 72]::integer[],
    followup_intent_zh text NOT NULL DEFAULT '' CHECK (char_length(followup_intent_zh) <= 800),
    handoff_intent_threshold integer NOT NULL DEFAULT 80 CHECK (handoff_intent_threshold BETWEEN 30 AND 100),
    handoff_keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
    send_window_start_hour integer NOT NULL DEFAULT 9 CHECK (send_window_start_hour BETWEEN 0 AND 23),
    send_window_end_hour integer NOT NULL DEFAULT 20 CHECK (send_window_end_hour BETWEEN 1 AND 24),
    anti_risk_profile text NOT NULL DEFAULT 'BALANCED' CHECK (anti_risk_profile IN ('CONSERVATIVE', 'BALANCED', 'CUSTOM')),
    anti_risk_config jsonb NOT NULL DEFAULT '{}'::jsonb,
    enabled boolean NOT NULL DEFAULT true,
    created_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_playbooks_agent_idx
    ON duplex_autopilot_playbooks(agent_id, created_at DESC);

  -- 3. Per-line Autopilot binding, warm-up state, daily sliding stats, health score, and L5 circuit breaker.
  CREATE TABLE IF NOT EXISTS duplex_autopilot_line_configs (
    lease_id uuid PRIMARY KEY REFERENCES ownline_leases(id) ON DELETE CASCADE,
    agent_id uuid NOT NULL REFERENCES agents(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    playbook_id uuid REFERENCES duplex_autopilot_playbooks(id) ON DELETE SET NULL,
    mode text NOT NULL DEFAULT 'OFF' CHECK (mode IN ('OFF', 'DRAFT', 'AUTOPILOT')),
    warmup_started_at timestamptz NOT NULL DEFAULT now(),
    daily_proactive_cap_override integer CHECK (daily_proactive_cap_override IS NULL OR daily_proactive_cap_override BETWEEN 1 AND 500),
    health_score integer NOT NULL DEFAULT 100 CHECK (health_score BETWEEN 0 AND 100),
    consecutive_carrier_errors integer NOT NULL DEFAULT 0 CHECK (consecutive_carrier_errors >= 0),
    proactive_sent_since_reply integer NOT NULL DEFAULT 0 CHECK (proactive_sent_since_reply >= 0),
    sent_today integer NOT NULL DEFAULT 0 CHECK (sent_today >= 0),
    proactive_sent_today integer NOT NULL DEFAULT 0 CHECK (proactive_sent_today >= 0),
    replies_today integer NOT NULL DEFAULT 0 CHECK (replies_today >= 0),
    opt_outs_today integer NOT NULL DEFAULT 0 CHECK (opt_outs_today >= 0),
    stats_day date NOT NULL DEFAULT CURRENT_DATE,
    circuit_open_until timestamptz,
    circuit_reason text,
    last_proactive_at timestamptz,
    next_proactive_allowed_at timestamptz,
    proactive_burst_count integer NOT NULL DEFAULT 0 CHECK (proactive_burst_count >= 0),
    updated_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_lines_agent_mode_idx
    ON duplex_autopilot_line_configs(agent_id, mode, updated_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_autopilot_lines_number_idx
    ON duplex_autopilot_line_configs(number_id);

  -- 4. Proactive Lead-Gen / Product-Sales Campaigns across a multi-number rotation pool.
  CREATE TABLE IF NOT EXISTS duplex_autopilot_campaigns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id),
    playbook_id uuid NOT NULL REFERENCES duplex_autopilot_playbooks(id),
    name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
    status text NOT NULL DEFAULT 'PAUSED' CHECK (status IN ('DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED', 'STOPPED')),
    lease_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    total_leads integer NOT NULL DEFAULT 0 CHECK (total_leads >= 0),
    sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
    replied_count integer NOT NULL DEFAULT 0 CHECK (replied_count >= 0),
    handoff_count integer NOT NULL DEFAULT 0 CHECK (handoff_count >= 0),
    converted_count integer NOT NULL DEFAULT 0 CHECK (converted_count >= 0),
    opt_out_count integer NOT NULL DEFAULT 0 CHECK (opt_out_count >= 0),
    last_error text,
    created_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_campaigns_agent_status_idx
    ON duplex_autopilot_campaigns(agent_id, status, created_at DESC);

  -- 5. Target lead pool for campaigns (sticky number binding + US area-code timezone + multi-touch cadence).
  CREATE TABLE IF NOT EXISTS duplex_autopilot_leads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL REFERENCES duplex_autopilot_campaigns(id) ON DELETE CASCADE,
    agent_id uuid NOT NULL REFERENCES agents(id),
    peer text NOT NULL,
    lead_name text CHECK (lead_name IS NULL OR char_length(lead_name) <= 80),
    lead_note text CHECK (lead_note IS NULL OR char_length(lead_note) <= 300),
    timezone text NOT NULL DEFAULT 'America/New_York',
    assigned_lease_id uuid REFERENCES ownline_leases(id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN (
      'PENDING', 'ICEBREAK_QUEUED', 'WAITING_REPLY', 'ENGAGED',
      'HANDOFF', 'CONVERTED', 'OPT_OUT', 'EXHAUSTED', 'FAILED'
    )),
    touch_count integer NOT NULL DEFAULT 0 CHECK (touch_count >= 0),
    last_touch_at timestamptz,
    next_touch_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (campaign_id, peer)
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_leads_schedule_idx
    ON duplex_autopilot_leads(campaign_id, status, next_touch_at NULLS FIRST)
    WHERE status IN ('PENDING', 'WAITING_REPLY');
  CREATE INDEX IF NOT EXISTS duplex_autopilot_leads_peer_idx
    ON duplex_autopilot_leads(agent_id, peer);

  -- 6. Per-conversation AI FSM state, structured memory, anti-fingerprint shingles, and human-takeover lock.
  CREATE TABLE IF NOT EXISTS duplex_autopilot_threads (
    lease_id uuid NOT NULL REFERENCES ownline_leases(id) ON DELETE CASCADE,
    peer text NOT NULL,
    agent_id uuid NOT NULL REFERENCES agents(id),
    playbook_id uuid REFERENCES duplex_autopilot_playbooks(id) ON DELETE SET NULL,
    campaign_id uuid REFERENCES duplex_autopilot_campaigns(id) ON DELETE SET NULL,
    lead_id uuid REFERENCES duplex_autopilot_leads(id) ON DELETE SET NULL,
    stage text NOT NULL DEFAULT 'NEW' CHECK (stage IN (
      'NEW', 'ICEBREAK', 'FOLLOWUP_1', 'FOLLOWUP_2',
      'ENGAGED', 'PITCH', 'CLOSING', 'CONVERTED', 'HANDOFF', 'OPT_OUT', 'EXHAUSTED'
    )),
    intent_score integer NOT NULL DEFAULT 0 CHECK (intent_score BETWEEN 0 AND 100),
    extracted_facts jsonb NOT NULL DEFAULT '{}'::jsonb,
    delivered_cta text,
    ai_turns integer NOT NULL DEFAULT 0 CHECK (ai_turns >= 0),
    human_takeover boolean NOT NULL DEFAULT false,
    human_takeover_at timestamptz,
    handoff_reason text,
    last_ai_reason_zh text,
    last_reply_zh text,
    last_inbound_at timestamptz,
    last_ai_sent_at timestamptz,
    recent_sent_shingles jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (lease_id, peer)
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_threads_agent_idx
    ON duplex_autopilot_threads(agent_id, stage, intent_score DESC, updated_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_autopilot_threads_handoff_idx
    ON duplex_autopilot_threads(agent_id, updated_at DESC)
    WHERE stage = 'HANDOFF' OR human_takeover = true;

  -- 7. Durable cloud execution queue (debounced inbound replies + proactive touches).
  CREATE TABLE IF NOT EXISTS duplex_autopilot_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id) ON DELETE CASCADE,
    peer text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('INBOUND_REPLY', 'PROACTIVE_ICEBREAK', 'PROACTIVE_FOLLOWUP')),
    playbook_id uuid REFERENCES duplex_autopilot_playbooks(id) ON DELETE SET NULL,
    campaign_id uuid REFERENCES duplex_autopilot_campaigns(id) ON DELETE SET NULL,
    lead_id uuid REFERENCES duplex_autopilot_leads(id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CLAIMED', 'DONE', 'SKIPPED', 'FAILED')),
    run_after timestamptz NOT NULL DEFAULT now(),
    claim_token uuid,
    claimed_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  -- Partial unique index guarantees clean debouncing: burst inbound texts slide run_after instead of duplicating tasks.
  CREATE UNIQUE INDEX IF NOT EXISTS duplex_autopilot_tasks_active_dedupe_idx
    ON duplex_autopilot_tasks(lease_id, peer, kind)
    WHERE status IN ('PENDING', 'CLAIMED');
  CREATE INDEX IF NOT EXISTS duplex_autopilot_tasks_due_idx
    ON duplex_autopilot_tasks(run_after, id)
    WHERE status = 'PENDING';
  CREATE INDEX IF NOT EXISTS duplex_autopilot_tasks_claimed_idx
    ON duplex_autopilot_tasks(claimed_at)
    WHERE status = 'CLAIMED';

  -- 8. Team-wide Global DNC Suppression List (L6): an opt-out on 1 line blocks all lines in the team.
  CREATE TABLE IF NOT EXISTS duplex_dnc_numbers (
    agent_id uuid NOT NULL REFERENCES agents(id),
    peer text NOT NULL,
    reason text NOT NULL DEFAULT 'STOP',
    source_lease_id uuid REFERENCES ownline_leases(id) ON DELETE SET NULL,
    source_text text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, peer)
  );
  CREATE INDEX IF NOT EXISTS duplex_dnc_numbers_created_idx
    ON duplex_dnc_numbers(agent_id, created_at DESC);

  -- 9. Audit log + Token & AI budget ledger.
  CREATE TABLE IF NOT EXISTS duplex_autopilot_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id),
    lease_id uuid REFERENCES ownline_leases(id) ON DELETE SET NULL,
    peer text,
    event_type text NOT NULL,
    stage_before text,
    stage_after text,
    intent_score integer,
    model_used text,
    prompt_tokens integer NOT NULL DEFAULT 0,
    completion_tokens integer NOT NULL DEFAULT 0,
    decision_summary_zh text,
    reply_preview text,
    risk_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_autopilot_audit_agent_day_idx
    ON duplex_autopilot_audit_logs(agent_id, created_at DESC);

  -- 10. Runtime DB role grants.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      duplex_autopilot_playbooks,
      duplex_autopilot_line_configs,
      duplex_autopilot_campaigns,
      duplex_autopilot_leads,
      duplex_autopilot_threads,
      duplex_autopilot_tasks,
      duplex_dnc_numbers,
      duplex_autopilot_audit_logs
    TO duplex_app;
  END IF;
END $duplex$;
