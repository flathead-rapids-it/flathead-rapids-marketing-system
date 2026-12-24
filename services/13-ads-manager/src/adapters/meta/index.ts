// Meta paid adapter (B2). The registry (../index.ts) finds this folder and calls createAdapter().
import { MetaAdsAdapter } from './adapter.js';

export { MetaAdsAdapter, metaPlanIssues } from './adapter.js';
export { META_API_VERSION, META_CAPABILITIES } from './constants.js';
export { META_RATE_POLICY, UsageGate, hourlyCallBudget } from './rate.js';

export const createAdapter = () => new MetaAdsAdapter();
