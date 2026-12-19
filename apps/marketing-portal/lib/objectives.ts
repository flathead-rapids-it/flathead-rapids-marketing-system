// The Objective model in the portal: types, the API calls, and the plain words for states and numbers.
// An Objective is what the club wants to reach. It holds KPIs ("what we measure") and many Posts, Reels and (later) Ads.
// Pure helpers live here so they test in node; the screens are in components/objective/.

import type { MusicCheck } from './reelMusic';
import type { Api } from './api';

export type Channel = 'facebook' | 'instagram';
export type ObjectiveStatus = 'draft' | 'active' | 'paused' | 'ended' | 'archived';
export type ItemState = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'posted' | 'removed';
export type ItemKind = 'image' | 'reel';
export type KpiStatus = 'met' | 'on_track' | 'behind' | 'no_target' | 'pending' | 'unavailable';

export interface Kpi {
  id: string;
  objective_id: string;
  metric: string;
  label: string;
  source: string;
  target_value: number | null;
  target_by: string | null;
  period: 'objective' | 'week' | 'month';
  is_primary: boolean;
  position: number;
}

export interface Objective {
  id: string;
  name: string;
  objective_type: string;
  goal_statement: string;
  start_date: string;
  end_date: string | null;
  status: ObjectiveStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
  kpis?: Kpi[];
  item_count?: number;
  pending_count?: number;
  primary_kpi?: string | null;
}

export interface ItemAsset { item_id: string; asset_variant_id: string; caption: string | null }
export interface ItemReel {
  /** Added by the two GET routes only; all optional (older servers send none). `unknown` = the Reel library could not be read. */
  state?: 'ready' | 'making' | 'failed' | 'missing' | 'unknown';
  status?: string | null;
  error?: string | null;
  title?: string | null;
  duration_ms?: number | null;
  hidden?: boolean;
  missing?: boolean;
  used_in?: number;
  item_id: string;
  render_id: string;
  audio_id: string | null;
  audio_title: string | null;
  audio_artist: string | null;
  audio_duration_ms: number | null;
  audio_volume: number | null;
  video_volume: number | null;
  share_to_feed: boolean;
  cover_ms: number | null;
  is_ai_generated: boolean;
}
/** What PUT and DELETE .../reel answer: the Reel row and the post's new version (use it as expected_updated_at next). */
export type ReelWrite = ItemReel & { item_updated_at?: string };
export interface Item {
  id: string;
  objective_id: string;
  objective_status: ObjectiveStatus;
  kind: ItemKind;
  channels: Channel[];
  caption: string;
  link_url: string | null;
  state: ItemState;
  rejected_reason: string | null;
  approved_by: string | null;
  created_at: string;
  /** Sent by the API with every post; the version check (expected_updated_at) uses it. */
  updated_at?: string;
  assets: ItemAsset[];
  reel: ItemReel | null;
}

export interface ScheduleRow { item_id: string; objective_id: string; channel: Channel; scheduled_at: string; state: string; dry_run: boolean; result?: { message?: string } | null }
/** One schedule row of GET /campaigns/v1/objectives/today: one post on one channel, with what the page shows. */
export interface TodayRow {
  item_id: string;
  channel: Channel;
  objective_id: string;
  objective_name: string;
  objective_status: ObjectiveStatus;
  kind: ItemKind;
  caption_start: string | null;
  item_state: ItemState;
  photo_variant_id: string | null;
  scheduled_at: string;
  state: 'scheduled' | 'firing' | 'done' | 'failed' | 'unknown' | 'cancelled';
  dry_run: boolean;
  fired_at: string | null;
  result: { code?: string; message?: string; held?: boolean } | null;
  updated_at: string;
  /** Needs-you rows only: true for a post held while its objective was paused. */
  held?: boolean;
}
export interface TodayView { needs_you: TodayRow[]; next_up: TodayRow[]; just_posted: TodayRow[]; pending_count: number; truncated: boolean; version: string }

