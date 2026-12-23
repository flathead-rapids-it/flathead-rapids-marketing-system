-- Migration 016: video frames (round 3). A video is scanned by taking a still frame every few seconds and running the same
-- face scan on each frame; then each person in the video is kept as ONE detection row (best frame, first and last time seen).
-- Written for Aurora DSQL: plain nullable columns, one ADD COLUMN per ALTER. Safe to run twice.

-- media_type NULL = photo. frame_ms: the time in the video of the best frame of this detection. first_ms and last_ms: when this
-- face group is first and last seen in the video. frames_seen: in how many sampled frames. sharpness: Rekognition's Quality.Sharpness.
-- rek_extra: up to 2 more kept vectors of the same person in this video (JSON array of Rekognition face ids), so erase can delete them.
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS media_type TEXT;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS frame_ms INTEGER;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS first_ms INTEGER;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS last_ms INTEGER;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS frames_seen INTEGER;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS sharpness REAL;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS rek_extra JSONB;

-- A scan row of a video says how many frames were looked at ("Sampled", never "complete").
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS media_type TEXT;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS frames INTEGER;
