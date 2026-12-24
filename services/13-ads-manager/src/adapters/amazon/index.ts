import type { AdsAdapter } from '@frys/ads-core';
import { AmazonAdsAdapter } from './adapter.js';

export { AmazonAdsAdapter, AMAZON_CREATIVE_REQUIREMENTS } from './adapter.js';
export type { AmazonAdapterOptions } from './adapter.js';

/**
 * Registry entry. The adapter has its OWN switch, off by default:
 *  - AMAZON_ADS_ENABLED=1 turns the adapter on. Off: every call except pause, pauseAll and listActive (the kill path) is refused
 *    before any request. Turn it on only after the owner has Amazon Ads API access, a DSP advertiser account and the secret
 *    `${name}/ads/amazon` filled in (see ads-amazon-handover.md).
 */
export const createAdapter = (): AdsAdapter => new AmazonAdsAdapter({ enabled: process.env.AMAZON_ADS_ENABLED === '1' });
