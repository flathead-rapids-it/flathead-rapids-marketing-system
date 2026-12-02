export const OBJECTIVES = ['competitive_registration', 'rec_registration', 'tournament_indoor', 'tournament_outdoor', 'donation', 'awareness'];
export const MEDIA_TYPES = ['free', 'paid', 'both'];
export const CHANNELS = ['facebook', 'instagram'];
export const POST_KINDS = ['image', 'reel'];
export const STATUSES = ['draft', 'pending_approval', 'approved', 'rejected', 'posted'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (x: unknown) => typeof x === 'string' && DATE_RE.test(x) && !Number.isNaN(Date.parse(x));
const isText = (x: unknown) => typeof x === 'string' && x.trim().length > 0;
const isObject = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);

const RULES: Record<string, [required: boolean, ok: (x: any) => boolean, message: string]> = {
  name: [true, (x) => isText(x) && x.length <= 200, 'name must be 1-200 characters'],
  objective: [true, (x) => OBJECTIVES.includes(x), 'objective is not valid'],
  media_type: [true, (x) => MEDIA_TYPES.includes(x), 'media_type is not valid'],
  flight_start: [true, isDate, 'flight_start must be YYYY-MM-DD'],
  flight_end: [true, isDate, 'flight_end must be YYYY-MM-DD'],
  goal_metric: [true, isText, 'goal_metric must be text'],
  goal_value: [true, (x) => typeof x === 'number' && Number.isFinite(x), 'goal_value must be a number'],
  budget_total: [false, (x) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0), 'budget_total must be a number or null'],
  caption: [false, (x) => typeof x === 'string' && x.length <= 2200, 'caption must be text of at most 2200 characters'],
  target_audience: [false, isObject, 'target_audience must be an object'],
  post_kind: [false, (x) => POST_KINDS.includes(x), "post_kind must be 'image' or 'reel'"],
  targets: [
    false,
    (x) => Array.isArray(x) && x.every((c) => CHANNELS.includes(c)) && new Set(x).size === x.length,
    'targets must be facebook and/or instagram',
  ],
};

/** Checks the body of a create (all required fields) or a patch (any subset). Returns column values. */
export function parseInput(body: any, partial: boolean): { values: Record<string, unknown> } | { error: string } {
  if (!isObject(body)) return { error: 'Body must be a JSON object' };
  const values: Record<string, unknown> = {};
  // Column names come from RULES, never from the request.
  for (const [key, [required, ok, message]] of Object.entries(RULES)) {
    if (body[key] === undefined) {
      if (required && !partial) return { error: `${key} is required` };
      continue;
    }
    if (!ok(body[key])) return { error: message };
    values[key] = key === 'target_audience' || key === 'targets' ? JSON.stringify(body[key]) : body[key];
  }
  return { values };
}
