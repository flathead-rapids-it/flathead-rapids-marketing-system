/**
 * YouTube upload quota: 100 `videos.insert` calls per day per Cloud project, cost 1 each, own bucket
 * (quota page, read 2026-12-24 by the creative review: "100 videos.insert calls ... per day"). Sliding 24 h window here
 * because the exact reset moment of Google's counter was not read.
 * A failed insert still counts (conservative). The ledger is in memory, so a cold start forgets it.
 * shortcut: in-memory ledger; pass a table-backed OpsLedger when the executor has one. Google's own quotaExceeded is the backstop.
 */
import { AdsError } from '@frys/ads-core';
import { MemoryOpsLedger } from '../ops.js';
import type { OpsLedger } from '../ops.js';

export const VIDEOS_INSERT_PER_DAY = 100;

export class YouTubeQuota {
  /** `limit` is the usable count; default keeps 10 of the 100 free for hand uploads and retries. */
  constructor(private readonly ledger: OpsLedger = new MemoryOpsLedger(), private readonly limit = 90) {}

  /** Throws AdsError('rate') when no insert is left today. Records one use otherwise. */
  charge(now: Date): void {
    if (this.ledger.used(now) + 1 > this.limit) {
      const wait = this.ledger.secondsUntilFree(1, this.limit, now);
      throw new AdsError('rate', `YouTube upload quota used up (${this.ledger.used(now)} of ${this.limit} usable per day); retry after ${wait}s`, { platform: 'google_ads', retryAfterS: wait, code: 'youtube_quota' });
    }
    this.ledger.record(1, now);
  }

  used(now: Date): number { return this.ledger.used(now); }
}
