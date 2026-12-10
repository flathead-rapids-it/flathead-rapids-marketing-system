-- Migration 006: face IDs for Library photos. No names are stored, only an anonymous ID per distinct face.
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, every index is CREATE INDEX ASYNC.
-- Links are checked by the service, not the database. One DDL statement per transaction, safe to run twice.

-- One row per distinct face (our own UUID). thumb_key is a small crop in the library bucket under faces/.
CREATE TABLE IF NOT EXISTS faces (
  face_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thumb_key   TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per place a face was seen: which photo, where in it, and the matching Rekognition face.
-- bbox is Rekognition's box as fractions of the upright photo: {"left":..,"top":..,"width":..,"height":..}.
CREATE TABLE IF NOT EXISTS face_detections (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  face_id      UUID NOT NULL,
  asset_id     UUID NOT NULL,
  rek_face_id  TEXT NOT NULL,
  bbox         JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per photo that was scanned, so a photo is scanned once (also what stops two runs at once).
-- It stays after a face is deleted, so a deleted face does not come back on the next scan.
CREATE TABLE IF NOT EXISTS face_scans (
  asset_id    UUID PRIMARY KEY,
  face_count  INTEGER NOT NULL DEFAULT 0,
  scanned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_face_detections_face ON face_detections (face_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_detections_asset ON face_detections (asset_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_detections_rek ON face_detections (rek_face_id);
