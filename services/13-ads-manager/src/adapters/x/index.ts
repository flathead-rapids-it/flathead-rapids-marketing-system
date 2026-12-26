import type { AdsAdapter } from '@frys/ads-core';
import { XAdsAdapter } from './adapter.js';
import { secretsTokenStore } from './token-store.js';

export { XAdsAdapter } from './adapter.js';
export type { XAdapterOptions } from './adapter.js';

/**
 * Registry entry. Non-secret switches come from the environment:
 *  - X_ADS_SANDBOX_BASE_URL: sandbox base (default https://ads-api-sandbox.x.com/12). Used only when the ad account env is
 *    'sandbox'. Production always uses https://ads-api.x.com/12, chosen by the account env and never by this variable.
 *  - X_ADS_EXCLUDE_VERIFIED=1: set ONLY after a sandbox test proved NE on LOCATION (see ads-B4-handover.md).
 */
export const createAdapter = (): AdsAdapter =>
  new XAdsAdapter({
    sandboxBaseUrl: process.env.X_ADS_SANDBOX_BASE_URL || undefined,
    exclusionVerified: process.env.X_ADS_EXCLUDE_VERIFIED === '1',
    // Rotated OAuth 2.0 tokens are saved here (ADS_SECRET_NAMES: x, x-sandbox). None when the variable is absent (tests, local).
    tokenStore: secretsTokenStore(JSON.parse(process.env.ADS_SECRET_NAMES || '{}')),
  });
