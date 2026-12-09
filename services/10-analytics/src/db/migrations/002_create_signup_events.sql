-- Migration 002 (services/10-analytics): signups for an objective, as counts and a source tag only.
-- Written for Aurora DSQL: no foreign keys, triggers or functions, every index is CREATE INDEX ASYNC.
-- Each statement is safe to run twice.
-- No personal data: no names, emails or ages. entered_by is an Entra oid (a staff member), not a signup's person.
-- UNIQUE (source, external_ref) makes an import run twice add nothing. A manual row has external_ref NULL, and
-- NULLs are distinct, so manual rows never dedupe against each other. That is intended.

CREATE TABLE IF NOT EXISTS signup_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id  UUID NOT NULL,
  item_id       UUID,                                -- the media item that brought the signups, when known
  kpi_id        UUID,
  source        TEXT NOT NULL,                       -- manual | form | csv | webhook (validated in code)
  quantity      INT NOT NULL DEFAULT 1,
  occurred_on   DATE NOT NULL,
  external_ref  TEXT,
  utm           JSONB,                               -- only utm_source, utm_campaign, utm_content
  entered_by    UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, external_ref)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_signup_events_objective ON signup_events(objective_id, occurred_on);
