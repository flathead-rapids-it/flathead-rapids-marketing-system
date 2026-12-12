-- Migration 002: record of every role change made on the portal's Settings > Users and roles screen.
-- Written for Aurora DSQL: no foreign keys, every index is CREATE INDEX ASYNC, no partial indexes.
-- Append-only (the identity database role gets SELECT and INSERT only). No row means nobody changed a role here yet,
-- so this migration changes nothing live. Roles themselves live in Microsoft Entra, not in this database.
-- Holds oids, display names and the user principal name, never a token or secret.

CREATE TABLE IF NOT EXISTS role_audit (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_oid     TEXT NOT NULL,                  -- the admin who asked (Entra oid)
  actor_name    TEXT,
  action        TEXT NOT NULL,                  -- 'set' (add or change) or 'remove'
  target_id     TEXT NOT NULL,                  -- the person whose role changed (Entra object id)
  target_name   TEXT,
  target_upn    TEXT,
  role          TEXT,                           -- the role asked for (null on remove)
  previous_role TEXT,                           -- what the person held before, if known
  outcome       TEXT NOT NULL,                  -- 'requested' (written before Entra is called), then 'done' or 'failed'
  detail        TEXT,                           -- short reason for 'failed'
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_role_audit_created_at ON role_audit(created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_role_audit_actor ON role_audit(actor_oid);
