// What the portal remembers in the browser so a Feedback entry can explain itself: the last pages, clicks, errors and failed
// calls. Module-level on purpose: the Shell remounts on every page, this memory must not. It lives in memory only (never
// saved to disk) and is sent only when the person presses Send.
//
// NOT recorded, ever: tokens, headers, request or response bodies, cookies, anything typed into a field, a field's value,
// full captions. A click is recorded as the label of the button or link, cut to 40 characters.
// The server cleans and caps everything again (services/01-identity/src/feedback.ts). Nothing here is trusted there.

export const KEEP = 20;
const LABEL_MAX = 40;
const MESSAGE_MAX = 200;

type Stamped<T> = T & { at: string };
type Lists = {
  pages: Stamped<{ path: string }>[];
  api_failures: Stamped<{ method: string; path: string; status: number; ms: number }>[];
  errors: Stamped<{ kind: string; message: string }>[];
  console_errors: Stamped<{ message: string }>[];
  clicks: Stamped<{ label: string }>[];
};

const lists: Lists = { pages: [], api_failures: [], errors: [], console_errors: [], clicks: [] };

function push<K extends keyof Lists>(k: K, item: Omit<Lists[K][number], 'at'>) {
  const l = lists[k] as unknown[];
  l.push({ ...item, at: new Date().toISOString() });
  if (l.length > KEEP) l.splice(0, l.length - KEEP);
}

/** Text made safe to keep: secret-looking parts removed, one line, cut short. */
export function scrub(v: unknown, max = MESSAGE_MAX): string {
  let s = typeof v === 'string' ? v : v instanceof Error ? `${v.name}: ${v.message}` : '';
  s = s
    .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '[removed]')
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [removed]')
    .replace(/\b(token|access_token|id_token|refresh_token|code|password|secret|api[_-]?key|authorization|cookie|sig|signature)\s*[=:]\s*[^\s&;,]+/gi, '$1=[removed]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[removed]')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, max);
}

/** The path of an API call without its query string (a query can carry search words). */
export const apiPath = (p: string): string => scrub(p.split('?')[0], 160);

export function recordPage(path: string): void {
  if (lists.pages.at(-1)?.path === path) return;
  push('pages', { path });
}

/** A call that failed (network error or a non-2xx answer). Method, path, status and how long. No body, no header. */
export function recordApiFailure(method: string, path: string, status: number, ms: number): void {
  push('api_failures', { method, path: apiPath(path), status, ms: Math.round(ms) });
}

const CLICKABLE = 'button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], summary, input, select, label';

/** What a click was on: "button: Save", "link: Library". Never a field's value, never long text. Exported for tests. */
export function clickLabel(el: Element | null): string {
  const t = el?.closest?.(CLICKABLE);
  if (!t) return '';
  if (t.closest('[data-feedback-ui]')) return '';
  const tag = t.tagName.toLowerCase();
  const kind = tag === 'a' ? 'link' : tag === 'input' || tag === 'select' ? `${tag}${(t as HTMLInputElement).type ? ` ${(t as HTMLInputElement).type}` : ''}` : t.getAttribute('role') ?? tag;
  const aria = t.getAttribute('aria-label');
  // A field is named by its label, never by what is typed in it.
  const field = tag === 'input' || tag === 'select' || tag === 'textarea';
  const own = field ? t.getAttribute('name') ?? t.getAttribute('placeholder') ?? '' : (t as HTMLElement).innerText ?? t.textContent ?? '';
  const text = scrub(aria ?? own, 200);
  // A card with a long caption is not named by its text.
  const label = text.length > LABEL_MAX ? (aria ? text.slice(0, LABEL_MAX) : '(long text)') : text;
  return `${kind}: ${label}`.trim();
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Object ids on screen, taken from the address: query values and path parts that are ids (asset, post, objective, reel ...). */
export function idsFromAddress(pathname: string, search: string): { name: string; id: string }[] {
  const out: { name: string; id: string }[] = [];
  for (const [k, v] of new URLSearchParams(search)) {
    for (const m of v.match(UUID) ?? []) out.push({ name: k.slice(0, 20), id: m });
  }
  for (const m of pathname.match(UUID) ?? []) out.push({ name: 'path', id: m });
  return out.slice(0, 10);
}

let started = false;

/** Starts remembering. Safe to call on every page: it installs its listeners once. */
export function startRecording(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('error', (e) => push('errors', { kind: 'error', message: scrub(e.message) }));
  window.addEventListener('unhandledrejection', (e) => push('errors', { kind: 'promise', message: scrub(e.reason instanceof Error ? e.reason : String(e.reason ?? '')) }));
  document.addEventListener(
    'click',
    (e) => {
      const label = clickLabel(e.target instanceof Element ? e.target : null);
      if (label) push('clicks', { label });
    },
    true,
  );
  const original = console.error;
  console.error = (...args: unknown[]) => {
    push('console_errors', { message: scrub(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : '')).join(' ')) });
    original.apply(console, args as []);
  };
}

type Conn = { type?: string; effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean };

/** Everything the browser can say about itself right now, plus the remembered lists. */
export function snapshot(): Record<string, unknown> {
  const w = window;
  const n = navigator as Navigator & { connection?: Conn };
  const c = n.connection;
  const mq = (q: string) => w.matchMedia?.(q).matches ?? false;
  return {
    client_time: new Date().toISOString(),
    page_url: `${w.location.pathname}${w.location.search}`,
    route: w.location.pathname,
    viewport: { w: w.innerWidth, h: w.innerHeight },
    screen: { w: w.screen?.width, h: w.screen?.height },
    dpr: w.devicePixelRatio,
    orientation: w.screen?.orientation?.type ?? (w.innerHeight >= w.innerWidth ? 'portrait' : 'landscape'),
    user_agent: n.userAgent,
    language: n.language,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    color_scheme: mq('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    reduced_motion: mq('(prefers-reduced-motion: reduce)'),
    online: n.onLine,
    connection: c ? { type: c.type, effective: c.effectiveType, downlink: c.downlink, rtt: c.rtt, save_data: c.saveData } : {},
    build: process.env.NEXT_PUBLIC_BUILD ?? 'dev',
    pages: [...lists.pages],
    api_failures: [...lists.api_failures],
    errors: [...lists.errors],
    console_errors: [...lists.console_errors],
    clicks: [...lists.clicks],
    ids: idsFromAddress(w.location.pathname, w.location.search),
  };
}

/** For tests. */
export function resetRecording(): void {
  for (const k of Object.keys(lists) as (keyof Lists)[]) (lists[k] as unknown[]).length = 0;
}
export const recorded = (): Lists => lists;
