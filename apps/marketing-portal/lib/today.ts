// The Today page as plain functions, so they test in node. Source: .review/objective-workflow-ux.md 5.1 and 5.6.
// The page says "post" and "practice run", never "dry run" or "schedule row".

import { modeOf, type PostMode } from './campaigns';
import { CHANNEL_LABEL, type Channel, type TodayRow, type TodayView } from './objectives';
import { TIME_ZONE } from './schedule';

export const NEXT_UP_COUNT = 3;
export const JUST_POSTED_COUNT = 5;
/** Results are shown for at most this many objectives when no filter is set. */
export const RESULTS_MAX = 3;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The ?objective= value when it can be an id, else null. */
export const objectiveIdOf = (v: string | null): string | null => (v && UUID_RE.test(v) ? v.toLowerCase() : null);

/** One post: its rows (one per channel) joined. */
export type TodayPost = {
  item_id: string;
  objective_id: string;
  objective_name: string;
  kind: TodayRow['kind'];
  caption_start: string | null;
  photo_variant_id: string | null;
  channels: Channel[];
  scheduled_at: string;
  /** Worst state wins: firing, then failed or unknown, then the rest as in the first row. */
  state: TodayRow['state'];
  dry_run: boolean;
  mode: PostMode;
  rows: TodayRow[];
};

const RANK: Record<TodayRow['state'], number> = { firing: 0, unknown: 1, failed: 2, scheduled: 3, done: 4, cancelled: 5 };

/** Joins the rows of one post (same item and same scheduled time) so Facebook and Instagram show as one line. Keeps the order of first appearance. */
export function groupPosts(rows: TodayRow[]): TodayPost[] {
  const out = new Map<string, TodayPost>();
  for (const r of rows) {
    const key = `${r.item_id}|${r.scheduled_at}|${r.state}`;
    const p = out.get(key);
    if (p) {
      if (!p.channels.includes(r.channel)) p.channels.push(r.channel);
      p.rows.push(r);
      p.mode = modeOf(p.rows.map((x) => x.dry_run));
      p.dry_run = p.rows.every((x) => x.dry_run);
      continue;
    }
    out.set(key, {
      item_id: r.item_id, objective_id: r.objective_id, objective_name: r.objective_name, kind: r.kind,
      caption_start: r.caption_start, photo_variant_id: r.photo_variant_id, channels: [r.channel],
      scheduled_at: r.scheduled_at, state: r.state, dry_run: r.dry_run, mode: modeOf([r.dry_run]), rows: [r],
    });
  }
  return [...out.values()];
}

/** The next posts to go out, soonest first. */
export function nextUp(view: TodayView, count = NEXT_UP_COUNT): TodayPost[] {
  return groupPosts(view.next_up)
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || RANK[a.state] - RANK[b.state])
    .slice(0, count);
}

/** The last posts that went out, newest first (the API already lists newest first). */
export function justPosted(view: TodayView, count = JUST_POSTED_COUNT): TodayPost[] {
  return groupPosts(view.just_posted).slice(0, count);
}

export type NeedsKind = 'failed' | 'unknown' | 'held';
export type NeedsLine = { post: TodayPost; kind: NeedsKind; title: string; detail: string };

const channelsText = (cs: Channel[]) => cs.map((c) => CHANNEL_LABEL[c]).join(' and ');

/** Words for one row that needs a person. Read only: the buttons come with W-4b. */
export function needsLine(post: TodayPost): NeedsLine {
  const row = post.rows[0];
  const kind: NeedsKind = row.state === 'unknown' ? 'unknown' : row.state === 'failed' ? 'failed' : 'held';
  const where = channelsText(post.channels);
  if (kind === 'unknown') {
    return { post, kind, title: `Not sure it posted to ${where}`, detail: `Open the ${where} Page and look. If the post is there, it went out. If not, it did not. Nothing else will post for it until someone checks.` };
  }
  if (kind === 'failed') {
    const why = row.result?.message?.trim();
    return { post, kind, title: `Did not post to ${where}`, detail: why || 'The post failed. No reason was saved.' };
  }
  return { post, kind, title: `Held (${heldWas(post)}), not posted to ${where}`, detail: row.result?.message?.trim() || `Held while the objective was paused. It was a ${heldWas(post)} post. Nothing was posted. It will not go out by itself after Resume.` };
}

