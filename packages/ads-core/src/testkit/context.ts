import type { UploadContext } from '../creative.js';
import type { ActivateContext, CallGuard, CreateContext, FetchFn, GuardedContext, KillContext, PlatformRef } from '../adapter.js';
import { AdsError } from '../errors.js';
import { idempotencyKey } from '../naming.js';
import type { AdPlan } from '../plan.js';

const noFetch: FetchFn = async () => { throw new Error('test context has no fetch; pass one'); };

export interface TestHarnessContext {
  ctx: CreateContext;
  guard: { calls: Array<{ op: string; plan_id?: string }>; blockAfter: (n: number) => void; block: () => void; allow: () => void };
  refs: PlatformRef[];
}

/** Build contexts for tests: a counting guard that can be switched to refuse, and a ref recorder. */
export function makeTestContext(plan: Pick<AdPlan, 'account' | 'platform'> & Partial<AdPlan>, fetch: FetchFn = noFetch): TestHarnessContext {
  const calls: Array<{ op: string; plan_id?: string }> = [];
  let limit = Infinity;
  const guardFn: CallGuard = async (info) => {
    if (calls.length >= limit) throw new AdsError('disabled', 'ads are disabled', { platform: info.platform, code: 'ads_disabled' });
    calls.push({ op: info.op, plan_id: info.plan_id });
  };
  const refs: PlatformRef[] = [];
  const ctx: CreateContext = {
    fetch, now: () => new Date('2027-01-01T00:00:00Z'), guard: guardFn, account: plan.account,
    idempotencyKey: (u) => idempotencyKey(plan as AdPlan, u),
    onRef: (r) => { refs.push(r); },
  };
  return {
    ctx, refs,
    guard: { calls, blockAfter: (n) => { limit = calls.length + n; }, block: () => { limit = 0; }, allow: () => { limit = Infinity; } },
  };
}

export const asReadContext = (c: CreateContext): GuardedContext => c;
export const killContext = (plan: Pick<AdPlan, 'account'>, fetch: FetchFn = noFetch): KillContext => ({ fetch, now: () => new Date('2027-01-01T00:00:00Z'), account: plan.account });
export const activateContext = (c: CreateContext, goLiveAuditId = 'audit-1'): ActivateContext => ({ ...c, goLiveAuditId });

/** Add the byte reader and byte fetch an uploadCreative needs. Defaults: 8 bytes, and a fetchBytes that throws. */
export function uploadContext(c: CreateContext, deps: Partial<Pick<UploadContext, 'readObject' | 'fetchBytes' | 'credentials'>> = {}): UploadContext {
  return {
    ...c,
    ...(deps.credentials ? { credentials: deps.credentials } : {}),
    readObject: deps.readObject ?? (async () => new Uint8Array(8)),
    fetchBytes: deps.fetchBytes ?? (async () => { throw new Error('test context has no fetchBytes; pass one'); }),
  };
}
