-- Migration 013: the two ledgers that make scans safe to crash and cheap to audit, and the kill switch.
-- Written for Aurora DSQL (no foreign keys, ASYNC indexes). Safe to run twice.

-- Every Rekognition vector we created, written right after IndexFaces returns and BEFORE any search or detection row.
-- This is the only way to find (and delete) vectors of a scan that died halfway: the IAM role may not ListFaces.
-- state: indexed | deleted. attempt: the face_scans.attempts value of the claim that made it.
CREATE TABLE IF NOT EXISTS face_vectors (
  rek_face_id  TEXT PRIMARY KEY,
  asset_id     UUID NOT NULL,
  attempt      INTEGER NOT NULL DEFAULT 1,
  state        TEXT NOT NULL DEFAULT 'indexed',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ
);

-- Append-only money ledger: one row per reserve or settle, never updated or deleted (the database role has no UPDATE
-- or DELETE here). usd is signed: a reserve is the worst case, a settle is (actual - reserved), usually negative.
-- The month's spend is SUM(usd) for that month. month is 'YYYY-MM' (UTC). tag marks test spend ('test-round1').
CREATE TABLE IF NOT EXISTS face_spend (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  month     TEXT NOT NULL,
  asset_id  UUID,
  kind      TEXT NOT NULL,
  usd       NUMERIC(12, 6) NOT NULL,
  calls     INTEGER NOT NULL DEFAULT 0,
  tag       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Small switches the sweep and the scan read on every run: scan_enabled ('true' | 'false'), spend_lock (any value,
-- bumped by every reservation so two reservations cannot both pass the cap check at once).
CREATE TABLE IF NOT EXISTS face_flags (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_face_vectors_asset ON face_vectors (asset_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_spend_month ON face_spend (month);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_scans_status ON face_scans (status, claimed_at);
