// Gives face IDs to the OLD Library: photos (and, when switched on, videos) that were never scanned. Pure of AWS setup so it can be tested:
// the caller passes the database and the functions that scan one photo or one video (services/06-asset-studio faces.ts and face-video.ts).
//
// Rules (design v2, section 7; owner decisions of round 4):
//  - Dry run is the default. It counts and prices; it calls nothing and writes nothing.
//  - A real run (apply) is refused unless the owner recorded the decision 'accept' in face_flags (owner_decision).
//  - A real run needs --budget (USD, this run only). It also stops at the monthly cap, which every scan checks itself (one ledger for all).
//  - Resumable: a photo with a face_scans row is never scanned again, so running again continues where the last run stopped.
//  - Skips hidden duplicates and anything not active. Rate limited (assets a second). Stops after a few failures in a row.
//  - A run's spend is read back from the spend ledger by the run's tag, never guessed.

/** Rekognition price per call (IndexFaces or SearchFaces), USD. https://aws.amazon.com/rekognition/pricing/ */
export const COST_PER_CALL = 0.001;
/** One photo: the most it can reserve (1 IndexFaces + 50 SearchFaces). */
export const PHOTO_WORST_USD = 51 * COST_PER_CALL;
/** One video: 100 frames, each 1 IndexFaces + 10 SearchFaces. */
export const VIDEO_WORST_USD = 100 * 11 * COST_PER_CALL;
/** Planning numbers for the cost sheet. Replace them with the pilot's real numbers. */
export const FACES_PER_PHOTO = [2, 4.5, 8];
/** A typical club clip: 30 s = 11 frames, 2 faces a frame. */
export const VIDEO_TYPICAL_CALLS = 11 * (1 + 2);
export const DEFAULT_RATE = 1;
export const MAX_FAILURES_IN_ROW = 5;
export const DECISION_FLAG = 'owner_decision';
export const DECISIONS = ['accept', 'optout'];

const NIL = '00000000-0000-0000-0000-000000000000';
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);
const usd = (n) => `$${n.toFixed(2)}`;

/** The owner's recorded decision on AWS using face images to improve Rekognition: { ok, decision, by, at }. Only 'accept' opens the gate. */
export async function decisionStatus(db) {
  const { rows } = await db.query("SELECT value, updated_by, updated_at FROM face_flags WHERE key = $1", [DECISION_FLAG]);
  const r = rows[0];
  return { ok: r?.value === 'accept', decision: r?.value ?? null, by: r?.updated_by ?? null, at: r?.updated_at ?? null };
}

/** The owner records the decision ('accept' = chose not to opt out; 'optout' = will opt out, gate stays closed). Writes one flag row with the name and the date. */
export async function recordDecision(db, decision, by) {
  if (!DECISIONS.includes(decision)) throw new Error(`The decision must be one of: ${DECISIONS.join(', ')}.`);
  if (typeof by !== 'string' || !by.trim()) throw new Error('A decision needs the name of the person who made it.');
  await db.query(
    `INSERT INTO face_flags (key, value, updated_at, updated_by) VALUES ($1, $2, NOW(), $3)
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = $3`,
    [DECISION_FLAG, decision, by.trim()]
  );
}

const flag = async (db, key) => (await db.query('SELECT value FROM face_flags WHERE key = $1', [key])).rows[0]?.value;

