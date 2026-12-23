// Cleaning for the Feedback box. Pure functions (no database, no Express), so they are tested alone.
// The browser sends a context object. Nothing in it is trusted: every field is on a list, has a type, and has a size cap.
// Who sent it, when, and the sign-in roles never come from here: the route takes them from the verified token.

export const STATUSES = ['new', 'triaged', 'actioned', 'wont_do', 'duplicate'] as const;
export type Status = (typeof STATUSES)[number];
export const MOODS = ['bad', 'ok', 'good'] as const;

export const MESSAGE_MAX = 2000;
export const NOTE_MAX = 2000;
export const LINK_MAX = 500;
export const CONTEXT_MAX_BYTES = 24_000;
export const ENTRIES_PER_HOUR = 10;
const LIST_MAX = 20;

/** Control characters (except newline and tab) are dropped, and CR is turned into a newline. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/** Things that look like secrets, wiped from every free-text field: a sign-in token (JWT), "Bearer ...", key=value for secret-ish names, long random strings. */
const SECRETS: [RegExp, string][] = [
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '[removed]'],
  [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [removed]'],
  [/\b(token|access_token|id_token|refresh_token|code|password|passwd|secret|api[_-]?key|authorization|cookie|session|sig|signature|x-amz-[\w-]*)\s*[=:]\s*[^\s&;,]+/gi, '$1=[removed]'],
  [/\b[A-Za-z0-9_-]{40,}\b/g, '[removed]'],
];

const SECRET_PARAMS = /^(token|access_token|id_token|refresh_token|code|state|password|passwd|secret|key|api_?key|auth|authorization|sig|signature|session|sas|jwt|x-amz-.*)$/i;

/** Text with control characters and secret-looking parts removed, trimmed, cut to `max` characters. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  let s = v.replace(/\r\n?/g, '\n').replace(CONTROL, '');
  for (const [re, to] of SECRETS) s = s.replace(re, to);
  s = s.trim();
  return Array.from(s).slice(0, max).join('');
}

/** A page address as path + query. The origin and the #hash are dropped; values of sign-in-like parameters are replaced. */
export function cleanUrl(v: unknown, max = 500): string {
  if (typeof v !== 'string' || v.length > 4000) return '';
  let u: URL;
  try {
    u = new URL(v, 'https://x.invalid');
  } catch {
    return '';
  }
  const q = new URLSearchParams();
  for (const [k, val] of u.searchParams) q.append(k.slice(0, 40), SECRET_PARAMS.test(k) ? '[removed]' : cleanText(val, 80));
  const s = q.toString();
  return cleanText(`${u.pathname}${s ? `?${s}` : ''}`, max);
}

/** An API path for the failed-call list: path only, no query, ids kept. */
const cleanApiPath = (v: unknown): string => cleanUrl(typeof v === 'string' ? v.split('?')[0] : '', 160).split('?')[0];

const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v * 100) / 100)) : null;

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/** Time the browser recorded. Anything that is not a time becomes null. */
const when = (v: unknown): string | null => {
  const t = typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) && t > 1.5e12 && t < 4e12 ? new Date(t).toISOString() : null;
};

