// Pure helpers for the Measure pages. Everything a number needs to look right lives here so it is tested without a browser.
// Promise of the pages: a number that is not available shows "—" and a reason. It never shows 0.

export type Availability = 'ok' | 'pending' | 'na' | 'restricted' | 'error';

/** One rolled-up number (analytics API Scope). value is null unless something was ok. */
export type Scope = {
  value: number | null;
  availability: 'ok' | 'pending' | 'na';
  n_ok: number;
  n_na: number;
  n_pending: number;
  reason?: string;
  as_of?: string;
  currency?: string | null;
  basis?: string;
};

export type Delta = { abs: number; pct: number | null; direction: 'up' | 'down' | 'neutral'; tone: 'good' | 'bad' | 'neutral' };
export type Unit = 'count' | 'seconds' | 'ratio' | 'percent' | 'currency' | string;

export type Card = {
  metric: string;
  label: string;
  unit: Unit;
  direction: 'up' | 'down' | 'neutral';
  current: Scope;
  previous: Scope | null;
  delta: Delta | null;
  sparkline: { day: string; value: number | null }[];
  by_platform: Record<string, Scope>;
  /** The same days one year earlier. Only when the page asked for compare=...yoy. */
  yoy?: Scope | null;
  yoy_delta?: Delta | null;
};

export type Range = { from: string; to: string };
/** GET /reach: reach per post for posts published in the range. Never a total. */
export type ReachPost = { id: string; title: string | null; platform: string; type: string; value: number; published_at: string | null; settling: boolean };
export type ReachGroup = { key: string; n: number; median: number; average: number };
export type ReachPerPost = {
  range: Range; filters: { platform: string | null }; empty: boolean; n_posts: number; without: number; n_settling: number;
  median: number | null; average: number | null; best: ReachPost | null; by_type: ReachGroup[]; by_platform: ReachGroup[];
};
/** GET /audience: per channel, reach for the range, followers, reach rate, and (Instagram) followers vs new people. Never added across channels. */
export type AudienceRow = {
  platform: string; window: number | null; reach: Scope;
  followers: { value: number; as_of: string } | null; reach_rate: number | null;
  split: { followers: number; new_people: number; unknown: number; share_followers: number; share_new_people: number; as_of: string } | null;
  split_reason: 'facebook_views_only' | 'no_window' | 'no_data' | null;
};
export type Audience = { range: Range; filters: { platform: string | null }; empty: boolean; platforms: AudienceRow[] };
export type Overview = {
  range: Range; previous: Range | null; yoy?: Range | null; first_days?: Record<string, string> | null; filters: { platform: string | null; side: string | null };
  empty: boolean; objects: { total: number; settling: number }; unlinked_objects: number; cards: Card[];
};
export type TrendSeries = { key: string; points: ({ period: string } & Scope)[] };
export type Trend = { metric: string; label: string; unit: Unit; grain: 'day' | 'week'; range: Range; empty: boolean; series: TrendSeries[] };
export type BreakdownRow = { key: string; label: string; n_objects: number; metrics: Record<string, Scope> };
export type Breakdown = { by: string; range: Range; metrics: string[]; empty: boolean; rows: BreakdownRow[] };
export type TopItem = {
  object_id: string; title: string | null; platform: string; object_type: string; permalink: string | null;
  published_at: string | null; age_s: number | null; thumbnail: string | null; value: number | null; availability: string;
};
export type Top = { metric: string; label: string; unit: Unit; empty: boolean; unavailable: number; items: TopItem[] };
export type CampaignObject = {
  object_id: string; title: string | null; platform: string; object_type: string; permalink: string | null;
  published_at: string | null; status: string; settled: boolean; metrics: Record<string, Scope>;
};
export type CampaignView = {
  campaign: { id: string; name: string; flight_start: string; flight_end: string };
  range: Range; previous?: Range | null; yoy?: Range | null; first_days?: Record<string, string> | null; empty: boolean; objects_summary: { total: number; settling: number }; cards: Card[];
  platforms: { platform: string; n_objects: number; metrics: Record<string, Scope> }[];
  objects: CampaignObject[];
};
export type BestTimes = { timezone: string; posts: number; min_posts: number; enough: boolean; cells: { dow: number; hour: number; n_posts: number; median: number | null }[] };
export type FreshAccount = {
  id: string; platform: string; display_name: string | null; status: string; last_ok_at: string | null;
  blocked_until: string | null; last_error: string | null; stalled: number; settling: number;
};
export type Freshness = { last_tick_at: string | null; stale: boolean; accounts: FreshAccount[] };
export type Reading = {
  metric: string; label: string; family: string; unit: Unit; value: number | null; availability: Availability;
  reason: string | null; quality: string | null; currency: string | null; fetched_at: string; age_s: number | null;
};
export type ObjectView = {
  object: {
    id: string; platform: string; side: string; object_type: string; title: string | null; permalink: string | null;
    duration_s: number | null; published_at: string | null; status: string; settled: boolean; last_fetched_at: string | null;
    next_fetch_at: string | null; last_error: string | null;
  };
  empty: boolean; metrics: Reading[];
  derived: { engagement_rate: { value: number | null; availability: string; reason: string | null; basis: string | null } };
  metrics_with_breakdown: string[];
  links: { link_type: string; target_kind: string; target_id: string; source: string; name: string | null }[];
};
export type Series = {
  object_id: string; metric: string; label: string; unit: Unit; dim_key: string; empty: boolean;
  snapshots: { age_s: number | null; fetched_at: string; period: string; value: number | null; availability: Availability; reason: string | null }[];
  daily: { day: string; value: number | null; availability: Availability }[];
  breakdown: { dim_key: string; value: number | null; availability: Availability; reason: string | null }[];
};
export type Curves = { object_id: string; curves: { curve: string; slot: string; points: unknown }[] };