/** The mode a held post had before it was held. Rows keep their dry_run flag when held. */
export function heldWas(post: Pick<TodayPost, 'rows'>): 'LIVE' | 'PRACTICE' | 'LIVE and PRACTICE' {
  const live = post.rows.filter((r) => !r.dry_run).length;
  return live === 0 ? 'PRACTICE' : live === post.rows.length ? 'LIVE' : 'LIVE and PRACTICE';
}

/** All lines for the Needs you block: unknown first (could be live), then failed, then held. */
export function needsYou(view: TodayView): NeedsLine[] {
  const order: Record<NeedsKind, number> = { unknown: 0, failed: 1, held: 2 };
  return groupPosts(view.needs_you).map(needsLine).sort((a, b) => order[a.kind] - order[b.kind] || Date.parse(a.post.scheduled_at) - Date.parse(b.post.scheduled_at));
}

export type Band = { mode: PostMode; live: number; practice: number; text: string };

/** The band at the top. Counts the posts still to go out. Paused objectives show as PAUSED when nothing else is waiting. */
export function bandOf(view: TodayView): Band | null {
  const waiting = view.next_up.filter((r) => r.state === 'scheduled' || r.state === 'firing');
  // Nothing waiting: no band. It used to say "PRACTICE: nothing is posted" on an empty page, which says nothing true.
  if (!waiting.length) return null;
  const running = waiting.filter((r) => r.objective_status !== 'paused');
  const posts = groupPosts(running);
  const live = posts.filter((p) => p.rows.some((r) => !r.dry_run)).length;
  const practice = posts.length - live;
  const paused = running.length === 0 && waiting.length > 0;
  const mode = modeOf(posts.flatMap((p) => p.rows.map((r) => r.dry_run)), paused);
  const text = mode === 'mixed' ? `${live} LIVE, ${practice} PRACTICE` : mode === 'practice' ? PRACTICE_MEANING : mode === 'live' ? LIVE_MEANING : '';
  return { mode, live, practice, text };
}

/** What the band says under PRACTICE and LIVE. PRACTICE means a test run: it is never sent to Facebook or Instagram. */
export const PRACTICE_MEANING = 'PRACTICE means a test run: it is never sent to Facebook or Instagram. To post for real, open the post, choose "Post for real instead", then type LIVE.';
export const LIVE_MEANING = 'LIVE posts go out publicly at their time. Open a post to change it.';

const clock = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
/** "Today 6:00 PM", "Tomorrow 9:30 AM", "Thu, Dec 10, 6:00 PM", in Denver. */
export function timeText(iso: string, now: number): string {
  const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(ms));
  const t = Date.parse(iso);
  const d = day(t);
  if (d === day(now)) return `Today ${clock(t)}`;
  if (d === day(now + 86_400_000)) return `Tomorrow ${clock(t)}`;
  if (d === day(now - 86_400_000)) return `Yesterday ${clock(t)}`;
  return `${new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(t))}, ${clock(t)}`;
}

/** "in 42 min", "in 2 h 5 min", "in less than a minute", "due now", "3 min late". */
export function countdownText(iso: string, now: number): string {
  const min = Math.floor((Date.parse(iso) - now) / 60_000);
  if (min < 0) {
    const late = Math.ceil((now - Date.parse(iso)) / 60_000);
    return late < 1 ? 'due now' : late < 60 ? `${late} min late` : `${Math.floor(late / 60)} h ${late % 60} min late`;
  }
  if (min < 1) return 'in less than a minute';
  if (min < 60) return `in ${min} min`;
  if (min < 24 * 60) return min % 60 ? `in ${Math.floor(min / 60)} h ${min % 60} min` : `in ${Math.floor(min / 60)} h`;
  return `in ${Math.floor(min / 1440)} d`;
}

/** The line under the screen when the data is stale. */
export function staleText(lastOkAt: number | null): string {
  return lastOkAt === null
    ? 'Not live. Could not load this screen. Do not rely on it.'
    : `Last updated ${clock(lastOkAt)}. Not live. Do not rely on this screen.`;
}

/** Plain words for a post's state on a row. */
export function stateText(p: Pick<TodayPost, 'state' | 'dry_run'>): string {
  if (p.state === 'firing') return 'Posting now';
  if (p.state === 'done') return p.dry_run ? 'Practice run done' : 'Posted';
  return p.dry_run ? 'Practice run' : 'Scheduled';
}

/** Distinct objectives in view, in order of first appearance, for the Results block when no filter is set. */
export function objectivesInView(view: TodayView, max = RESULTS_MAX): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const r of [...view.next_up, ...view.needs_you, ...view.just_posted]) if (!seen.has(r.objective_id)) seen.set(r.objective_id, r.objective_name);
  return [...seen].slice(0, max).map(([id, name]) => ({ id, name }));
}

