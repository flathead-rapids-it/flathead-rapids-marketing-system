// Google Ads adapter (Demand Gen, serves on YouTube). The registry loads it through createAdapter().
import { GoogleAdsAdapter } from './adapter.js';

export { GoogleAdsAdapter, CAPABILITIES, CHANNELS } from './adapter.js';
export { OpsBudget, MemoryOpsLedger, DEFAULT_OPS_POLICY } from './ops.js';
export type { OpsLedger, OpsPolicy } from './ops.js';
export { YouTubeUploader, YouTubeQuota } from './youtube/index.js';

export const createAdapter = (): GoogleAdsAdapter => new GoogleAdsAdapter();