// ---------- words ----------

const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest', threads: 'Threads' };
export const platformName = (p: string) => PLATFORM[p] ?? (p ? p[0].toUpperCase() + p.slice(1) : p);

const OBJECT_TYPE: Record<string, string> = { post: 'Post', photo: 'Photo', image: 'Photo', short_video: 'Reel', reel: 'Reel', video: 'Video', story: 'Story', carousel: 'Carousel', ad: 'Ad', account: 'Account', unlinked: 'Not linked' };
export const objectTypeName = (t: string) => OBJECT_TYPE[t] ?? (t ? t[0].toUpperCase() + t.slice(1) : t);

const REASON: Record<string, string> = {
  no_data: 'No numbers yet.',
  settling: 'Meta can take up to 48 hours to finish counting.',
  not_available: 'This platform does not report it.',
  partial: 'Some posts do not report it, so only the ones that do are counted.',
  no_account_total: 'Reach of posts cannot be added up: a person who saw two posts would count twice. See Reach on the Overview page for the whole page, or open a post.',
  by_platform: 'Facebook and Instagram count people separately, and one person can be on both. So there is no combined number.',
  no_window: 'Meta counts the people reached for 1, 7 or 28 days. Pick 7 days or 28 days.',
  no_permission: 'Meta did not let us read this number. The page owner has to allow it in the Meta app.',
  not_additive: 'Reach from different posts cannot be added up, so no total is shown.',
  mixed_currency: 'Money in more than one currency cannot be added up.',
  not_rollable: 'This number cannot be added across posts.',
  restricted: 'Instagram shows story numbers only when 5 or more people viewed it.',
  error: 'The last fetch failed. It will try again.',
  pending: 'Still being counted.',
};
/** Plain words for why a number is missing. Unknown reasons fall back to a safe sentence. */
export function reasonText(reason: string | null | undefined, availability?: string): string {
  if (reason && REASON[reason]) return REASON[reason];
  if (availability && REASON[availability]) return REASON[availability];
  return reason ? reason.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) + '.' : 'Not available.';
}

// ---------- numbers ----------

export type Shown = { text: string; na: boolean; note: string | null };

