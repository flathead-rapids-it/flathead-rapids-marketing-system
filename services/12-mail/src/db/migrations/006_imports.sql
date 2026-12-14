-- Migration 006: CSV import (mass email data model v3, section 9). M4.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- An import is: one uploaded file (mail_imports), one row per CSV line (mail_import_rows), and one row per thing the
-- apply step created or filled (mail_import_changes), which is the list the undo step walks.
-- Nothing here is ever deleted by the service role. Retention is a later decision.

CREATE TABLE IF NOT EXISTS mail_imports (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename       TEXT,
  file_sha256    TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'previewed', 'applying', 'applied', 'failed', 'undoing', 'undone')),
  row_count      INT NOT NULL,
  file_notes     JSONB NOT NULL DEFAULT '{}',      -- about the file as a whole, e.g. columns the import does not know
  planned_counts JSONB,                            -- what the plan said when apply started
  applied_counts JSONB NOT NULL DEFAULT '{}',      -- running totals of what apply really created (compare with the preview counts)
  last_error     TEXT,
  lease_until    TIMESTAMPTZ,                      -- one apply or undo call at a time
  uploaded_by    TEXT NOT NULL,
  uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by     TEXT,
  applied_at     TIMESTAMPTZ,
  undone_at      TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_imports_uploaded ON mail_imports (uploaded_at);

CREATE TABLE IF NOT EXISTS mail_import_rows (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL,
  row_no    INT NOT NULL,                          -- 1 = first line after the header
  data      JSONB NOT NULL,                        -- the cleaned row (see src/lib/imports/rows.ts)
  issues    JSONB NOT NULL DEFAULT '{}',           -- { errors: [...], warnings: [...] } found while reading the line
  decision  JSONB,                                 -- a person's answer to "possible duplicate": { action: 'new' } or { action: 'merge', person_id | merge_row }
  person_id UUID,                                  -- the person this row created (lets a stopped apply carry on)
  UNIQUE (import_id, row_no)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_import_rows_import ON mail_import_rows (import_id);

CREATE TABLE IF NOT EXISTS mail_import_changes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id  UUID NOT NULL,
  entity     TEXT NOT NULL CHECK (entity IN ('person', 'person_fill', 'contact_point', 'person_contact_point', 'relationship', 'player_recipient')),
  entity_id  UUID NOT NULL,
  person_id  UUID,
  row_no     INT,
  detail     JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_at  TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_import_changes_import ON mail_import_changes (import_id, entity);
