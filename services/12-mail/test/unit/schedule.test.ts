import { inZone, parseWhen, zonedToUtc, GRACE_MIN, MAX_AHEAD_DAYS, MIN_LEAD_MIN } from '../../src/lib/schedule';

const D = 'America/Denver';
const NOW = new Date('2026-12-13T12:00:00Z');

describe('zonedToUtc', () => {
  it('winter is 7 hours behind UTC, summer 6', () => {
    expect(zonedToUtc('2026-12-20T09:30', D).toISOString()).toBe('2026-12-20T16:30:00.000Z');
    expect(zonedToUtc('2027-07-01T09:00', D).toISOString()).toBe('2027-07-01T15:00:00.000Z');
  });
  it('the hour skipped when clocks move forward does not exist', () => {
    expect(() => zonedToUtc('2027-03-14T02:30', D)).toThrow('does not exist');
    expect(zonedToUtc('2027-03-14T03:30', D).toISOString()).toBe('2027-03-14T09:30:00.000Z');
  });
  it('the repeated hour when clocks move back is the first one', () => {
    expect(zonedToUtc('2026-11-01T01:30', D).toISOString()).toBe('2026-11-01T07:30:00.000Z');
  });
  it('other zones and seconds', () => {
    expect(zonedToUtc('2026-12-20 09:30:15', 'UTC').toISOString()).toBe('2026-12-20T09:30:15.000Z');
    expect(zonedToUtc('2026-12-20T09:30', 'Europe/Paris').toISOString()).toBe('2026-12-20T08:30:00.000Z');
  });
  it('refuses text that is not a time', () => {
    for (const bad of ['tomorrow', '2026-12-20', '2026-13-20T09:30x', '']) expect(() => zonedToUtc(bad, D)).toThrow();
  });
});

describe('parseWhen', () => {
  it('club time and full ISO time both work', () => {
    expect(parseWhen('2026-12-20T09:30', D, NOW).toISOString()).toBe('2026-12-20T16:30:00.000Z');
    expect(parseWhen('2026-12-20T16:30:00Z', D, NOW).toISOString()).toBe('2026-12-20T16:30:00.000Z');
    expect(parseWhen('2026-12-20T09:30:00-07:00', D, NOW).toISOString()).toBe('2026-12-20T16:30:00.000Z');
  });
  it(`needs ${MIN_LEAD_MIN} minutes of lead and no more than ${MAX_AHEAD_DAYS} days`, () => {
    expect(() => parseWhen('2026-12-13T12:09:00Z', D, NOW)).toThrow('at least');
    expect(parseWhen('2026-12-13T12:10:00Z', D, NOW)).toBeInstanceOf(Date);
    expect(() => parseWhen('2027-06-01T12:00:00Z', D, NOW)).toThrow('days away');
    expect(() => parseWhen('2026-12-12T12:00:00Z', D, NOW)).toThrow('at least');
  });
  it('refuses nothing, a number and nonsense', () => {
    for (const bad of [undefined, null, 5, '', '  ', 'soon']) expect(() => parseWhen(bad, D, NOW)).toThrow();
  });
  it('formats club time', () => {
    expect(inZone(new Date('2026-12-20T16:30:00Z'), D)).toBe('2026-12-20 09:30');
    expect(GRACE_MIN).toBe(60);
  });
});
