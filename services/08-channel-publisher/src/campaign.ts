// A real post must prove an approved campaign. The Planner is asked with the caller's own token,
// so the Planner's own role rules apply. Any doubt refuses the post (fail closed).
import type { FetchFn } from './graph.js';

/** An error that maps straight to an HTTP answer. */
export class PolicyError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const TIMEOUT_MS = 10_000;

async function get(f: FetchFn, url: string, authorization: string): Promise<any> {
  let res: Response;
  try {
    res = await f(url, { headers: { authorization }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new PolicyError(502, 'PLANNER_UNREACHABLE', 'Could not check the campaign with the Planner. Nothing was posted.');
  }
  if (res.status === 404) throw new PolicyError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
  if (res.status === 401 || res.status === 403) throw new PolicyError(403, 'FORBIDDEN', 'The Planner did not allow this caller to read the campaign');
  if (!res.ok) throw new PolicyError(502, 'PLANNER_ERROR', `Planner answered ${res.status}. Nothing was posted.`);
  return res.json().catch(() => null);
}

export interface Approval {
  campaignId: string;
  caption: string;
  variantIds: string[];
  targets: string[];
}

/** Throws PolicyError unless the campaign is approved and the request matches it exactly. */
export async function requireApproval(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: Approval
): Promise<void> {
  if (!plannerUrl) throw new PolicyError(503, 'NOT_CONFIGURED', 'Approval check is not configured (PLANNER_API_URL). Real posts are refused.');
  if (!authorization) throw new PolicyError(401, 'UNAUTHORIZED', 'Missing token');
  const base = `${plannerUrl.replace(/\/+$/, '')}/campaigns/${encodeURIComponent(req.campaignId)}`;
  const c = await get(f, base, authorization);
  if (!c || c.id !== req.campaignId) throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  if (c.status !== 'approved') throw new PolicyError(409, 'NOT_APPROVED', `Campaign is ${String(c.status)}; only an approved campaign can be posted`);
  if (c.caption !== req.caption) throw new PolicyError(422, 'MISMATCH', 'Caption does not match the approved campaign');
  const campaignTargets: unknown = c.targets;
  if (!Array.isArray(campaignTargets) || !req.targets.every((t) => campaignTargets.includes(t))) {
    throw new PolicyError(422, 'MISMATCH', 'Targets are not all approved for this campaign');
  }
  const a = await get(f, `${base}/assets`, authorization);
  const approved: string[] = Array.isArray(a?.data) ? a.data.map((r: any) => String(r.asset_variant_id).toLowerCase()) : [];
  const asked = req.variantIds.map((v) => v.toLowerCase());
  if (!approved.length || approved.length !== asked.length || !asked.every((v) => approved.includes(v))) {
    throw new PolicyError(422, 'MISMATCH', 'Images do not match the approved campaign');
  }
}
