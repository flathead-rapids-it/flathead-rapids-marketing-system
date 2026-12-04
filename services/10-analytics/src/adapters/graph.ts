// Read-only Meta Graph client for the collector. GET only. fetch is injected so tests use recorded responses.
// The token goes in the Authorization header, never in a URL, a log or an error (pattern of services/08-channel-publisher/src/graph.ts).

export type FetchFn = typeof fetch;

export class GraphError extends Error {
  constructor(
    message: string,
    readonly kind: 'api' | 'auth' | 'network',
    readonly status?: number,
    readonly code?: number,
    readonly subcode?: number,
    /** Seconds to wait, from Retry-After or Meta's estimated_time_to_regain_access. */
    readonly retryAfterS?: number
  ) {
    super(message);
  }
}

export interface Graph {
  readonly version: string;
  /** Calls made so far in this run (counted when sent, failed or not). */
  calls: number;
  /** Highest usage percent seen in the rate-limit headers this run. */
  usagePct: number;
  /** Highest call_count percent in X-App-Usage / X-Business-Use-Case-Usage this run (logged to tune limits; not a stop rule). */
  appCallPct: number;
  bucCallPct: number;
  /** Largest "regain access" wait Meta reported, in seconds. */
  regainAfterS: number;
  get(path: string, query?: Record<string, string>, token?: string): Promise<any>;
  /** Page token derived from the system token. Held in memory for the run only. */
  pageToken(pageId: string): Promise<string>;
}

export interface GraphConfig {
  fetch: FetchFn;
  systemToken: string;
  version: string;
  timeoutMs?: number;
}

const BASE = 'https://graph.facebook.com';

/** x-business-use-case-usage and x-app-usage: the biggest percent in either, and any regain wait (minutes to seconds). */
export function parseUsage(headers: { get(name: string): string | null } | undefined): { pct: number; regainS: number } {
  let pct = 0;
  let regainS = 0;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const scan = (o: any) => {
    if (!o || typeof o !== 'object') return;
    pct = Math.max(pct, num(o.call_count), num(o.total_time), num(o.total_cputime));
    regainS = Math.max(regainS, num(o.estimated_time_to_regain_access) * 60);
  };
  for (const name of ['x-business-use-case-usage', 'x-app-usage']) {
    const raw = headers?.get(name);
    if (!raw) continue;
    try {
      const j = JSON.parse(raw);
      if (Array.isArray(j) || typeof j.call_count === 'number') scan(j);
      for (const v of Object.values(j)) (Array.isArray(v) ? v : [v]).forEach(scan);
    } catch {
      /* a header we cannot read is no signal */
    }
  }
  return { pct, regainS };
}

/** The call_count percent alone, from each header. Logged so the limits can be tuned from real numbers. */
export function parseCallCounts(headers: { get(name: string): string | null } | undefined): { app: number; buc: number } {
  const out = { app: 0, buc: 0 };
  const read = (name: string, key: 'app' | 'buc') => {
    const raw = headers?.get(name);
    if (!raw) return;
    try {
      const walk = (o: any) => {
        if (!o || typeof o !== 'object') return;
        if (typeof o.call_count === 'number' && Number.isFinite(o.call_count)) out[key] = Math.max(out[key], o.call_count);
        else for (const v of Object.values(o)) walk(v);
      };
      walk(JSON.parse(raw));
    } catch {
      /* unreadable header: no signal */
    }
  };
  read('x-app-usage', 'app');
  read('x-business-use-case-usage', 'buc');
  return out;
}

export function createGraph(cfg: GraphConfig): Graph {
  const timeoutMs = cfg.timeoutMs ?? 10_000;
  const scrub = (s: string) => s.split(cfg.systemToken).join('[token]');
  let page: { id: string; token: string } | undefined;

  const g: Graph = {
    version: cfg.version,
    calls: 0,
    usagePct: 0,
    appCallPct: 0,
    bucCallPct: 0,
    regainAfterS: 0,

    async get(path, query = {}, token = cfg.systemToken) {
      g.calls++;
      const qs = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
      let res: Response;
      try {
        res = await cfg.fetch(`${BASE}/${cfg.version}${path}${qs}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new GraphError(`Meta did not answer: ${(err as Error).name}`, 'network');
      }
      const u = parseUsage(res.headers);
      g.usagePct = Math.max(g.usagePct, u.pct);
      const cc = parseCallCounts(res.headers);
      g.appCallPct = Math.max(g.appCallPct, cc.app);
      g.bucCallPct = Math.max(g.bucCallPct, cc.buc);
      g.regainAfterS = Math.max(g.regainAfterS, u.regainS);
      let json: any;
      try {
        json = await res.json();
      } catch {
        json = undefined;
      }
      const e = json?.error;
      if (e) {
        const code = typeof e.code === 'number' ? e.code : undefined;
        throw new GraphError(
          scrub(`Meta error ${code ?? res.status}${e.error_subcode ? `/${e.error_subcode}` : ''}: ${e.message ?? 'unknown'}`),
          code === 190 ? 'auth' : 'api',
          res.status,
          code,
          typeof e.error_subcode === 'number' ? e.error_subcode : undefined,
          u.regainS || Number(res.headers?.get('retry-after')) || undefined
        );
      }
      if (!res.ok || json === undefined) throw new GraphError(`Meta replied HTTP ${res.status}`, 'network', res.status);
      return json;
    },

    async pageToken(pageId) {
      if (page?.id === pageId) return page.token;
      const j = await g.get(`/${pageId}`, { fields: 'access_token' });
      if (typeof j.access_token !== 'string' || !j.access_token) throw new GraphError('Meta gave no Page access for this system user', 'api');
      page = { id: pageId, token: j.access_token };
      return page.token;
    },
  };
  return g;
}
