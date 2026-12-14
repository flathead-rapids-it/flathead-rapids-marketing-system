// The rule: which suppression rows stop which kind of mail. Pure.
import { addressMailState, applySkips, skipReason, type SuppressionRow } from '../../src/lib/skip';

const row = (scope: SuppressionRow['scope'], source: SuppressionRow['source']): SuppressionRow => ({ scope, source });
const OPT_OUT = row('marketing', 'link');
const ONE_CLICK = row('marketing', 'one_click');
const STAFF_MARKETING = row('marketing', 'staff');
const STAFF_ALL = row('all', 'staff');
const BOUNCE = row('all', 'bounce');
const COMPLAINT = row('marketing', 'complaint'); // even if a worker stores it as marketing scope

describe('skipReason', () => {
  it('mails an address with no rows, both types', () => {
    expect(skipReason('marketing', [])).toBeNull();
    expect(skipReason('guaranteed', [])).toBeNull();
  });

  it('an opt-out (link, one-click, staff marketing block) stops marketing and NEVER guaranteed', () => {
    for (const r of [OPT_OUT, ONE_CLICK, STAFF_MARKETING]) {
      expect(skipReason('marketing', [r])).not.toBeNull();
      expect(skipReason('guaranteed', [r])).toBeNull();
    }
    expect(skipReason('marketing', [OPT_OUT])).toBe('unsubscribed');
    expect(skipReason('marketing', [STAFF_MARKETING])).toBe('blocked_marketing');
  });

  it('a bounce and a complaint stop BOTH types', () => {
    expect(skipReason('marketing', [BOUNCE])).toBe('bounced');
    expect(skipReason('guaranteed', [BOUNCE])).toBe('bounced');
    expect(skipReason('marketing', [COMPLAINT])).toBe('complained');
    expect(skipReason('guaranteed', [COMPLAINT])).toBe('complained');
  });

  it('a staff block with scope "all" stops both types', () => {
    expect(skipReason('guaranteed', [STAFF_ALL])).toBe('blocked_all');
    expect(skipReason('marketing', [STAFF_ALL])).toBe('blocked_all');
  });

  it('an opt-out next to a bounce still stops guaranteed (the bounce does)', () => {
    expect(skipReason('guaranteed', [OPT_OUT, BOUNCE])).toBe('bounced');
  });

  it('the order of the rows does not change the answer', () => {
    const rows = [OPT_OUT, STAFF_ALL, COMPLAINT, BOUNCE];
    expect(skipReason('marketing', [...rows].reverse())).toBe(skipReason('marketing', rows));
  });
});

describe('applySkips', () => {
  it('splits a list, using one rows lookup per address', () => {
    const by: Record<string, SuppressionRow[]> = { 'a@example.com': [OPT_OUT], 'b@example.com': [BOUNCE], 'c@example.com': [] };
    const list = Object.keys(by).map((address_norm) => ({ address_norm }));
    const m = applySkips(list, 'marketing', (a) => by[a]);
    expect(m.send.map((x) => x.address_norm)).toEqual(['c@example.com']);
    expect(m.skipped.map((s) => s.reason)).toEqual(['unsubscribed', 'bounced']);
    const g = applySkips(list, 'guaranteed', (a) => by[a]);
    expect(g.send.map((x) => x.address_norm)).toEqual(['a@example.com', 'c@example.com']);
  });
});

describe('addressMailState', () => {
  it('shows the worst state first', () => {
    expect(addressMailState([])).toBeNull();
    expect(addressMailState([OPT_OUT])).toBe('opted_out');
    expect(addressMailState([OPT_OUT, STAFF_MARKETING])).toBe('blocked');
    expect(addressMailState([STAFF_ALL, COMPLAINT])).toBe('complained');
    expect(addressMailState([OPT_OUT, BOUNCE])).toBe('bounced');
  });
});
