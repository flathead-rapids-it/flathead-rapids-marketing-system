import { planCanGoLive, type SlotStatus } from '../../../packages/ad-specs/src/index';
import { CONTRACT_MASTERS, CONTRACT_VARIANTS } from '../components/creatives/fixtures';
import {
  anyBusy, approvalGate, DEFAULT_NEEDED, parseNeeded, buildCards, checkView, countChecks, facts, fileName, filterCards, groupByChannel, hash8, parseChannel, parseFlag, parseStatus, parseTab, pickVariant,
  slotsForKind, slotsToMake, sortChecks, statusGroup, statusView, type Variant,
} from '../components/creatives/model';

const M = CONTRACT_MASTERS.reel_clear;
const V = CONTRACT_VARIANTS;
const rows: Variant[] = [V.valid, V.rendering, V.stale_spec_changed, V.blocked_copy];

describe('status words', () => {
  it('shows valid_unverified as its own state, not as Valid', () => {
    expect(statusView({ status: 'valid_unverified', blocked_reason: null }).label).toBe('Valid, rules unverified');
    expect(statusView({ status: 'valid', blocked_reason: null }).label).toBe('Valid');
  });
  it('gives every status an icon, words and a tone', () => {
    for (const s of ['pending', 'rendering', 'rendered', 'valid', 'valid_unverified', 'invalid', 'blocked', 'needs_upload', 'failed'] as const) {
      const v = statusView({ status: s, blocked_reason: null });
      expect(v.icon).toBeTruthy();
      expect(v.label).toBeTruthy();
    }
    expect(statusView(null).label).toBe('Not made');
  });
  it('explains a block in plain words', () => {
    expect(statusView({ status: 'blocked', blocked_reason: 'copy_too_long' }).hint).toMatch(/too long/);
    expect(statusView({ status: 'blocked', blocked_reason: 'consent_unknown' }).hint).toMatch(/not confirmed/);
  });
});

describe('checks', () => {
  const c = (ok: boolean, level: 'error' | 'warn', rule: string) => ({ id: rule, rule, level, ok, message: rule });
  it('maps pass, warn and fail', () => {
    expect(checkView(c(true, 'error', 'a')).state).toBe('pass');
    expect(checkView(c(false, 'warn', 'a')).state).toBe('warn');
    expect(checkView(c(false, 'error', 'a')).state).toBe('fail');
  });
  it('lists failures first, then warnings, then passes, keeping order inside a group', () => {
    const list = [c(true, 'error', 'p1'), c(false, 'warn', 'w1'), c(false, 'error', 'f1'), c(true, 'error', 'p2'), c(false, 'error', 'f2')];
    expect(sortChecks(list).map((x) => x.rule)).toEqual(['f1', 'f2', 'w1', 'p1', 'p2']);
    expect(countChecks(list)).toEqual({ pass: 2, warn: 1, fail: 2 });
  });
});

