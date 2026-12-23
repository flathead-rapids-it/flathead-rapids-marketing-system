-- Migration 003: the portal's Feedback box (Send feedback on every page, Settings > Feedback for admins).
-- Written for Aurora DSQL: no foreign keys, every index is CREATE INDEX ASYNC, no partial indexes. Additive: two new tables,
-- nothing existing is touched.
-- Both tables only grow (the identity database role gets SELECT and INSERT only). The status of an entry is the status of its
-- newest feedback_actions row; no action means 'new'.
-- Holds a person's id, name, email and roles from their verified sign-in, the text they typed, and a capped, cleaned context
-- (pages, device, recent errors). Never a token, header, cookie, password, typed field value or caption text.

CREATE TABLE IF NOT EXISTS feedback_entries (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_oid    TEXT NOT NULL,                  -- Entra object id, from the verified sign-in
  user_name   TEXT,
  user_email  TEXT,
  user_roles  JSONB NOT NULL DEFAULT '[]',
  message     TEXT NOT NULL,                  -- what the person wrote, at most 2000 characters
  mood        TEXT,                           -- 'bad', 'ok', 'good' or null
  contact_ok  BOOLEAN NOT NULL DEFAULT FALSE, -- the person said "you may contact me"
  page_url    TEXT,                           -- path and query, no sign-in values, no hash
  route       TEXT,
  context     JSONB NOT NULL DEFAULT '{}'     -- cleaned and capped by the server (services/01-identity/src/feedback.ts)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_feedback_entries_created_at ON feedback_entries(created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_feedback_entries_user ON feedback_entries(user_oid, created_at);

CREATE TABLE IF NOT EXISTS feedback_actions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id  UUID NOT NULL,                 -- feedback_entries.id (no foreign key on DSQL)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_type   TEXT NOT NULL,                 -- 'user' (an admin on the website) or 'agent'
  actor_oid    TEXT,
  actor_name   TEXT,
  status       TEXT NOT NULL,                 -- new, triaged, actioned, wont_do, duplicate
  action_taken TEXT,                          -- what was done, at most 2000 characters
  link         TEXT                           -- for example a pull request URL (http or https only)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_feedback_actions_feedback ON feedback_actions(feedback_id, created_at);
