// What the executor needs from the outside. Everything is injected, so tests use the fake adapter and PGlite.
import type { AdPlan, AdPlatform, BytesFetchFn, CreativeVariant } from '@frys/ads-core';
import type { KillDeps } from '../core/killswitch-logic.js';

/** Hard precondition for any plan that shows people. ok=false, or a thrown error, both refuse. */
export type ConsentCheck = (plan: AdPlan) => Promise<{ ok: boolean; reason?: string }>;

/** FIFO queue. Every message carries MessageGroupId 'ads' and a MessageDeduplicationId (infra/terraform/ads.tf). */
export interface JobQueue {
  send(msg: { job_id: string; group_id: 'ads'; dedup_id: string; delay_s?: number }): Promise<void>;
}

/** What creative upload needs from outside (slice U2). Not set = a plan with creative variants is refused before any platform call. */
export interface CreativeIo {
  /** Reads one S3 object by key (creatives/ only). */
  readObject(key: string): Promise<Uint8Array>;
  /** Fetch with a binary body. */
  fetchBytes: BytesFetchFn;
  /** Extra secret keys for one upload (Google: youtube_upload_oauth). Merged over the account credentials. */
  extraCredentials?(plan: AdPlan, variant: CreativeVariant): Promise<Record<string, string>>;
}

/** M6: the only S3 keys the executor may read. IAM says the same (infra/terraform/ads.tf: s3:GetObject on creatives/*). */
export const CREATIVE_KEY_PREFIX = 'creatives/';

/** True for a plain key under creatives/: no '..' or '.' part, no empty part, no leading slash, no backslash, no control character. */
export function isCreativeKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length > 1024 || !key.startsWith(CREATIVE_KEY_PREFIX) || key.length === CREATIVE_KEY_PREFIX.length) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f]/.test(key) || key.includes('%')) return false;
  return key.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Wraps a CreativeIo.readObject so a key outside creatives/ is refused BEFORE any S3 call. variant.storage_key comes from a database row. */
export function creativesOnly(read: CreativeIo['readObject']): CreativeIo['readObject'] {
  return async (key: string) => {
    if (!isCreativeKey(key)) throw new Error('readObject refused: the key is not a plain key under creatives/');
    return read(key);
  };
}

export interface ExecutorDeps extends KillDeps {
  creativeIo?: CreativeIo;
  /** Terraform switches (ADS_ENABLED, ADS_LIVE_ALLOWED). Both are needed IN ADDITION to the database flags. */
  env: { ADS_ENABLED?: string; ADS_LIVE_ALLOWED?: string };
  consent: ConsentCheck;
  /** ADS_SECRET_NAMES (platform key to secret name). Set = the guard refuses an account on the wrong lane's secret (review M4). */
  secretNames?: Record<string, string>;
  /** Per platform and UTC day: most platform calls the guard lets through. Default DEFAULT_DAILY_OPS. */
  opsDaily?: Partial<Record<AdPlatform, number>>;
}

/** About a third of Google's Explorer limit (2,880 operations a day); also used for the others until read from live docs. */
export const DEFAULT_DAILY_OPS = 960;
/** The hourly platform truth check may use this many listActive calls per account per day (24 hourly runs). */
export const TRUTH_DAILY_CALLS = 30;

export const SYSTEM = { actor: 'executor', actor_type: 'system' as const };
