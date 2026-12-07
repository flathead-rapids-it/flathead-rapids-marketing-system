-- Migration 003: runtime switches for the upload site, changed by an admin in the Marketing portal.
-- Written for Aurora DSQL: no foreign keys, no partial indexes.
-- No row means "use the Terraform default" (REQUIRE_VERIFIED_CONTACT), so this migration changes nothing live.

CREATE TABLE IF NOT EXISTS upload_settings (
  key             TEXT PRIMARY KEY,             -- 'require_verified_contact'
  value           TEXT NOT NULL,                -- 'true' or 'false'
  updated_by      TEXT,                         -- Entra oid of the admin
  updated_by_name TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only: one row per change. Holds the admin's oid and name, never an email or a code.
CREATE TABLE IF NOT EXISTS upload_settings_audit (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key             TEXT NOT NULL,
  old_value       TEXT,
  new_value       TEXT NOT NULL,
  changed_by      TEXT NOT NULL,
  changed_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
