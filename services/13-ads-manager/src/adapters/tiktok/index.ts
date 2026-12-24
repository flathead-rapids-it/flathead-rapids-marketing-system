import type { AdsAdapter } from '@frys/ads-core';
import { TikTokAdsAdapter } from './adapter.js';

export { TikTokAdsAdapter } from './adapter.js';

/**
 * Registry entry. The token and advertiser id are not read here: the executor passes `access_token` from the
 * `frys/ads/tiktok` secret in ctx.credentials and the advertiser id as ctx.account.platform_account_id.
 * No non-secret switch yet. An expired or revoked token is AdsError('auth'), which the executor turns into needs_auth.
 */
export const createAdapter = (): AdsAdapter => new TikTokAdsAdapter();