function fmtNum(n: number, unit: Unit, currency?: string | null): string {
  if (unit === 'currency') return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(n);
  if (unit === 'percent') return `${n.toFixed(Math.abs(n) < 10 ? 1 : 0)}%`;
  if (unit === 'ratio') return `${(n * 100).toFixed(Math.abs(n * 100) < 10 ? 1 : 0)}%`;
  if (unit === 'seconds') return n >= 3600 ? `${(n / 3600).toFixed(1)} h` : n >= 60 ? `${(n / 60).toFixed(1)} min` : `${n.toFixed(n < 10 ? 1 : 0)} s`;
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)}K`;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: Number.isInteger(n) ? 0 : 1 }).format(n);
}

/** What to print for a value. A missing value is "—" with a reason, never "0". A real zero stays "0". */
export function shown(value: number | null | undefined, unit: Unit, avail: string = 'ok', reason?: string | null, currency?: string | null): Shown {
  if (value === null || value === undefined || Number.isNaN(value) || avail !== 'ok') {
    return { text: '—', na: true, note: reasonText(reason, avail === 'ok' ? 'na' : avail) };
  }
  return { text: fmtNum(value, unit, currency), na: false, note: null };
}

/** "last 7 days, to Dec 9" for a whole-account window number (basis window_7d); '' for anything else. */
export function windowNote(s: Scope | null | undefined): string {
  const m = s?.basis ? /^window_(\d+)d$/.exec(s.basis) : null;
  if (!m || !s?.as_of) return '';
  const n = Number(m[1]);
  return `${n === 1 ? 'one day' : `last ${n} days`}, to ${new Date(`${s.as_of}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

export const shownScope = (s: Scope | null | undefined, unit: Unit): Shown =>
  s ? shown(s.value, unit, 'ok', s.reason ?? (s.availability === 'pending' ? 'pending' : undefined), s.currency) : shown(null, unit, 'na', 'no_data');

// ---------- change chip ----------

export type Chip = { text: string; tone: 'good' | 'bad' | 'grey'; arrow: '▲' | '▼' | '' };
/** Green for better, red for worse (the API already flips this for cost). Grey when either side has no ok data. */
export function deltaChip(d: Delta | null): Chip {
  if (!d) return { text: 'No comparison', tone: 'grey', arrow: '' };
  const arrow = d.direction === 'up' ? '▲' : d.direction === 'down' ? '▼' : '';
  const body = d.pct === null ? fmtNum(Math.abs(d.abs), 'count') : `${Math.abs(d.pct).toFixed(Math.abs(d.pct) < 10 ? 1 : 0)}%`;
  if (d.direction === 'neutral') return { text: 'No change', tone: 'grey', arrow: '' };
  return { text: body, tone: d.tone === 'good' ? 'good' : d.tone === 'bad' ? 'bad' : 'grey', arrow };
}

// ---------- ranges and queries ----------

export const RANGES = [{ days: 7, label: '7 days' }, { days: 28, label: '28 days' }, { days: 90, label: '90 days' }] as const;

const day = (d: Date) => d.toISOString().slice(0, 10);
export function denverToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
}
/** The last `days` days ending today (Denver). 28 days is from today-27 to today. */
export function rangeFor(days: number, today = denverToday()): Range {
  return { from: addDays(today, -(days - 1)), to: today };
}

const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && day(new Date(`${s}T00:00:00Z`)) === s;
export const MAX_CUSTOM_DAYS = 366;
/**
 * The range a page shows. A custom range (from and to in the URL) wins when both are real days, from <= to, to is not in the future
 * and it spans at most a year. Anything else falls back to the preset (7, 28 or 90 days; 28 when unknown).
 */
export function resolveRange(p: { days?: string | null; from?: string | null; to?: string | null }, today = denverToday()): { range: Range; days: number; custom: boolean } {
  if (isDay(p.from) && isDay(p.to) && p.from <= p.to && p.to <= today && p.from >= addDays(p.to, -(MAX_CUSTOM_DAYS - 1))) {
    return { range: { from: p.from, to: p.to }, days: Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000) + 1, custom: true };
  }
  const n = Number(p.days);
  const days = [7, 28, 90].includes(n) ? n : 28;
  return { range: rangeFor(days, today), days, custom: false };
}

/** The period of equal length that ends the day before `r.from` (same rule as the API). */
export function previousRange(r: Range): Range {
  const n = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

/** The same date one year earlier. 29 February becomes 28 February. */
export function yearAgo(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate(); // days in that month last year
  return `${String(y - 1).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The same days one year earlier: it starts on the same date a year back and has the same number of days (same rule as the API). */
export function yoyRange(r: Range): Range {
  const start = yearAgo(r.from);
  return { from: start, to: addDays(start, Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000)) };
}

// ---------- compare choice (URL: ?compare=prev,yoy | prev | yoy | none) ----------

export type Compare = { prev: boolean; yoy: boolean };
/** No compare in the URL means both. "none" means neither. Unknown words are ignored; a list with none of them means both. */
export function parseCompare(v: string | null | undefined): Compare {
  if (v === null || v === undefined || v === '') return { prev: true, yoy: true };
  if (v === 'none') return { prev: false, yoy: false };
  const parts = v.split(',');
  const prev = parts.includes('prev'), yoy = parts.includes('yoy');
  return prev || yoy ? { prev, yoy } : { prev: true, yoy: true };
}
/** The value for the URL and for the API. Always written out, so a shared link says what it shows. */
export const compareValue = (c: Compare): string => (c.prev && c.yoy ? 'prev,yoy' : c.prev ? 'prev' : c.yoy ? 'yoy' : 'none');

/** Percent change from `base` to `cur`. null when either is missing or the base is 0 (the pages show a dash, never a made-up percent). */
export function pctChange(cur: number | null | undefined, base: number | null | undefined): number | null {
  if (cur === null || cur === undefined || base === null || base === undefined || !Number.isFinite(cur) || !Number.isFinite(base) || base === 0) return null;
  return ((cur - base) / Math.abs(base)) * 100;
}

const DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_YEAR_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** "Dec 5 to Dec 11, 2026" (one day: "Dec 5, 2026"). */
export function rangeText(r: Range): string {
  const a = new Date(`${r.from}T00:00:00Z`), b = new Date(`${r.to}T00:00:00Z`);
  if (r.from === r.to) return DAY_YEAR_FMT.format(a);
  return `${a.getUTCFullYear() === b.getUTCFullYear() ? DAY_FMT.format(a) : DAY_YEAR_FMT.format(a)} to ${DAY_YEAR_FMT.format(b)}`;
}

export type CompareLine = {
  kind: 'prev' | 'yoy'; label: string; range: Range | null;
  /** the older number, or "—" with a reason in `note` */
  value: Shown;
  /** null when there is no change to show (a missing number) */
  change: null | { arrow: '▲' | '▼' | '='; text: string; pct: string; tone: 'good' | 'bad' | 'grey'; word: string };
};

function fmtChange(abs: number, unit: Unit, currency?: string | null): string {
  const sign = abs > 0 ? '+' : abs < 0 ? '−' : '';
  const a = Math.abs(abs);
  if (unit === 'ratio') return `${sign}${(a * 100).toFixed(1)} pts`;
  if (unit === 'percent') return `${sign}${a.toFixed(1)} pts`;
  return `${sign}${fmtNum(a, unit, currency)}`;
}

/**
 * One line under a card: the older number and how this period changed from it.
 * A missing older number is "—" with a reason (for a year ago: no data yet, tracking began on a day). It never shows 0.
 * The change has an arrow, a sign and a word (better, worse, no change), so colour is not the only signal. A base of 0 gives "—" for the percent.
 */
export function compareLine(kind: 'prev' | 'yoy', card: Pick<Card, 'metric' | 'unit' | 'current' | 'previous' | 'yoy' | 'delta' | 'yoy_delta'>, range: Range | null, firstDay?: string | null): CompareLine {
  const base = kind === 'prev' ? card.previous : card.yoy ?? null;
  const d = kind === 'prev' ? card.delta : card.yoy_delta ?? null;
  const label = kind === 'prev' ? 'Days before' : 'Last year';
  let value: Shown;
  if (base && base.value !== null && base.availability === 'ok') value = shown(base.value, card.unit, 'ok', null, base.currency);
  else if (kind === 'yoy' && range && firstDay && range.to < firstDay) value = { text: '—', na: true, note: `No data a year ago. Tracking began ${DAY_YEAR_FMT.format(new Date(`${firstDay}T00:00:00Z`))}.` };
  else if (!base || (kind === 'yoy' && (!base.reason || base.reason === 'no_data'))) value = { text: '—', na: true, note: kind === 'yoy' ? 'No numbers for the same days last year.' : 'No numbers for those days.' };
  else value = shown(null, card.unit, 'na', base.reason ?? (base.availability === 'pending' ? 'pending' : 'no_data'));
  if (value.na || !d || base?.value === null || base?.value === undefined || card.current.value === null) return { kind, label, range, value, change: null };
  const abs = d.abs;
  const pct = pctChange(card.current.value, base.value);
  const arrow = abs > 0 ? '▲' : abs < 0 ? '▼' : '=';
  const tone = d.tone === 'good' ? 'good' : d.tone === 'bad' ? 'bad' : 'grey';
  const word = abs === 0 ? 'no change' : d.tone === 'good' ? 'better' : d.tone === 'bad' ? 'worse' : abs > 0 ? 'up' : 'down';
  return { kind, label, range, value, change: { arrow, text: fmtChange(abs, card.unit, card.current.currency), pct: pct === null ? '—' : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`, tone, word } };
}

/** Where Tab or Shift+Tab lands inside a dialog with `count` focusable items: it wraps instead of leaving. `current` is -1 when focus is outside. */
export function trapFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** A query string with empty values left out. Values are encoded. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}

/** Link to a Measure page that keeps the platform filter and the range. */
export function measureHref(path: '' | 'campaign' | 'object' | 'metric', params: Record<string, string | number | null | undefined> = {}): string {
  const q = qs(params);
  return `/measure/${path ? `${path}/` : ''}${q ? `?${q}` : ''}`;
}

// ---------- time ----------

export function ageText(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec < 0) return '';
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} min`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} d`;
}
/** "Updated 14 min ago". */
export function agoText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  return `${ageText(Math.max(0, (now - Date.parse(iso)) / 1000))} ago`;
}

// ---------- settling ----------

/** Meta can revise numbers for days (Instagram up to 48 h, Facebook up to 4 days by vendor reports): under 72 h old = "settling". */
export const SETTLING_HOURS = 72;
const HOUR = 3_600_000;

/** A post (or any number) published less than 72 h ago. An unknown or bad date is not called settling. */
export function isSettling(publishedAt: string | null | undefined, now = Date.now()): boolean {
  if (!publishedAt) return false;
  const t = Date.parse(publishedAt);
  return Number.isFinite(t) && now - t < SETTLING_HOURS * HOUR;
}

/**
 * A total over days up to `to` (YYYY-MM-DD) includes numbers under 72 h old when that day ended less than 72 h ago.
 * shortcut: the day is read as UTC while the pages use Denver days, so the label can end up to 7 h early. Fine for a 72 h rule.
 */
export function rangeSettling(to: string | null | undefined, now = Date.now()): boolean {
  if (!to) return false;
  const t = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(t) && now - (t + 24 * HOUR) < SETTLING_HOURS * HOUR;
}

// ---------- notices ----------

export type Banner = { tone: 'warn' | 'info'; text: string };

/** The freshness line and any banners, from /freshness. No accounts means nothing is connected yet. */
export function freshnessView(f: Freshness | null, settlingPosts = 0, now = Date.now()): { line: string; banners: Banner[] } {
  const banners: Banner[] = [];
  if (!f) return { line: '', banners };
  if (f.accounts.length === 0) return { line: 'No accounts connected yet.', banners };
  for (const a of f.accounts) {
    const blocked = a.blocked_until && Date.parse(a.blocked_until) > now;
    if (a.status === 'needs_auth' || a.status === 'auth_failed') banners.push({ tone: 'warn', text: `${platformName(a.platform)} connection needs attention. Reconnect it, then numbers resume.` });
    else if (blocked) banners.push({ tone: 'info', text: `${platformName(a.platform)} asked us to slow down. Numbers resume in ${ageText((Date.parse(a.blocked_until!) - now) / 1000)}.` });
    else if (a.stalled > 0) banners.push({ tone: 'warn', text: `${platformName(a.platform)}: ${a.stalled} ${a.stalled === 1 ? 'post is' : 'posts are'} not updating. Open it and press Refresh.` });
  }
  if (f.stale) banners.push({ tone: 'warn', text: 'Numbers have not updated for over 26 hours.' });
  if (settlingPosts > 0) banners.push({ tone: 'info', text: `Numbers still settling for ${settlingPosts} ${settlingPosts === 1 ? 'post' : 'posts'}. Meta can take up to 48 hours to finish counting.` });
  return { line: f.last_tick_at ? `Updated ${agoText(f.last_tick_at, now)}` : 'No numbers collected yet.', banners };
}

// ---------- charts ----------

export type ChartPoint = { period: string; value: number | null; na?: boolean; n_na?: number; n_pending?: number };
export type ChartLine = { key: string; points: ChartPoint[] };
export type PointState = 'ok' | 'gap' | 'none';
/** One drawn piece of a line. `dataKey` names its values in `ChartRow.run`. */
export type ChartRun = { dataKey: string; key: string; previous: boolean; yoy?: boolean; dots: boolean };
export type ChartRow = { period: string; info: Record<string, { value: number | null; state: PointState; period: string }>; run: Record<string, number | null> };

/**
 * A day with a number is 'ok'. A day the platform said it cannot give (na or pending) is a 'gap': the line breaks there and it is never 0.
 * A day with no row at all ('none', nobody read it) is not a break: the line joins the real points on both sides.
 */
export function pointState(p: ChartPoint | undefined): PointState {
  if (!p) return 'none';
  if (p.value !== null && Number.isFinite(p.value)) return 'ok';
  return p.na || (p.n_na ?? 0) > 0 || (p.n_pending ?? 0) > 0 ? 'gap' : 'none';
}

/**
 * Turns the trend response into what the chart library draws: one row per period, and for each line a list of runs
 * (pieces between two gaps). Each run joins its real points even across 'none' days. Dots show on every real point
 * of a short chart, and always on a run of one point (a line cannot show it). `settle` = how many last periods are under 72 h.
 */
export function chartModel(series: ChartLine[], previous: ChartLine[] | undefined, settle = 0, denseAbove = 45, yoy?: ChartLine[]) {
  const lines = [...series.map((l) => ({ l, prev: false, year: false })), ...(previous ?? []).map((l) => ({ l, prev: true, year: false })), ...(yoy ?? []).map((l) => ({ l, prev: true, year: true }))];
  const n = Math.max(0, ...series.map((s) => s.points.length));
  const rows: ChartRow[] = Array.from({ length: n }, (_, i) => ({ period: series.find((s) => s.points[i])?.points[i].period ?? '', info: {}, run: {} }));
  const runs: ChartRun[] = [];
  let okDays = 0, okTotal = 0;
  for (const { l, prev, year } of lines) {
    const id = year ? `yoy:${l.key}` : prev ? `prev:${l.key}` : l.key;
    let cur: number[] = [];
    const flush = () => {
      if (cur.length) {
        const dataKey = `${id}#${runs.length}`;
        cur.forEach((i) => { rows[i].run[dataKey] = l.points[i].value; });
        runs.push({ dataKey, key: l.key, previous: prev, ...(year ? { yoy: true } : {}), dots: cur.length === 1 });
      }
      cur = [];
    };
    for (let i = 0; i < n; i++) {
      const p = l.points[i];
      const state = pointState(p);
      rows[i].info[id] = { value: state === 'ok' ? p.value : null, state, period: p?.period ?? '' };
      if (state === 'ok') cur.push(i); else if (state === 'gap') flush();
    }
    flush();
    if (!prev) { const ok = l.points.filter((p) => pointState(p) === 'ok').length; okDays = Math.max(okDays, ok); okTotal += ok; }
  }
  if (okTotal <= denseAbove) runs.forEach((r) => { r.dots = true; });
  const k = Math.min(settle, n - 1);
  return { rows, runs, okDays, settleFrom: settle > 0 && n > 1 ? rows[n - k].period : null, shadeFrom: settle > 0 && n > 1 ? rows[n - 1 - k].period : null };
}

