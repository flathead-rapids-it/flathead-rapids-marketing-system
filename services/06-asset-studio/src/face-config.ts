// Every number that decides how much a face scan can cost, in one place (review N3). A test fails if the worst case
// for one photo goes above WORST_CASE_PHOTO_LIMIT_USD.

/** How alike two faces must be (0-100) to count as one person. High on purpose: a wrong merge puts two children under one ID. */
export const MATCH_THRESHOLD = 95;
/** Matches from here up to MATCH_THRESHOLD are only suggestions (a person decides). SearchFaces asks for this, one call, no extra cost. */
export const SUGGEST_THRESHOLD = 80;
/** Rekognition price per IndexFaces or SearchFaces call, USD (Group 1, first million a month). https://aws.amazon.com/rekognition/pricing/ */
export const COST_PER_CALL_USD = 0.001;
/** IndexFaces MaxFaces for a photo. */
export const MAX_FACES_PER_PHOTO = 50;
/** One IndexFaces plus one SearchFaces per face. This is what one photo reserves before any call. */
export const WORST_CASE_PHOTO_CALLS = 1 + MAX_FACES_PER_PHOTO;
export const WORST_CASE_PHOTO_USD = WORST_CASE_PHOTO_CALLS * COST_PER_CALL_USD;
export const WORST_CASE_PHOTO_LIMIT_USD = 0.06;

/** A scan that holds the lease longer than this is taken to be dead. The queue Lambda times out at 300 s. */
export const LEASE_MINUTES = 10;
/**
 * A video scan can run until its Lambda is killed (15 min), so its lease must be longer than that: 20 min (review M-A). With 10 min a second
 * claimer (the sweep, the event) took over a live scan and deleted what it was adding.
 */
export const VIDEO_LEASE_MINUTES = 20;
/** Claims per photo, failures included. After this a failed photo is left alone (staff can reset it). */
export const MAX_ATTEMPTS = 3;
/** Monthly cap for ALL face scans (live, sweep, backfill), USD. Override with FACE_MONTHLY_CAP_USD. */
export const DEFAULT_MONTHLY_CAP_USD = 20;
/** The API Lambda is cut at 29 s. An inline scan stops starting new work after this many ms. */
export const INLINE_DEADLINE_MS = 20_000;
/** Photos the sweep queues per run. */
export const SWEEP_LIMIT = 200;
/**
 * The sweep only picks up photos and videos ADDED in the last this many days that have no scan (a lost event). The older Library is
 * never swept: scanning it is the owner-approved backfill (round 4), with a printed cost, not a side effect of the nightly job.
 */
export const SWEEP_WINDOW_DAYS = 3;

export const monthlyCapUsd = (env: Record<string, string | undefined> = process.env): number => {
  const n = Number(env.FACE_MONTHLY_CAP_USD);
  return Number.isFinite(n) && n >= 0 && env.FACE_MONTHLY_CAP_USD !== undefined && env.FACE_MONTHLY_CAP_USD !== '' ? n : DEFAULT_MONTHLY_CAP_USD;
};

// ---- Video (round 3) ----
/** One still frame every this many seconds. */
export const FRAME_EVERY_S = 3;
/** At most this many frames per video. A longer video gets a longer gap (duration / 100): it is sampled, never complete. */
export const MAX_FRAMES_PER_VIDEO = 100;
/** IndexFaces MaxFaces for a frame (largest faces first). Sidelines of a crowd are not the aim. */
export const MAX_FACES_PER_FRAME = 10;
/** Vectors kept for one person in one video: the best three frames. The rest are deleted from Rekognition. */
export const KEEP_VECTORS_PER_GROUP = 3;
/** One IndexFaces per frame plus one SearchFaces per face. This is what one video reserves before any call. */
export const WORST_CASE_VIDEO_CALLS = MAX_FRAMES_PER_VIDEO * (1 + MAX_FACES_PER_FRAME);
export const WORST_CASE_VIDEO_USD = WORST_CASE_VIDEO_CALLS * COST_PER_CALL_USD;
export const WORST_CASE_VIDEO_LIMIT_USD = 1.2;
/** The video Lambda times out at 900 s; stop starting frames after this many ms (10 min, so there is time to clean up) and leave the video queued. */
export const VIDEO_DEADLINE_MS = 600_000;
/** The ffmpeg frame step gets its own, shorter limit, so a slow decode cannot eat the whole scan (review m-A). */
export const FRAME_FFMPEG_MS = 480_000;
/** Faces skip a video bigger than this (the playback copy limit is 1.5 GB): decoding it would not fit the time. */
export const MAX_FACE_VIDEO_BYTES = 1_000_000_000;