export interface HistoryRow { item_id: string | null; action: string; actor: string; reason: string | null; created_at: string }
export interface Template { key: string; label: string; objective_type: string; hint: string; ongoing: boolean; kpis: { metric: string; label: string; is_primary?: boolean }[] }

export interface ScoreCard {
  kpi_id: string;
  metric: string;
  label: string;
  is_primary: boolean;
  period: string;
  value: number | null;
  target: number | null;
  target_by: string | null;
  pct: number | null;
  status: KpiStatus;
  availability: string;
  as_of: string | null;
  note?: string;
  may_double_count?: boolean;
  by_source?: Record<string, number>;
  error?: string;
}
export interface Scorecard { objective_id: string; as_of_day: string; analytics_ok: boolean; data: ScoreCard[] }

export interface ItemNumbers { item_id: string; kind: ItemKind; channels: Channel[]; state: ItemState; caption: string; n_objects: number; metrics: Record<string, { value: number | null; availability: string; may_double_count?: boolean }> }
export interface SignupsView { range: { from: string; to: string }; total: number; by_source: Record<string, number>; daily: { day: string; value: number }[]; recent: { id: string; item_id: string | null; source: string; quantity: number; occurred_on: string; created_at: string }[] }

const enc = encodeURIComponent;
const P = '/campaigns/v1/objectives';
const A = '/analytics/v1/objectives';

