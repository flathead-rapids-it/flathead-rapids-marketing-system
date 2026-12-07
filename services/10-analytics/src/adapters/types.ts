// Adapter contract (design section 6), cut to what the Meta adapters need. Paid-media parts arrive with their adapters.
import type { NativeObs } from '../core/types.js';
import type { Graph } from './graph.js';

export interface MeasObject {
  id: string;
  platformObjectId: string;
  objectType: string;
  publishedAt: Date | null;
  fetchStage: number;
}

/** A post found on the platform account, whoever made it. */
export interface DiscoveredObject {
  platformObjectId: string;
  objectType: string;
  publishedAt: Date | null;
  title?: string;
  permalink?: string;
  durationS?: number;
  attrs?: Record<string, unknown>;
}

export interface DiscoverAccount {
  /** Page id (Facebook) or Instagram user id. */
  platformAccountId: string;
}

export interface FetchResult {
  obs: NativeObs[];
  curves?: { curve: string; points: [number, number][] }[];
  /** The API answers, written to S3 as they came. */
  raw: unknown;
}

export interface RateLimitPolicy {
  /** Our own ceiling for Graph calls in one run, far under the platform's. */
  maxCallsPerRun: number;
  /** Stop the run when the usage header shows this percent. */
  stopAtUsagePct: number;
}

/** 'stories' = only the Instagram Stories edge (hourly); 'posts' = feed, Reels and Page posts (every 6 h); default 'all'. */
export type DiscoverScope = 'all' | 'stories' | 'posts';

/** Window and limits for a one-off backfill listing. `until` is exclusive. Defaults are the normal run's. */
export interface DiscoverOptions {
  until?: Date;
  pageSize?: number;
  stopAtUsagePct?: number;
  maxCalls?: number;
}

export type ErrorKind = 'auth' | 'rate' | 'transient' | 'permanent';

export interface PlatformAdapter {
  readonly platform: string;
  readonly side: 'organic' | 'paid' | 'messaging';
  readonly rateLimit: RateLimitPolicy;
  readonly settlingHours: number;
  /** Next fetch for an object of this age. null = stop (the object has ended). */
  schedule(obj: { objectType: string; ageHours: number; stage: number }): { delayHours: number; nextStage: number } | null;
  /** Posts on the account made since this date, including ones made outside this system. GET only, paged. */
  discover?(account: DiscoverAccount, since: Date, g: Graph, scope?: DiscoverScope, opts?: DiscoverOptions): Promise<DiscoveredObject[]>;
  /** Every metric asked for is classified, even when the answer is empty. */
  fetchObject(obj: MeasObject, g: Graph): Promise<FetchResult>;
  classify(err: unknown): { kind: ErrorKind; retryAfterS?: number };
}