describe('one card per slot', () => {
  it('picks the current row, else the newest out-of-date row with a reason, else none', () => {
    expect(pickVariant('meta.ig_reels.video', rows, M).stale).toBeNull();
    const old = pickVariant('meta.fb_reels.video', rows, M);
    expect(old.variant?.id).toBe(V.stale_spec_changed.id);
    expect(old.stale).toMatch(/rules changed/);
    expect(pickVariant('meta.feed.image_1x1', rows, M)).toEqual({ variant: null, stale: null });
  });
  it('treats a row from an older picture as out of date', () => {
    const r = pickVariant('meta.ig_reels.video', rows, { ...M, media_version: 3 });
    expect(r.stale).toMatch(/picture or video changed/);
  });
  it('builds cards for the slots a video master can make, and filters and groups them', () => {
    const cards = buildCards(M, rows);
    expect(cards.every((x) => x.slot.kind === 'video' || x.variant)).toBe(true);
    expect(slotsForKind('video').every((s) => s.kind === 'video')).toBe(true);
    expect(slotsForKind('image').every((s) => s.kind === 'image')).toBe(true);
    const meta = filterCards(cards, 'meta', null);
    expect(meta.every((x) => x.slot.channel === 'meta')).toBe(true);
    expect(filterCards(cards, null, 'valid').map((x) => x.slot.id)).toEqual(expect.arrayContaining(['meta.ig_reels.video', 'meta.ig_stories.video'].slice(0, 1)));
    expect(filterCards(cards, 'tiktok', 'making')).toHaveLength(1);
    expect(groupByChannel(cards).map((g) => g.channel)[0]).toBe('meta');
    expect(statusGroup(cards.find((x) => x.slot.id === 'meta.fb_reels.video')!)).toBe('fix');
  });
  it('Make ad sizes asks for slots with no file or an out-of-date file, never a current one', () => {
    const ids = slotsToMake(buildCards(M, rows));
    expect(ids).toContain('meta.fb_reels.video');
    expect(ids).toContain('meta.feed.video_1x1');
    expect(ids).not.toContain('meta.ig_reels.video');
  });
  it('knows when something is still being made', () => {
    expect(anyBusy(rows)).toBe(true);
    expect(anyBusy([V.valid])).toBe(false);
  });
});

describe('approval gate', () => {
  const need = ['meta.ig_reels.video'];
  it('opens only when every needed slot has a current row that is exactly valid', () => {
    expect(approvalGate(need, rows, M).ok).toBe(true);
    expect(approvalGate([], rows, M).ok).toBe(false);
  });
  it('stays shut for valid_unverified, rendering, blocked, out of date, and not made', () => {
    expect(approvalGate(['meta.fb_reels.video'], rows, M).missing[0].status).toBe('out of date');
    expect(approvalGate(['tiktok.in_feed.video_9x16'], rows, M).missing[0].status).toBe('making');
    expect(approvalGate(['google.dg.image_4x5'], rows, M).missing[0].status).toBe('blocked');
    expect(approvalGate(['meta.feed.video_1x1'], rows, M).missing[0].status).toBe('not made');
    const unverified = { ...V.valid, status: 'valid_unverified' as const };
    expect(approvalGate(need, [unverified], M).ok).toBe(false);
  });
  it('agrees with planCanGoLive in @frys/ad-specs for every status', () => {
    const all: SlotStatus[] = ['blocked', 'needs_upload', 'invalid', 'valid_unverified', 'valid'];
    for (const st of all) {
      const row = { ...V.valid, status: st };
      expect(approvalGate(need, [row], M).ok).toBe(planCanGoLive([{ slot_id: need[0], status: st }]).ok);
    }
  });
});

describe('ids, facts and URL values', () => {
  it('shortens and names things', () => {
    expect(hash8(V.valid.spec_hash)).toBe('b01856d7');
    expect(facts(buildCards(M, rows)[0].slot, V.valid)).toBe('1080x1920, 30 s, 12 MB');
    expect(fileName(V.valid)).toBe('meta.ig_reels.video-1080x1920-b01856d7.mp4');
  });
  it('reads URL values and ignores junk', () => {
    expect(parseTab('master')).toBe('master');
    expect(parseTab('x')).toBe('slots');
    expect(parseChannel('google')).toBe('google');
    expect(parseChannel('nope')).toBeNull();
    expect(parseStatus('fix')).toBe('fix');
    expect(parseStatus('all')).toBeNull();
    expect(parseStatus('zzz')).toBeNull();
    expect(parseFlag('1')).toBe(true);
    expect(parseFlag(null)).toBe(false);
  });
  it('reads the needed list: default by kind, empty on purpose, unknown slots dropped', () => {
    expect(parseNeeded(null, 'video')).toEqual(DEFAULT_NEEDED.video);
    expect(parseNeeded('', 'video')).toEqual([]);
    expect(parseNeeded('meta.ig_reels.video,meta.nope', 'video')).toEqual(['meta.ig_reels.video']);
  });
});