/** All the calls of the Objective screens. `api.request` is the shared fetch with the sign-in token. */
export function objectivesApi(api: Pick<Api, 'request'>) {
  const r = api.request;
  return {
    /** shortcut: no If-None-Match header. API Gateway CORS allows only authorization and content-type, so a custom header would fail the preflight. The browser revalidates by itself (ETag, no-cache); the page compares `version`. */
    today: (objectiveId?: string | null) => r<TodayView>('GET', `${P}/today${objectiveId ? `?objective_id=${enc(objectiveId)}` : ''}`),
    templates: () => r<{ data: Template[] }>('GET', `${P}/templates`),
    list: (query = '') => r<{ data: Objective[]; total: number }>('GET', `${P}${query ? `?${query}` : ''}`),
    get: (id: string) => r<Objective>('GET', `${P}/${enc(id)}`),
    create: (body: object) => r<Objective>('POST', P, body),
    update: (id: string, patch: object) => r<Objective>('PATCH', `${P}/${enc(id)}`, patch),
    remove: (id: string) => r<unknown>('DELETE', `${P}/${enc(id)}`),
    addKpi: (id: string, body: object) => r<Kpi>('POST', `${P}/${enc(id)}/kpis`, body),
    updateKpi: (id: string, kpiId: string, patch: object) => r<Kpi>('PATCH', `${P}/${enc(id)}/kpis/${enc(kpiId)}`, patch),
    removeKpi: (id: string, kpiId: string) => r<unknown>('DELETE', `${P}/${enc(id)}/kpis/${enc(kpiId)}`),
    history: (id: string) => r<{ data: HistoryRow[] }>('GET', `${P}/${enc(id)}/history`),
    scorecard: (id: string) => r<Scorecard>('GET', `${P}/${enc(id)}/scorecard`),

    items: (id: string) => r<{ data: Item[] }>('GET', `${P}/${enc(id)}/items`),
    item: (id: string, itemId: string) => r<Item>('GET', `${P}/${enc(id)}/items/${enc(itemId)}`),
    createItem: (id: string, body: object) => r<Item>('POST', `${P}/${enc(id)}/items`, body),
    updateItem: (id: string, itemId: string, patch: object) => r<Item>('PATCH', `${P}/${enc(id)}/items/${enc(itemId)}`, patch),
    deleteItem: (id: string, itemId: string) => r<unknown>('DELETE', `${P}/${enc(id)}/items/${enc(itemId)}`),
    addPhoto: (id: string, itemId: string, variantId: string) => r<ItemAsset>('POST', `${P}/${enc(id)}/items/${enc(itemId)}/assets`, { asset_variant_id: variantId }),
    removePhoto: (id: string, itemId: string, variantId: string) => r<unknown>('DELETE', `${P}/${enc(id)}/items/${enc(itemId)}/assets/${enc(variantId)}`),
    setReel: (id: string, itemId: string, renderId: string) => r<unknown>('PUT', `${P}/${enc(id)}/items/${enc(itemId)}/reel`, { render_id: renderId }),
    /** Saves the music of a draft Reel post. PUT replaces the row: build the body with reelMusicBody. */
    putReel: (id: string, itemId: string, body: object, opts?: { confirm?: boolean }) =>
      r<ReelWrite>('PUT', `${P}/${enc(id)}/items/${enc(itemId)}/reel${opts?.confirm ? '?confirm=1' : ''}`, body),
    /** Draft only. Answers the removed row (PUT it back with restoreBody for Undo) and the post's new version. */
    removeReel: (id: string, itemId: string, expectedUpdatedAt?: string) =>
      r<ReelWrite>('DELETE', `${P}/${enc(id)}/items/${enc(itemId)}/reel${expectedUpdatedAt ? `?expected_updated_at=${enc(expectedUpdatedAt)}` : ''}`),
    /** One practice container at Instagram. Never posts. */
    musicCheck: (id: string, itemId: string) => r<MusicCheck>('POST', `${P}/${enc(id)}/items/${enc(itemId)}/music-check`),
    step: (id: string, itemId: string, action: 'submit' | 'approve' | 'reject' | 'withdraw' | 'revise' | 'remove', body?: object) =>
      r<Item>('POST', `${P}/${enc(id)}/items/${enc(itemId)}/${action}`, body),
    itemHistory: (id: string, itemId: string) => r<{ data: HistoryRow[] }>('GET', `${P}/${enc(id)}/items/${enc(itemId)}/history`),
    schedule: (id: string, itemId: string) => r<{ data: ScheduleRow[] }>('GET', `${P}/${enc(id)}/items/${enc(itemId)}/schedule`),
    setSchedule: (id: string, itemId: string, times: Record<string, string>, dryRun: boolean) =>
      r<{ data: ScheduleRow[] }>('PUT', `${P}/${enc(id)}/items/${enc(itemId)}/schedule`, { times, dry_run: dryRun }),
    cancelSchedule: (id: string, itemId: string) => r<{ data: ScheduleRow[] }>('DELETE', `${P}/${enc(id)}/items/${enc(itemId)}/schedule`),
    dismissSchedule: (id: string, itemId: string) => r<{ data: ScheduleRow[] }>('POST', `${P}/${enc(id)}/items/${enc(itemId)}/schedule/dismiss`, {}),
    postNow: (id: string, itemId: string, dryRun: boolean) =>
      r<{ results: Record<string, string>; data: ScheduleRow[] }>('POST', `${P}/${enc(id)}/items/${enc(itemId)}/post-now`, { dry_run: dryRun }),

    itemNumbers: (id: string) => r<{ data: ItemNumbers[] }>('GET', `${A}/${enc(id)}/items`),
    signups: (id: string) => r<SignupsView>('GET', `${A}/${enc(id)}/signups`),
    addSignups: (id: string, body: { quantity: number; occurred_on: string; item_id?: string }) => r<unknown>('POST', `${A}/${enc(id)}/signups`, body),
    removeSignup: (id: string, signupId: string) => r<unknown>('DELETE', `${A}/${enc(id)}/signups/${enc(signupId)}`),
  };
}

// ---- words ---------------------------------------------------------------------------------

export const STATUS_LABEL: Record<ObjectiveStatus, string> = { draft: 'Draft', active: 'Active', paused: 'Paused', ended: 'Ended', archived: 'Archived' };
/**
 * The ONE word for where an objective is, used by the list card, the header and the Next step box.
 * `stageLabel` is STAGE_LABEL[stage] (objectiveFlow imports this file, so it is passed in). A finished objective says
 * Ended or Archived, not "Done". "Active" is not a word anyone sees: a running objective shows its stage (Planning, Live...).
 */