/** What is eligible, by kind. Read only. A hidden duplicate is never eligible. */
export async function counts(db) {
  const { rows } = await db.query(
    `SELECT m.media_type AS kind,
            COUNT(*) AS active,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden') THEN 1 ELSE 0 END) AS hidden_dups,
            SUM(CASE WHEN s.asset_id IS NULL AND NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden') THEN 1 ELSE 0 END) AS todo,
            SUM(CASE WHEN s.status IS NULL AND s.asset_id IS NOT NULL OR s.status = 'scanned' THEN 1 ELSE 0 END) AS scanned,
            SUM(CASE WHEN s.status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN s.status IN ('queued', 'budget_paused', 'scanning') THEN 1 ELSE 0 END) AS waiting,
            SUM(CASE WHEN s.status = 'skipped' THEN 1 ELSE 0 END) AS skipped
       FROM media_assets m LEFT JOIN face_scans s ON s.asset_id = m.id
      WHERE m.status = 'active' AND m.media_type IN ('photo', 'video')
      GROUP BY m.media_type`
  );
  const out = { photo: zero(), video: zero() };
  for (const r of rows) out[r.kind] = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'kind').map(([k, v]) => [k, Number(v ?? 0)]));
  return out;
}
const zero = () => ({ active: 0, hidden_dups: 0, todo: 0, scanned: 0, failed: 0, waiting: 0, skipped: 0 });

/** Spend of the month so far, and the cap, from the ledger. */
export async function monthPosition(db, cap, month = monthOf()) {
  const { rows } = await db.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM face_spend WHERE month = $1', [month]);
  const spent = Number(rows[0].usd);
  return { month, spent, cap, headroom: Math.max(0, cap - spent) };
}

/**
 * The cost sheet. Photos at 2, 4.5 and 8 faces a photo; videos typical and worst case. Nothing is called.
 * `media`: 'photos', 'videos' or 'both'.
 */
