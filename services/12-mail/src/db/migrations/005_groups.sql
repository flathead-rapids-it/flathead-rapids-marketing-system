-- Migration 005: static groups, their members, and saved segments (data model v3, 3.10 and 5.1).
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- A group is a hand-made list of SUBJECTS (people). A segment is a saved rule. Both say whose address gets the mail (deliver_to).

CREATE TABLE IF NOT EXISTS mail_groups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  description TEXT,
  deliver_to  TEXT NOT NULL DEFAULT 'contacts' CHECK (deliver_to IN ('contacts', 'subjects', 'both')),
  archived    BOOLEAN NOT NULL DEFAULT false,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mail_group_members (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id  UUID NOT NULL,
  person_id UUID NOT NULL,
  added_by  TEXT,
  added_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, person_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_group_members_group ON mail_group_members (group_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_group_members_person ON mail_group_members (person_id);

-- rule: the validated segment rule (src/lib/audience.ts, parseRule). It never holds as_of: that is chosen at preview or send time.
CREATE TABLE IF NOT EXISTS mail_segments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  description TEXT,
  deliver_to  TEXT NOT NULL DEFAULT 'contacts' CHECK (deliver_to IN ('contacts', 'subjects', 'both')),
  rule        JSONB NOT NULL DEFAULT '{}',
  archived    BOOLEAN NOT NULL DEFAULT false,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
