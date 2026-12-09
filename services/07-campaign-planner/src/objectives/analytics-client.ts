// The Planner's outbound call to Analytics for the scorecard. It forwards the caller's own token (the Analytics routes
// need marketing_manager), takes an injectable fetch, and never throws: a failure is an answer, not an error.

export interface KpiNumbers {
  /** metric -> card.current of the Analytics /objectives/:id answer. */
  cards: Record<string, { value: number | null; availability: string; reason?: string; as_of?: string; basis?: string; may_double_count?: boolean; n_ok?: number; n_pending?: number }>;
  signups: { total: number; by_source: Record<string, number> };
}

export type AnalyticsAnswer = { ok: true; numbers: KpiNumbers } | { ok: false; message: string };

export interface AnalyticsClient {
  numbers(objectiveId: string, metrics: string[], range: { from: string; to: string }, authorization: string): Promise<AnalyticsAnswer>;
}

const TIMEOUT_MS = 10_000;

export function analyticsClient(baseUrl: string | undefined, f: typeof fetch = fetch): AnalyticsClient {
  return {
    async numbers(objectiveId, metrics, range, authorization) {
      if (!baseUrl) return { ok: false, message: 'Analytics is not configured' };
      const q = new URLSearchParams({ from: range.from, to: range.to });
      if (metrics.length) q.set('metrics', metrics.join(','));
      try {
        const res = await f(`${baseUrl.replace(/\/+$/, '')}/objectives/${encodeURIComponent(objectiveId)}?${q}`, { headers: { authorization }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.status === 404) return { ok: true, numbers: { cards: {}, signups: { total: 0, by_source: {} } } }; // nothing measured for it yet
        if (!res.ok) return { ok: false, message: `Analytics answered ${res.status}` };
        const body: any = await res.json();
        const cards: KpiNumbers['cards'] = {};
        for (const c of Array.isArray(body?.cards) ? body.cards : []) if (c?.metric && c.current) cards[c.metric] = c.current;
        const s = body?.signups;
        return { ok: true, numbers: { cards, signups: { total: Number(s?.total ?? 0), by_source: s?.by_source ?? {} } } };
      } catch (err) {
        return { ok: false, message: `Analytics unreachable: ${(err as Error).name}` };
      }
    },
  };
}