/** Link to a post inside its objective. */
export const postHref = (objectiveId: string, itemId: string) => `/objectives/?id=${encodeURIComponent(objectiveId)}&tab=posts&item=${encodeURIComponent(itemId)}`;

// ---- W-4b: quick actions (only calls the existing routes) ----------------------------------------

/** A reschedule must be at least 5 min ahead (server rule). One extra minute so a slow click still passes. */
export const RESCHEDULE_LEAD_MS = 6 * 60_000;
const DAY_MS = 86_400_000;

/**
 * Times for "Reschedule +1 day": each channel's old time plus one day, plus more whole days until it is
 * far enough ahead. Steps are 24 h, so the clock time moves an hour across a daylight-saving change.
 */
export function rescheduleTimes(post: Pick<TodayPost, 'rows'>, now: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of post.rows) {
    let t = Date.parse(r.scheduled_at) + DAY_MS;
    while (t < now + RESCHEDULE_LEAD_MS) t += DAY_MS;
    out[r.channel] = new Date(t).toISOString();
  }
  return out;
}

export type HeldCheck = { ok: true } | { ok: false; reason: string };

/**
 * Whether the held-post buttons may show. The schedule route replaces the rows of EVERY channel of the item,
 * so the post must be held on all the channels this screen can see for it, with nothing else scheduled.
 */
export function heldCheck(post: TodayPost, view: TodayView): HeldCheck {
  const status = post.rows[0].objective_status;
  if (post.rows.some((r) => !r.held && r.state !== 'cancelled')) return { ok: false, reason: 'This post is not held.' };
  if (status === 'paused') return { ok: false, reason: 'Resume the objective first. Nothing can be scheduled while it is paused.' };
  if (status !== 'active' && status !== 'draft') return { ok: false, reason: 'This objective is closed. Open the post.' };
  const mine = new Set(post.rows.map((r) => r.channel));
  const others = [...view.needs_you, ...view.next_up, ...view.just_posted].filter((r) => r.item_id === post.item_id && (!mine.has(r.channel) || r.scheduled_at !== post.scheduled_at));
  if (others.length) return { ok: false, reason: 'This post has other times or channels on the schedule. Open the post to change it.' };
  return { ok: true };
}

/** Real posting stays on the post page, behind the typed LIVE step. */
export const PRACTICE_NOTE = 'These buttons only make a PRACTICE run. Nothing is posted for real. To post for real, open the post and choose "Post for real instead".';

/** The toast after Pause or Resume. */
export function pauseToastText(name: string, to: 'paused' | 'active', liveCount: number): string {
  if (to === 'paused') return `Paused "${name}". Nothing will post. Posts that come due are held, not dropped.`;
  const live = liveCount > 0 ? ` ${liveCount} LIVE ${liveCount === 1 ? 'post' : 'posts'} will go out as scheduled.` : '';
  return `Resumed "${name}". Held posts stay held; nothing posts by itself.${live}`;
}

/** Objectives that can be paused or resumed, with the posts still waiting for each. */
export function controlsFor(objectives: { id: string; name: string; status: string }[], view: TodayView | null, objectiveId: string | null) {
  const waiting = (view?.next_up ?? []).filter((r) => r.state === 'scheduled' || r.state === 'firing');
  return objectives
    .filter((o) => (o.status === 'active' || o.status === 'paused') && (!objectiveId || o.id === objectiveId))
    .map((o) => {
      const rows = waiting.filter((r) => r.objective_id === o.id);
      const posts = groupPosts(rows);
      const live = posts.filter((p) => p.rows.some((r) => !r.dry_run)).length;
      return { id: o.id, name: o.name, status: o.status as 'active' | 'paused', mode: modeOf(rows.map((r) => r.dry_run), o.status === 'paused'), live, waiting: posts.length };
    });
}

/** The KPI cards of a scorecard answer. A 200 without a data list gives none, so the page never throws. */
export const cardsOf = <T>(card: { data?: T[] } | null | undefined): T[] => (Array.isArray(card?.data) ? card!.data! : []);

/** One plain line for why a KPI has no number. The planner's reason is plain text such as "Analytics answered 502". */
export function kpiErrorText(error: string | null | undefined): string {
  const why = (error ?? '').trim();
  return why ? `Could not load this number. ${why.replace(/\.+$/, '')}.` : 'Could not load this number.';
}
