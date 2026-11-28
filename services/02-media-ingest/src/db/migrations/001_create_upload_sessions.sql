-- Migration 001: Create upload_sessions and uploaded_files tables
-- Written for Aurora DSQL: every index is CREATE INDEX ASYNC, no partial indexes.
-- Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS upload_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID,                        -- Entra object ID (oid); NULL for anonymous uploads
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'complete', 'expired')),
  source          TEXT NOT NULL CHECK (source IN ('web', 'email', 'sms')),
  metadata        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at    TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours'
);

CREATE TABLE IF NOT EXISTS uploaded_files (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      UUID NOT NULL REFERENCES upload_sessions(id) ON DELETE CASCADE,
  original_name   TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  size_bytes      BIGINT NOT NULL,
  storage_key     TEXT NOT NULL,              -- S3 key in quarantine bucket
  tus_upload_id   TEXT,                       -- TUS resumable upload ID
  status          TEXT NOT NULL DEFAULT 'uploading'
                    CHECK (status IN ('uploading', 'complete', 'failed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at    TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_upload_sessions_user_id ON upload_sessions(user_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_upload_sessions_status ON upload_sessions(status);
CREATE INDEX ASYNC IF NOT EXISTS idx_uploaded_files_session_id ON uploaded_files(session_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_uploaded_files_status ON uploaded_files(status);
CREATE INDEX ASYNC IF NOT EXISTS idx_uploaded_files_storage_key ON uploaded_files(storage_key);