/** "Dec 5" for a day. Anything else (an age such as "3 h") is shown as it is. */
export function periodLabel(p: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(p) ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}T00:00:00Z`)) : p;
}

/** One line under the chart when few days have a number. Null when the chart has enough to read. */
export function trendBuildNote(series: { points: { value: number | null }[] }[]): string | null {
  const days = Math.max(0, ...series.map((s) => s.points.filter((p) => p.value !== null).length));
  if (days === 0 || days >= 7) return null;
  return `Trend builds as days pass: ${days} ${days === 1 ? 'day' : 'days'} with numbers so far.`;
}

/** Width in percent of the largest value, for a bar. Nothing for a missing value. */
export function barPct(value: number | null, max: number): number | null {
  if (value === null || max <= 0) return null;
  return Math.max(2, Math.round((value / max) * 100));
}

// ---------- loading ----------

export const SLOW_MS = 3000;
export type Phase = 'skeleton' | 'wait' | 'error' | 'ready' | 'refreshing' | 'refreshing_slow';
/** What a section shows. Under 3 s: a skeleton the same size as the content. Over 3 s: the shared Wait notice. */
export function loadPhase(s: { hasData: boolean; loading: boolean; error: string | null; slow: boolean }): Phase {
  if (s.error) return 'error';
  if (!s.hasData) return s.slow ? 'wait' : 'skeleton';
  if (s.loading) return s.slow ? 'refreshing_slow' : 'refreshing';
  return 'ready';
}

// ---------- drill-down path ----------

export type Crumb = { label: string; href?: string };
export function breadcrumb(parts: { platform?: string | null; campaign?: { id: string; name: string } | null; object?: string | null; metric?: string | null }, keep: Record<string, string | null | undefined> = {}): Crumb[] {
  const out: Crumb[] = [{ label: parts.platform ? platformName(parts.platform) : 'All', href: measureHref('', keep) }];
  if (parts.campaign) out.push({ label: parts.campaign.name, href: measureHref('campaign', { ...keep, id: parts.campaign.id }) });
  if (parts.object) out.push({ label: parts.object });
  if (parts.metric) out.push({ label: parts.metric });
  return out;
}

/** The metric groups on the post page, in order. Anything the registry adds later lands in "More". */
export const FAMILIES: { key: string; label: string; families: string[] }[] = [
  { key: 'reach', label: 'Reach and views', families: ['exposure'] },
  { key: 'engagement', label: 'Engagement', families: ['engagement'] },
  { key: 'video', label: 'Video', families: ['video'] },
  { key: 'growth', label: 'Growth', families: ['growth'] },
  { key: 'paid', label: 'Cost and conversions', families: ['delivery', 'cost', 'conversion'] },
];
export function groupReadings(rs: Reading[]): { label: string; items: Reading[] }[] {
  const known = new Set(FAMILIES.flatMap((f) => f.families));
  const groups = FAMILIES.map((f) => ({ label: f.label, items: rs.filter((r) => f.families.includes(r.family)) }));
  groups.push({ label: 'More', items: rs.filter((r) => !known.has(r.family)) });
  return groups.filter((g) => g.items.length > 0);
}

export const QUALITY: Record<string, string> = { close: '~ close', proxy: 'proxy' };
