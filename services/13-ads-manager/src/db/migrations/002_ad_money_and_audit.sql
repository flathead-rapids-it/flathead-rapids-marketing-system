-- Migration 002 (ads manager): the money ledger, the switches, and the audit log.
-- Written for Aurora DSQL (no foreign keys, ASYNC indexes). Safe to run twice.

-- Append-only money ledger (the database role has no UPDATE or DELETE). cents is signed: a reserve is the worst
-- case for a flight chunk, a settle is (actual - reserved), an import is what the platform reports.
-- The month's spend is SUM(cents) for that month. month is 'YYYY-MM' (UTC). kind: reserve | settle | import.
-- tag marks test spend ('sandbox'). Copy of face_spend, in cents.
CREATE TABLE IF NOT EXISTS ad_spend (
  id          UUID PRIMARY KEY,
  month       TEXT NOT NULL,
  plan_id     UUID,
  account_id  UUID,
  kind        TEXT NOT NULL,
  cents       BIGINT NOT NULL,
  tag         TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Small switches read before EVERY platform call. Keys (the code owns the list):
--   ads_enabled (global kill), live_allowed (may anything go ACTIVE), enabled:<platform> (per platform),
--   spend_lock (bumped by each reservation so two cannot both pass the cap check),
--   monthly_cap_cents (the global monthly cap, review 4.7), test_run (sandbox run in progress, review 4.8).
-- Every write to this table also writes an ad_audit row (review 4.7).
CREATE TABLE IF NOT EXISTS ad_flags (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT
);

-- Append-only audit log. A platform call writes a 'started' row BEFORE the call and a 'finished' row AFTER it
-- (the role cannot UPDATE, so one row can never carry both, review 4.6). phase: started | finished | note.
-- call_id ties the two rows of one call together. result: ok | error | unknown (finished rows only).
-- actor_type: user | system | owner_cli. A flag write is one row with action 'flag_set' and the old and new value in detail.
CREATE TABLE IF NOT EXISTS ad_audit (
  id         UUID PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor      TEXT NOT NULL,
  actor_type TEXT NOT NULL DEFAULT 'system',
  action     TEXT NOT NULL,
  phase      TEXT NOT NULL DEFAULT 'note',
  call_id    UUID,
  plan_id    UUID,
  platform   TEXT,
  detail     JSONB NOT NULL DEFAULT '{}',
  result     TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ad_spend_month ON ad_spend (month);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_spend_plan ON ad_spend (plan_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_audit_plan ON ad_audit (plan_id, at);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_audit_call ON ad_audit (call_id);

-- Everything starts OFF. A missing key also reads as off (the code treats anything but 'true' as off).
INSERT INTO ad_flags (key, value, updated_by) VALUES ('ads_enabled', 'false', 'migration 002') ON CONFLICT (key) DO NOTHING;
INSERT INTO ad_flags (key, value, updated_by) VALUES ('live_allowed', 'false', 'migration 002') ON CONFLICT (key) DO NOTHING;
INSERT INTO ad_flags (key, value, updated_by) VALUES ('monthly_cap_cents', '0', 'migration 002') ON CONFLICT (key) DO NOTHING;
