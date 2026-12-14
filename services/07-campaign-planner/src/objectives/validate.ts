// Input checks for objectives, KPIs and media items. DSQL has no CHECK lists, so every word list is checked here.
import { OBJECTIVE_TYPES } from './templates.js';

export const OBJECTIVE_STATUSES = ['draft', 'active', 'paused', 'ended', 'archived'] as const;
export const ITEM_STATES = ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'removed'] as const;
export const ITEM_KINDS = ['image', 'reel'] as const; // 'ad' is modelled, not offered
export const KPI_SOURCES = ['meta_insights', 'signup_events'] as const;
export const KPI_METRICS = ['reach', 'views', 'likes', 'comments', 'shares', 'saves', 'link_clicks', 'signups'] as const;
export const KPI_PERIODS = ['objective', 'week', 'month'] as const;
export const CHANNELS = ['facebook', 'instagram'] as const;
export const MAX_ITEMS_PER_OBJECTIVE = 50;
export const MAX_KPIS = 10;

/** Which source reads which metric. signups come only from signup_events; the rest only from Meta. */
export const sourceFor = (metric: string) => (metric === 'signups' ? 'signup_events' : 'meta_insights');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = (x: unknown) => typeof x === 'string' && DATE_RE.test(x) && !Number.isNaN(Date.parse(x));
const isText = (x: unknown, max: number) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const isObject = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;

export type Parsed<T> = { values: T } | { error: string };

export interface ObjectiveValues {
  name?: string;
  objective_type?: string;
  goal_statement?: string;
  start_date?: string;
  end_date?: string | null;
  status?: string;
  budget_total?: number | null;
}

export function parseObjective(body: any, partial: boolean): Parsed<ObjectiveValues> {
  if (!isObject(body)) return { error: 'Body must be a JSON object' };
  const v: ObjectiveValues = {};
  const need = (k: string) => !partial && body[k] === undefined;
  if (need('name') || (body.name !== undefined && !isText(body.name, 200))) return { error: 'name must be 1-200 characters' };
  if (body.name !== undefined) v.name = body.name.trim();
  if (need('objective_type') || (body.objective_type !== undefined && !OBJECTIVE_TYPES.includes(body.objective_type))) return { error: 'objective_type is not valid' };
  if (body.objective_type !== undefined) v.objective_type = body.objective_type;
  if (need('goal_statement') || (body.goal_statement !== undefined && !isText(body.goal_statement, 500))) return { error: 'goal_statement must be 1-500 characters' };
  if (body.goal_statement !== undefined) v.goal_statement = body.goal_statement.trim();
  if (need('start_date') || (body.start_date !== undefined && !isDate(body.start_date))) return { error: 'start_date must be YYYY-MM-DD' };
  if (body.start_date !== undefined) v.start_date = body.start_date;
  if (body.end_date !== undefined) {
    if (body.end_date !== null && !isDate(body.end_date)) return { error: 'end_date must be YYYY-MM-DD or null (ongoing)' };
    v.end_date = body.end_date;
  }
  if (body.status !== undefined) {
    if (!(OBJECTIVE_STATUSES as readonly string[]).includes(body.status)) return { error: 'status is not valid' };
    v.status = body.status;
  }
  if (body.budget_total !== undefined) {
    if (body.budget_total !== null && !isNum(body.budget_total)) return { error: 'budget_total must be a number or null' };
    v.budget_total = body.budget_total;
  }
  if (v.start_date && v.end_date && v.end_date < v.start_date) return { error: 'end_date must not be before start_date' };
  return { values: v };
}

export interface KpiValues {
  metric: string;
  label: string;
  source: string;
  target_value: number | null;
  target_by: string | null;
  period: string;
  is_primary: boolean;
}

/** A KPI create (all of metric required) or a patch (any subset, returned as given). */
export function parseKpi(body: any, partial: boolean): Parsed<Partial<KpiValues>> {
  if (!isObject(body)) return { error: 'Body must be a JSON object' };
  const v: Partial<KpiValues> = {};
  if (body.metric === undefined ? !partial : !(KPI_METRICS as readonly string[]).includes(body.metric)) return { error: `metric must be one of ${KPI_METRICS.join(', ')}` };
  if (body.metric !== undefined) {
    v.metric = body.metric;
    v.source = sourceFor(body.metric); // the source follows the metric: a client cannot pick a wrong one
  }
  if (body.label !== undefined) {
    if (!isText(body.label, 100)) return { error: 'label must be 1-100 characters' };
    v.label = body.label.trim();
  }
  if (body.target_value !== undefined) {
    if (body.target_value !== null && !isNum(body.target_value)) return { error: 'target_value must be a number or null (track only)' };
    v.target_value = body.target_value;
  }
  if (body.target_by !== undefined) {
    if (body.target_by !== null && !isDate(body.target_by)) return { error: 'target_by must be YYYY-MM-DD or null' };
    v.target_by = body.target_by;
  }
  if (body.period !== undefined) {
    if (!(KPI_PERIODS as readonly string[]).includes(body.period)) return { error: 'period must be objective, week or month' };
    v.period = body.period;
  }
  if (body.is_primary !== undefined) {
    if (typeof body.is_primary !== 'boolean') return { error: 'is_primary must be true or false' };
    v.is_primary = body.is_primary;
  }
  return { values: v };
}

export const validChannels = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((c) => (CHANNELS as readonly string[]).includes(c)) && new Set(x).size === x.length;

/**
 * The rule: Facebook first, Instagram only after Facebook is live. So a post may go to Facebook alone, never to Instagram alone.
 * Checked at save, submit, approve, schedule and fire. The Publisher enforces it again for every real post.
 */
export const instagramWithoutFacebook = (channels: unknown): boolean =>
  Array.isArray(channels) && channels.includes('instagram') && !channels.includes('facebook');
export const FB_REQUIRED_MESSAGE = 'Instagram posts only after Facebook. Add Facebook to this post, or remove Instagram.';
/** Facebook first, whatever order the list was saved in. */
export const facebookFirst = (channels: string[]): string[] => [...channels].sort((a, b) => Number(b === 'facebook') - Number(a === 'facebook'));

/** Only http(s) links, so a tracked link can never be a script or file URL. */
export const isLinkUrl = (x: unknown) => {
  if (typeof x !== 'string' || x.length > 2000) return false;
  try {
    return ['http:', 'https:'].includes(new URL(x).protocol);
  } catch {
    return false;
  }
};