export function objectiveWord(status: ObjectiveStatus, stageLabel: string): string {
  return status === 'ended' ? 'Ended' : status === 'archived' ? 'Archived' : stageLabel;
}

export type ChipTone = 'green' | 'amber' | 'grey';
/** Green for running, amber for paused, grey for everything else. Never blue: blue is for the one button. */
export const objectiveTone = (status: ObjectiveStatus, word: string): ChipTone =>
  status === 'paused' ? 'amber' : status === 'active' && word === 'Live' ? 'green' : 'grey';

export const CHIP_CLASS: Record<ChipTone, string> = {
  green: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100',
  amber: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  grey: 'bg-neutral-100 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100',
};

const ZONE = 'America/Denver';
/** "Dec 1, 2026" from a date-only value (2026-12-01) or a moment. A date-only value is never shifted by the time zone. */
export function plainDate(v: string | null | undefined): string {
  if (!v) return '';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const d = new Date(dateOnly ? `${v}T12:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: dateOnly ? 'UTC' : ZONE });
}
/** "Dec 13, 2026, 6:36 AM Denver time": the exact moment, for a hover or focus hint. */
export function exactTime(iso: string | null | undefined): string {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: ZONE })} Denver time`;
}
/** "Dec 1, 2026 to Dec 31, 2026" or "Starts Dec 1, 2026, no end date". */
export function rangeText(start: string, end: string | null): string {
  return end ? `${plainDate(start)} to ${plainDate(end)}` : `Starts ${plainDate(start)}, no end date`;
}
/** Bar fill 0 to 100. An empty bar stays empty (0), never full. */
export function fillPct(done: number, total: number): number {
  return total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
}

export const ITEM_STATE_LABEL: Record<ItemState, string> = { draft: 'Draft', pending_approval: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', posted: 'Posted', removed: 'Removed' };
export const KIND_LABEL: Record<ItemKind, string> = { image: 'Post', reel: 'Reel' };
/**
 * Facebook first: Instagram posts only after Facebook, so Instagram never goes alone. Ticking Instagram ticks Facebook too,
 * and unticking Facebook unticks Instagram. The server refuses Instagram without Facebook (FB_REQUIRED).
 */
export function toggleChannel(list: Channel[], c: Channel): Channel[] {
  if (list.includes(c)) return c === 'facebook' ? [] : list.filter((x) => x !== c);
  return c === 'instagram' ? ['facebook', 'instagram'] : [...list, c];
}
export const FACEBOOK_FIRST_NOTE = 'Facebook posts first. Instagram posts after Facebook is live.';

export const CHANNEL_LABEL: Record<Channel, string> = { facebook: 'Facebook', instagram: 'Instagram' };
export const CAPTION_MAX = 2200;

/** What each KPI status says on a card. */
export const KPI_STATUS_LABEL: Record<KpiStatus, string> = {
  met: 'Target met', on_track: 'On track', behind: 'Behind', no_target: 'No target set', pending: 'Still settling', unavailable: 'Not available',
};

/** The next steps an Objective offers, from its status. */
export function statusActions(status: ObjectiveStatus): { to: ObjectiveStatus; label: string }[] {
  switch (status) {
    case 'draft': return [{ to: 'active', label: 'Start' }, { to: 'archived', label: 'Archive' }];
    case 'active': return [{ to: 'paused', label: 'Pause' }, { to: 'ended', label: 'End' }];
    case 'paused': return [{ to: 'active', label: 'Resume' }, { to: 'ended', label: 'End' }];
    case 'ended': return [{ to: 'archived', label: 'Archive' }];
    default: return [];
  }
}

/** What a person may do to an item. Approve and reject are for admins only (the API checks again). */
export function itemActions(state: ItemState, admin: boolean, objectiveStatus: ObjectiveStatus): string[] {
  const open = objectiveStatus !== 'ended' && objectiveStatus !== 'archived';
  switch (state) {
    case 'draft': return open ? ['edit', 'submit', 'delete'] : [];
    case 'pending_approval': return admin ? ['approve', 'reject', 'withdraw'] : ['withdraw'];
    case 'approved': return open ? ['schedule', 'post', 'revise'] : [];
    case 'rejected': return open ? ['revise'] : [];
    case 'posted': return ['remove'];
    default: return [];
  }
}

/** The value of a KPI card in plain text. A missing value is a dash, never 0. */
export function valueText(v: number | null): string {
  return v === null || v === undefined ? '—' : new Intl.NumberFormat('en-US').format(v);
}

/** "40% of 100" or "No target". */
export function targetText(c: Pick<ScoreCard, 'target' | 'pct' | 'target_by'>): string {
  if (c.target === null) return 'No target';
  const pct = c.pct === null ? '' : `${Math.round(c.pct * 100)}% of `;
  return `${pct}${valueText(c.target)}${c.target_by ? ` by ${c.target_by}` : ''}`;
}

/**
 * The status line under a KPI number. A card with no number says so in plain words and keeps the target
 * apart ("Target: 930 a week"), so a bare target is never read as the result.
 */
export function kpiLine(c: Pick<ScoreCard, 'status' | 'target' | 'pct' | 'target_by' | 'period'>): string {
  if (c.status !== 'unavailable') return `${KPI_STATUS_LABEL[c.status]}. ${targetText(c)}`;
  const per = c.period === 'week' ? ' a week' : c.period === 'month' ? ' a month' : '';
  const target = c.target === null ? '' : ` Target: ${valueText(c.target)}${per}${c.target_by ? ` by ${c.target_by}` : ''}.`;
  return `No number yet. Meta has not sent numbers for this yet. They show up a few hours after a post goes live.${target}`;
}

/** Bar width 0 to 100 for a card. No bar without a target. */
export function barPct(c: Pick<ScoreCard, 'target' | 'pct'>): number | null {
  return c.target === null || c.pct === null ? null : Math.max(0, Math.min(100, Math.round(c.pct * 100)));
}

export const slug = (s: string, max = 40) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'objective';

/**
 * The long tracked link for a Post: the landing page plus utm_source (the channel), utm_medium, utm_campaign (the
 * Objective) and utm_content (the last 8 characters of the Post id). Not shortened. Null when there is no valid link.
 */
export function trackedLink(linkUrl: string | null | undefined, o: { name: string }, itemId: string, channel: Channel): string | null {
  if (!linkUrl) return null;
  try {
    const u = new URL(linkUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.searchParams.set('utm_source', channel);
    u.searchParams.set('utm_medium', 'social');
    u.searchParams.set('utm_campaign', slug(o.name));
    u.searchParams.set('utm_content', itemId.slice(-8).toLowerCase());
    return u.toString();
  } catch {
    return null;
  }
}

/** Plain words for an error from the Objective calls. */
export function objErrorText(e: unknown, fallback = 'That did not work. Try again.'): string {
  const m = (e as { message?: string } | null)?.message;
  return typeof m === 'string' && m ? m : fallback;
}

export const todayISO = (now = new Date()): string => now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** A number typed in a box: whole, 0 or more. Empty means no target (null). Anything else is undefined (invalid). */
export function parseTarget(text: string): number | null | undefined {
  const t = text.trim().replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && /^\d+(\.\d+)?$/.test(t) ? n : undefined;
}

/** Problems with a new Objective form. Empty text = fine. */
export function newObjectiveProblem(f: { name: string; goal: string; start: string; end: string; ongoing: boolean }): string {
  if (!f.name.trim()) return 'Give the objective a name.';
  if (!f.goal.trim()) return 'Say what you want to reach.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.start)) return 'Pick a start date.';
  if (!f.ongoing && !/^\d{4}-\d{2}-\d{2}$/.test(f.end)) return 'Pick an end date, or choose "No end date".';
  if (!f.ongoing && f.end < f.start) return 'The end date is before the start date.';
  return '';
}
