import fixtures from '../openapi/creatives.fixtures.json';
import { getSlot } from '@frys/ad-specs';
import { AUDIO_POLICIES, CONSENT_STATES, KINDS, MASTER_STATUSES, STALE_REASONS, VARIANT_STATUSES, masterProblems } from '../src/creatives/master';

// The portal builds against these fixtures, so they must say what the code says.
describe('creatives fixtures (the contract for the portal)', () => {
  it('masters use the code word lists and pass the master check', () => {
    for (const m of Object.values(fixtures.masters) as any[]) {
      expect(KINDS).toContain(m.kind);
      expect(MASTER_STATUSES).toContain(m.status);
      expect(CONSENT_STATES).toContain(m.consent_state);
      expect(AUDIO_POLICIES).toContain(m.audio_policy);
      expect(masterProblems(m, false)).toEqual([]);
    }
  });

  it('a Reel master stores a Reel version and no copy of the photo list', () => {
    const m: any = fixtures.masters.reel_clear;
    expect(m.source_version).toBeTruthy();
    expect(m.asset_ids).toBeNull();
  });

  it('variants use real slot ids and the code word lists', () => {
    for (const v of Object.values(fixtures.variants) as any[]) {
      expect(getSlot(v.slot_id)).toBeDefined();
      expect(v.spec_hash).toMatch(/^[0-9a-f]{16}$/);
      expect(VARIANT_STATUSES).toContain(v.status);
      if (v.stale_reason) expect(STALE_REASONS).toContain(v.stale_reason);
      expect(Number.isInteger(v.media_version) && Number.isInteger(v.copy_version)).toBe(true);
    }
  });

  it('a blocked consent variant carries consent_unknown (fail closed)', () => {
    const v: any = fixtures.variants.blocked_consent_unknown;
    expect([v.status, v.blocked_reason]).toEqual(['blocked', 'consent_unknown']);
  });
});