const list = (v: unknown): any[] => (Array.isArray(v) ? v.slice(-LIST_MAX) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/**
 * The client context, cleaned. Unknown fields are dropped. Lists keep the newest 20. The whole thing is cut to CONTEXT_MAX_BYTES
 * by dropping the oldest list items first. `serverUserAgent` is what the server itself saw.
 */
export function cleanContext(raw: unknown, serverUserAgent?: string, now = new Date()): Record<string, unknown> {
  const c = obj(raw);
  const pair = (v: unknown) => {
    const o = obj(v);
    return { w: num(o.w, 0, 20000), h: num(o.h, 0, 20000) };
  };
  const conn = obj(c.connection);
  const ctx: Record<string, unknown> = {
    sent_at_server: now.toISOString(),
    client_time: when(c.client_time),
    viewport: pair(c.viewport),
    screen: pair(c.screen),
    dpr: num(c.dpr, 0, 10),
    orientation: cleanText(c.orientation, 30),
    user_agent: cleanText(c.user_agent, 300),
    server_user_agent: cleanText(serverUserAgent, 300),
    language: cleanText(c.language, 20),
    time_zone: cleanText(c.time_zone, 60),
    color_scheme: cleanText(c.color_scheme, 10),
    reduced_motion: bool(c.reduced_motion),
    online: bool(c.online),
    connection: { type: cleanText(conn.type, 20), effective: cleanText(conn.effective, 10), downlink: num(conn.downlink, 0, 10000), rtt: num(conn.rtt, 0, 100000), save_data: bool(conn.save_data) },
    build: cleanText(c.build, 40),
    pages: list(c.pages).map((p) => ({ path: cleanUrl(obj(p).path, 300), at: when(obj(p).at) })),
    api_failures: list(c.api_failures).map((e) => {
      const o = obj(e);
      return { method: cleanText(o.method, 8), path: cleanApiPath(o.path), status: num(o.status, 0, 999), ms: num(o.ms, 0, 600000), at: when(o.at) };
    }),
    errors: list(c.errors).map((e) => ({ kind: cleanText(obj(e).kind, 20), message: cleanText(obj(e).message, 200), at: when(obj(e).at) })),
    console_errors: list(c.console_errors).map((e) => ({ message: cleanText(obj(e).message, 200), at: when(obj(e).at) })),
    clicks: list(c.clicks).map((e) => ({ label: cleanText(obj(e).label, 60), at: when(obj(e).at) })),
    ids: list(c.ids).slice(0, 10).map((e) => ({ name: cleanText(obj(e).name, 20), id: cleanText(obj(e).id, 64) })).filter((e) => e.name && e.id),
  };
  // Over the size cap: drop the oldest items of the biggest lists until it fits.
  const lists = ['pages', 'api_failures', 'errors', 'console_errors', 'clicks'] as const;
  while (Buffer.byteLength(JSON.stringify(ctx)) > CONTEXT_MAX_BYTES) {
    const biggest = lists.map((k) => k).sort((a, b) => (ctx[b] as unknown[]).length - (ctx[a] as unknown[]).length)[0];
    if ((ctx[biggest] as unknown[]).length === 0) return { sent_at_server: ctx.sent_at_server, truncated: true };
    (ctx[biggest] as unknown[]).shift();
  }
  return ctx;
}

export type CleanEntry = { message: string; mood: (typeof MOODS)[number] | null; contact_ok: boolean; page_url: string; route: string; context: Record<string, unknown> };

/** Checks a POST /feedback body. Returns the clean entry, or a message for the 400 answer. */
export function cleanEntry(body: unknown, serverUserAgent?: string): { ok: true; entry: CleanEntry } | { ok: false; message: string } {
  const b = obj(body);
  if (typeof b.message !== 'string') return { ok: false, message: 'Write a few words of feedback first.' };
  if (Array.from(b.message).length > MESSAGE_MAX) return { ok: false, message: `Please keep it under ${MESSAGE_MAX} characters.` };
  const message = cleanText(b.message, MESSAGE_MAX);
  if (!message) return { ok: false, message: 'Write a few words of feedback first.' };
  const mood = b.mood === undefined || b.mood === null || b.mood === '' ? null : (MOODS as readonly unknown[]).includes(b.mood) ? (b.mood as (typeof MOODS)[number]) : undefined;
  if (mood === undefined) return { ok: false, message: 'That mood is not one we know.' };
  const ctx = obj(b.context);
  const page_url = cleanUrl(ctx.page_url);
  return {
    ok: true,
    entry: { message, mood, contact_ok: b.contact_ok === true, page_url, route: cleanText(ctx.route, 200), context: cleanContext(ctx, serverUserAgent) },
  };
}

/** Checks a POST /feedback/:id/actions body. */
export function cleanAction(body: unknown): { ok: true; status: Status; action_taken: string | null; link: string | null } | { ok: false; message: string } {
  const b = obj(body);
  if (!(STATUSES as readonly unknown[]).includes(b.status)) return { ok: false, message: `Status must be one of: ${STATUSES.join(', ')}.` };
  if (typeof b.action_taken === 'string' && Array.from(b.action_taken).length > NOTE_MAX) return { ok: false, message: `Keep the note under ${NOTE_MAX} characters.` };
  const action_taken = cleanText(b.action_taken, NOTE_MAX) || null;
  let link: string | null = null;
  if (typeof b.link === 'string' && b.link.trim()) {
    const t = b.link.trim();
    let u: URL | null = null;
    try {
      u = new URL(t);
    } catch {
      u = null;
    }
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:') || t.length > LINK_MAX || /[\s<>"']/.test(t) || u.username || u.password) {
      return { ok: false, message: 'The link must be a web address starting with https://.' };
    }
    link = u.toString();
  }
  return { ok: true, status: b.status as Status, action_taken, link };
}

/** Text for a LIKE search with its wildcards made plain, to use with ESCAPE '\'. */
export const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);