export async function dryRun({ db, media = 'photos', monthlyCap = 20, log }) {
  const c = await counts(db);
  const gate = await decisionStatus(db);
  const pos = await monthPosition(db, monthlyCap);
  const photos = media === 'videos' ? 0 : c.photo.todo;
  const videos = media === 'photos' ? 0 : c.video.todo;
  const photoUsd = FACES_PER_PHOTO.map((f) => ({ faces: f, usd: photos * (1 + f) * COST_PER_CALL }));
  const videoTypical = videos * VIDEO_TYPICAL_CALLS * COST_PER_CALL;
  const videoWorst = videos * VIDEO_WORST_USD;
  const sheet = { counts: c, photos, videos, photoUsd, videoTypical, videoWorst, month: pos, gate, videoSwitch: (await flag(db, 'video_enabled')) === 'true', scanSwitch: (await flag(db, 'scan_enabled')) !== 'false' };
  const L = [];
  L.push('BACKFILL COST SHEET (dry run: nothing was scanned, nothing was written)');
  L.push(`Photos: ${c.photo.active} active, ${c.photo.scanned} scanned, ${c.photo.hidden_dups} hidden duplicates (never scanned), ${c.photo.failed} failed, ${c.photo.waiting} waiting, ${c.photo.skipped} skipped, ${c.photo.todo} to scan.`);
  L.push(`Videos: ${c.video.active} active, ${c.video.scanned} scanned, ${c.video.hidden_dups} hidden duplicates, ${c.video.failed} failed, ${c.video.waiting} waiting, ${c.video.skipped} skipped, ${c.video.todo} to scan.`);
  if (media !== 'videos') for (const p of photoUsd) L.push(`  ${photos} photos at ${p.faces} faces each: about ${usd(p.usd)} (${Math.round(p.usd / COST_PER_CALL)} calls)`);
  if (media !== 'videos') L.push(`  worst case per photo ${usd(PHOTO_WORST_USD)} (50 faces)`);
  if (media !== 'photos') L.push(`  ${videos} videos: about ${usd(videoTypical)} for 30 s clips, at most ${usd(videoWorst)} (100 frames, 10 faces each)`);
  L.push(`This month so far ${usd(pos.spent)} of the ${usd(pos.cap)} monthly cap (${usd(pos.headroom)} left). Every scan checks the cap itself, so a run stops there whatever --budget says.`);
  L.push(`Gates: owner decision recorded: ${gate.ok ? `accept (${gate.by ?? 'unknown'}, ${gate.at ? new Date(gate.at).toISOString().slice(0, 10) : 'no date'})` : (gate.decision ? `NO, recorded \"${gate.decision}\" (a real run is refused)` : 'NO (a real run is refused)')}; scanning switch: ${sheet.scanSwitch ? 'on' : 'OFF'}; video switch: ${sheet.videoSwitch ? 'on' : 'off'}.`);
  L.push('Planning numbers (faces per photo, clip length) are guesses. Run a pilot (--max 20, then the same for videos) and compare before the full run.');
  (log ?? (() => {}))(L.join('\n'));
  return sheet;
}

/** Counts for a status line: how far the Library is, and what the backfill spent. Read only. */
export async function status({ db, monthlyCap = 20, tag, log }) {
  const c = await counts(db);
  const pos = await monthPosition(db, monthlyCap);
  let run = null;
  if (tag) run = Number((await db.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM face_spend WHERE tag = $1', [tag])).rows[0].usd);
  const total = c.photo.active - c.photo.hidden_dups;
  const L = [
    `Photos scanned ${c.photo.scanned} of ${total} (${total ? Math.round((100 * c.photo.scanned) / total) : 100}%), ${c.photo.todo} to do, ${c.photo.failed} failed, ${c.photo.waiting} waiting.`,
    `Videos scanned ${c.video.scanned} of ${c.video.active - c.video.hidden_dups}, ${c.video.todo} to do, ${c.video.failed} failed, ${c.video.waiting} waiting.`,
    `Month ${pos.month}: ${usd(pos.spent)} of ${usd(pos.cap)}.${run === null ? '' : ` This run: ${usd(run)}.`}`,
  ];
  (log ?? (() => {}))(L.join('\n'));
  return { counts: c, month: pos, run };
}

/** Next unscanned assets after `afterId`, oldest id first (keyset paging). Hidden duplicates and non-active are never returned. */
export async function nextBatch(db, kind, afterId, size) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key FROM media_assets m
       LEFT JOIN face_scans s ON s.asset_id = m.id
      WHERE m.media_type = $1 AND m.status = 'active' AND s.asset_id IS NULL AND m.id > $2
        AND NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden')
      ORDER BY m.id LIMIT $3`,
    [kind, afterId, size]
  );
  return rows;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A real run. Throws (before touching anything) when a gate is closed. Returns a summary.
 * `scan(asset, { tag })` scans a photo, `scanVideo(asset, { tag })` a video; both return { status, faces, created, calls, reason }.
 */
export async function backfill({ db, scan, scanVideo, media = 'photos', max = Infinity, budget, rate = DEFAULT_RATE, monthlyCap = 20, tag = `backfill-${Date.now()}`, batchSize = 10, now = () => Date.now(), wait = sleep, log = () => {} }) {
  if (!(budget > 0)) throw new Error('A real run needs --budget <USD> (the most this run may spend).');
  if (!(max >= 1)) throw new Error('--max must be 1 or more.');
  if (!(rate > 0)) throw new Error('--rate must be above 0 (assets a second).');
  const gate = await decisionStatus(db);
  if (!gate.ok) throw new Error('Refused: the owner has not recorded the decision \'accept\'. Record it with --record-decision accept --by NAME (see docs/faces-backfill.md). Nothing was scanned.');
  if ((await flag(db, 'scan_enabled')) === 'false') throw new Error('Refused: face scanning is switched off (face_flags scan_enabled).');
  if (media !== 'photos' && (await flag(db, 'video_enabled')) !== 'true') throw new Error('Refused: videos are switched off (face_flags video_enabled). Turn them on, or run with --media photos.');
  const pos = await monthPosition(db, monthlyCap);
  const cap = Math.min(budget, pos.headroom);
  if (cap < PHOTO_WORST_USD) throw new Error(`Refused: only ${usd(pos.headroom)} is left under the monthly cap of ${usd(monthlyCap)}.`);

  const out = { tag, looked: 0, scanned: 0, skipped: 0, failed: 0, faces: 0, created: 0, calls: 0, spent: 0, stopped: null };
  const spentNow = async () => Number((await db.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM face_spend WHERE tag = $1', [tag])).rows[0].usd);
  const gap = 1000 / rate;
  let inRow = 0;
  for (const kind of media === 'both' ? ['photo', 'video'] : [media === 'videos' ? 'video' : 'photo']) {
    const worst = kind === 'video' ? VIDEO_WORST_USD : PHOTO_WORST_USD;
    let after = NIL;
    for (;;) {
      const rows = await nextBatch(db, kind, after, Math.min(batchSize, max - out.looked));
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        out.spent = await spentNow();
        // Stop BEFORE a scan that could pass the budget: each scan reserves its worst case first.
        if (out.spent + worst > cap) { out.stopped = `the run budget of ${usd(budget)} is reached (${usd(out.spent)} spent)`; return out; }
        const t0 = now();
        out.looked += 1;
        try {
          const r = await (kind === 'video' ? scanVideo : scan)({ id: row.id, storage_key: row.storage_key }, { tag });
          out.calls += r.calls ?? 0;
          if (r.status === 'budget_paused') { out.stopped = 'the monthly cap is reached'; out.spent = await spentNow(); return out; }
          if (r.reason === 'disabled' || r.reason === 'video_off') { out.stopped = r.reason === 'disabled' ? 'face scanning was switched off' : 'videos were switched off'; return out; }
          if (r.status === 'scanned') { out.scanned += 1; out.faces += r.faces; out.created += r.created; } else out.skipped += 1;
          inRow = 0;
          log(`ok    ${kind} ${row.id}: ${r.status}${r.status === 'scanned' ? `, ${r.faces} faces, ${r.created} new` : r.reason ? ` (${r.reason})` : ''}`);
        } catch (err) {
          out.failed += 1;
          inRow += 1;
          log(`FAIL  ${kind} ${row.id}: ${err?.name ?? 'Error'}`); // the name only: an SDK message can carry request data
          if (inRow >= MAX_FAILURES_IN_ROW) { out.stopped = `${MAX_FAILURES_IN_ROW} failures in a row (stopped, nothing more is spent)`; out.spent = await spentNow(); return out; }
        }
        if (out.looked >= max) { out.stopped = null; out.spent = await spentNow(); return out; }
        const used = now() - t0;
        if (used < gap) await wait(gap - used);
      }
    }
  }
  out.spent = await spentNow();
  return out;
}

/**
 * Undo a backfill (or any scan) since a time: take the faces out of the photos scanned since `since`, and let them be scanned again later.
 * Dry run lists what would go. Refuses when a staff-named group would be touched (their work), unless `includeNamed`.
 * `remove(assetId)` removes one asset's faces (Rekognition, rows, crops); the caller wires removeAssetFaces.
 */
export async function undoSince({ db, since, remove, apply = false, includeNamed = false, log = () => {} }) {
  if (Number.isNaN(Date.parse(since))) throw new Error('--since must be a date and time, for example 2026-12-24T10:00:00Z');
  const { rows: assets } = await db.query("SELECT asset_id FROM face_scans WHERE status = 'scanned' AND scanned_at >= $1 ORDER BY scanned_at", [since]);
  const ids = assets.map((r) => r.asset_id);
  let named = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const { rows } = await db.query(
      `SELECT COUNT(DISTINCT x.face_id) AS n FROM face_detections x JOIN face_group_person l ON l.face_id = x.face_id AND l.valid_to IS NULL
        WHERE x.asset_id IN (${part.map((_, k) => `$${k + 1}`).join(', ')})`,
      part
    );
    named += Number(rows[0].n);
  }
  const out = { assets: ids.length, named_groups: named, removed: 0 };
  log(`${ids.length} scanned since ${since}; ${named} face group(s) in them are attached to a person.`);
  if (!apply) { log('Dry run: nothing removed. Add --apply.'); return out; }
  if (named && !includeNamed) throw new Error(`Refused: ${named} face group(s) are attached to a person (staff work). Detach them first, or pass --include-named.`);
  for (const id of ids) {
    await remove(id);
    await db.query('DELETE FROM face_scans WHERE asset_id = $1', [id]); // so the photo can be scanned again
    out.removed += 1;
  }
  return out;
}
