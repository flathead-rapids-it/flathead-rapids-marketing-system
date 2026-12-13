// Finds duplicate photos in the existing Library and, only when told to, hides the worse copies.
// Hide only: nothing is deleted, no file is touched, and every hidden copy can be brought back (Undo in the Library, or --revert here).
// Uses the same rules as the live step (services/06-asset-studio/src/dup-cluster.ts and dup.ts), so the backfill and new uploads agree.
// Pure of AWS setup so it can be tested: the caller passes the database and a function that reads one original.
import { createHash, randomUUID } from 'node:crypto';
import { greySignature, isCandidatePair, isNearDuplicate, meanAbsDiff, DUP_HAMMING, DUP_MAX_DIFF, ASPECT_TOLERANCE } from '../../services/06-asset-studio/dist/dup-cluster.js';
import { planHide, applyHide } from '../../services/06-asset-studio/dist/dup.js';

export const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex');

/** Active photos with picker features. `linked` = ids that already have a duplicate row (hidden or brought back): left alone. */
export async function loadPhotos(db) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key, m.size_bytes, m.captured_at, m.created_at, m.content_sha256, f.width, f.height, f.phash
       FROM media_assets m JOIN asset_picker_features f ON f.asset_id = m.id
      WHERE m.media_type = 'photo' AND m.status = 'active' ORDER BY m.id`
  );
  const { rows: links } = await db.query('SELECT asset_id, keeper_id, state FROM asset_dup_links');
  const linked = new Set(links.map((l) => l.asset_id));
  const keepersWithHidden = new Set(links.filter((l) => l.state === 'hidden').map((l) => l.keeper_id));
  const photos = rows
    .filter((r) => !linked.has(r.id))
    .map((r) => ({
      id: r.id,
      storage_key: r.storage_key,
      size_bytes: Number(r.size_bytes),
      captured_at: r.captured_at,
      created_at: r.created_at,
      content_sha256: r.content_sha256 ?? null,
      width: Number(r.width),
      height: Number(r.height),
      phash: String(r.phash),
    }));
  return { photos, total: rows.length, alreadyLinked: linked.size, keepersWithHidden };
}

/**
 * Reads every original once (hash and a small grey copy), groups same-picture photos, and plans who stays.
 * Writes nothing. Returns { clusters, hashesToStore, checked, failed }.
 */
export async function analyze({ photos, keepersWithHidden = new Set(), readOriginal, log = () => {} }) {
  const sig = new Map();
  const sha = new Map();
  const hashesToStore = [];
  const failed = [];
  for (const p of photos) {
    try {
      const data = await readOriginal(p.storage_key);
      const h = p.content_sha256 ?? sha256Of(data);
      if (!p.content_sha256) hashesToStore.push({ id: p.id, sha256: h });
      p.content_sha256 = h;
      sha.set(p.id, h);
      sig.set(p.id, await greySignature(data));
    } catch (err) {
      failed.push({ id: p.id, error: String(err?.message ?? err) });
      log(`FAIL read ${p.id}: ${err?.message ?? err}`);
    }
  }
  const ok = photos.filter((p) => sig.has(p.id));

  // Union-find over: same SHA-256, or near duplicate (hash, shape, pixel check).
  const parent = new Map(ok.map((p) => [p.id, p.id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => parent.set(find(a), find(b));
  const edges = new Map(); // "a|b" -> { diff }
  for (let i = 0; i < ok.length; i++) {
    for (let j = i + 1; j < ok.length; j++) {
      const a = ok[i];
      const b = ok[j];
      if (a.content_sha256 === b.content_sha256) {
        union(a.id, b.id);
        edges.set(`${a.id}|${b.id}`, { diff: 0, exact: true });
        continue;
      }
      if (!isCandidatePair(a, b)) continue;
      const diff = meanAbsDiff(sig.get(a.id), sig.get(b.id));
      if (isNearDuplicate(diff)) {
        union(a.id, b.id);
        edges.set(`${a.id}|${b.id}`, { diff, exact: false });
      }
    }
  }
  const groups = new Map();
  for (const p of ok) {
    const root = find(p.id);
    groups.set(root, [...(groups.get(root) ?? []), p]);
  }
  const clusters = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    // Union-find chains (A~B, B~C). Only copies that match the keeper directly are hidden; the rest stay visible.
    const direct = (k, c) => edges.has(`${k.id}|${c.id}`) || edges.has(`${c.id}|${k.id}`);
    const plan = planHide(members, keepersWithHidden, randomUUID(), '', direct);
    if (!plan) continue;
    const diffToKeeper = (id) => {
      const e = edges.get(`${id}|${plan.keeperId}`) ?? edges.get(`${plan.keeperId}|${id}`);
      return e ? e.diff : null; // null: joined through another copy of the cluster
    };
    clusters.push({
      plan,
      members: members.map((m) => ({ ...m, role: m.id === plan.keeperId ? 'keep' : 'hide', diff: m.id === plan.keeperId ? null : diffToKeeper(m.id) })),
    });
  }
  clusters.sort((a, b) => a.plan.keeperId.localeCompare(b.plan.keeperId));
  return { clusters, hashesToStore, checked: ok.length, failed };
}

export const copiesToHide = (clusters) => clusters.reduce((n, c) => n + c.plan.losers.length, 0);

/** Hard stops before --apply writes anything. Returns a list of reasons; empty = go ahead. */
export function applyProblems({ clusters, confirm, total, allowMany }) {
  const n = copiesToHide(clusters);
  const problems = [];
  if (n === 0) problems.push('Nothing to hide.');
  if (confirm === undefined || Number(confirm) !== n) problems.push(`--confirm must equal the number of copies the dry run says it will hide (${n}). Read the report first.`);
  if (!allowMany && n > Math.max(5, Math.floor(total * 0.15))) problems.push(`It would hide ${n} of ${total} photos (over 15%). That looks wrong. Check the report, or add --allow-many.`);
  return problems;
}

/**
 * Writes the hashes, then hides the worse copies. Never deletes. Skips a cluster whose keeper or copy changed since the dry run.
 * Returns { hidden: [ids], skipped: [{id, why}] } and the caller saves it as the run log (needed for --revert).
 * onProgress({hidden, skipped}) is called BEFORE each cluster is written (the ids are listed first), so a crash leaves a run log that --revert can use.
 * Listing an id that was not written is harmless: revert only touches rows that are still hidden.
 */
export async function applyClusters({ db, clusters, hashesToStore, log = () => {}, onProgress = () => {} }) {
  for (const h of hashesToStore) {
    await db.query('UPDATE media_assets SET content_sha256 = $2 WHERE id = $1 AND content_sha256 IS NULL', [h.id, h.sha256]);
  }
  const hidden = [];
  const skipped = [];
  for (const c of clusters) {
    // Look again right before writing: a person may have used Undo, or a photo may have been deleted, since the dry run.
    const ids = [c.plan.keeperId, ...c.plan.losers.map((l) => l.id)];
    const marks = ids.map((_, i) => `$${i + 1}`).join(', ');
    const { rows: live } = await db.query(`SELECT id FROM media_assets WHERE status = 'active' AND id IN (${marks})`, ids);
    const { rows: linked } = await db.query(`SELECT asset_id FROM asset_dup_links WHERE asset_id IN (${marks})`, ids);
    const liveSet = new Set(live.map((r) => r.id));
    const linkedSet = new Set(linked.map((r) => r.asset_id));
    if (!liveSet.has(c.plan.keeperId) || linkedSet.has(c.plan.keeperId)) {
      for (const l of c.plan.losers) skipped.push({ id: l.id, why: 'keeper is gone or hidden now' });
      continue;
    }
    const losers = c.plan.losers.filter((l) => {
      const fine = liveSet.has(l.id) && !linkedSet.has(l.id);
      if (!fine) skipped.push({ id: l.id, why: 'deleted, or already linked (maybe brought back) since the dry run' });
      return fine;
    });
    if (!losers.length) continue;
    for (const l of losers) hidden.push(l.id);
    await onProgress({ hidden, skipped });
    await applyHide({ db }, { ...c.plan, losers });
    log(`hid ${losers.length} under ${c.plan.keeperId}`);
  }
  return { hidden, skipped };
}

/** Undo for a whole run: every copy in the run log that is still hidden is brought back. Nothing is deleted. */
export async function revertRun({ db, runLog, log = () => {} }) {
  let back = 0;
  for (const id of runLog.hidden ?? []) {
    const { rows } = await db.query(
      `UPDATE asset_dup_links SET state = 'undone', undone_at = NOW(), undone_by = 'backfill-revert' WHERE asset_id = $1 AND state = 'hidden' RETURNING asset_id`,
      [id]
    );
    if (rows.length) {
      back++;
      log(`brought back ${id}`);
    }
  }
  return { back };
}

const short = (id) => id.slice(0, 8);

/** The dry-run report. Counts and ids only: no names, no pictures, no faces. */
export function renderReport({ result, loaded, apply, generatedAt, cmd }) {
  const { clusters, checked, failed, hashesToStore } = result;
  const hide = copiesToHide(clusters);
  const exact = clusters.reduce((n, c) => n + c.plan.losers.filter((l) => l.kind === 'exact').length, 0);
  const L = [];
  L.push('# Duplicate photos: dry run of the backfill');
  L.push('');
  L.push(`Generated ${generatedAt}. ${apply ? '**APPLIED**' : '**Dry run. Nothing was written to the database, S3 or any file except this report.**'}`);
  L.push(`Command: \`${cmd}\``);
  L.push('');
  L.push('## Counts');
  L.push('| What | Number |');
  L.push('|---|---|');
  L.push(`| Active photos in the Library | ${loaded.total} |`);
  L.push(`| Already linked as duplicates (left alone) | ${loaded.alreadyLinked} |`);
  L.push(`| Photos read and compared | ${checked} |`);
  L.push(`| Photos that could not be read | ${failed.length} |`);
  L.push(`| Photos with no stored SHA-256 yet (would be filled in on apply) | ${hashesToStore.length} |`);
  L.push(`| Clusters (same picture) | ${clusters.length} |`);
  L.push(`| Copies that would be hidden | ${hide} (${exact} same file, ${hide - exact} same picture at another size or quality) |`);
  L.push(`| Copies that stay visible | ${loaded.total - loaded.alreadyLinked - hide} |`);
  L.push('');
  L.push(`Rule: hash distance at most ${DUP_HAMMING}, shape within ${ASPECT_TOLERANCE * 100}%, 64x64 grey difference at most ${DUP_MAX_DIFF} (or the same SHA-256). Evidence: \`.review/duplicate-images-eval.md\`.`);
  L.push('Keeper order: more pixels, bigger file, less compressed, still has date taken, uploaded first, smaller id.');
  L.push('');
  L.push('## Clusters');
  if (!clusters.length) L.push('None.');
  clusters.forEach((c, i) => {
    L.push('');
    L.push(`### Cluster ${i + 1}: keep \`${c.plan.keeperId}\``);
    L.push('| Role | Photo id | Pixels | File size | Has date taken | SHA-256 | Pixel diff to keeper | Why |');
    L.push('|---|---|---|---|---|---|---|---|');
    const reasons = new Map(c.plan.losers.map((l) => [l.id, l]));
    for (const m of [...c.members].sort((a, b) => (a.role === b.role ? a.id.localeCompare(b.id) : a.role === 'keep' ? -1 : 1))) {
      const r = reasons.get(m.id);
      L.push(
        `| ${m.role === 'keep' ? 'KEEP' : 'hide'} | \`${m.id}\` | ${m.width}x${m.height} | ${m.size_bytes} B | ${m.captured_at ? 'yes' : 'no'} | \`${short(m.content_sha256 ?? '')}\` | ${m.role === 'keep' ? '' : m.diff == null ? 'via another copy' : m.diff.toFixed(2)} | ${m.role === 'keep' ? 'kept' : (r.kind === 'exact' ? r.reason : `same picture, ${r.reason}`)} |`
      );
    }
  });
  if (failed.length) {
    L.push('');
    L.push('## Could not read');
    for (const f of failed) L.push(`- \`${f.id}\`: ${f.error}`);
  }
  L.push('');
  L.push('## What apply would write, and what it leaves alone');
  L.push(`- Writes: SHA-256 on ${hashesToStore.length} photos (media_assets.content_sha256), and ${hide} rows in asset_dup_links (state hidden). Nothing else.`);
  L.push('- A hidden copy keeps its file, tags, ratings, collections, consent links and its place in drafts and rendered Reels. It only leaves the Library list, search, collection counts and the Reel picker pool.');
  L.push('- Tags, collection membership and consent links are NOT copied to the kept photo. If the hidden copy had consent links the kept photo lacks, the kept photo shows none until someone links them.');
  L.push('');
  L.push('## To apply (a person decides, after reading this)');
  L.push('```');
  L.push(`node scripts/backfill-duplicates.mjs --dsql <endpoint> --library <bucket> --apply --confirm ${hide} --log <run-log.json>`);
  L.push('```');
  L.push('Hides only. No file or row is deleted. Undo one copy: the Library, Duplicates card, "Undo". Undo the whole run: `--revert <run-log.json>`.');
  return L.join('\n') + '\n';
}
