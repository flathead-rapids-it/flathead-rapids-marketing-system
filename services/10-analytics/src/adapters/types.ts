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

export type ErrorKind = 'auth' | 'rate' | 'transient' | 'permanent';

export interface PlatformAdapter {
  readonly platform: string;
  readonly side: 'organic' | 'paid' | 'messaging';
  readonly rateLimit: RateLimitPolicy;
  readonly settlingHours: number;
  /** Next fetch for an object of this age. null = stop (the object has ended). */
  schedule(obj: { objectType: string; ageHours: number; stage: number }): { delayHours: number; nextStage: number } | null;
  /** Every metric asked for is classified, even when the answer is empty. */
  fetchObject(obj: MeasObject, g: Graph): Promise<FetchResult>;
  classify(err: unknown): { kind: ErrorKind; retryAfterS?: number };
}
