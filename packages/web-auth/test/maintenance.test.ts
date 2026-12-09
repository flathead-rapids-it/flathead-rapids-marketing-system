import { DEFAULT_MESSAGE, MAINTENANCE_OFF, gateView, parseMaintenance } from '../src/maintenance';

describe('parseMaintenance', () => {
  it('is OFF for a missing, broken or non-true file', () => {
    expect(parseMaintenance(null)).toEqual(MAINTENANCE_OFF);
    expect(parseMaintenance('on')).toEqual(MAINTENANCE_OFF);
    expect(parseMaintenance({})).toEqual(MAINTENANCE_OFF);
    expect(parseMaintenance({ on: 'true' })).toEqual(MAINTENANCE_OFF);
    expect(parseMaintenance({ on: false, message: 'x' })).toEqual(MAINTENANCE_OFF);
  });

  it('is ON with the default message when none is given', () => {
    expect(parseMaintenance({ on: true })).toEqual({ on: true, message: DEFAULT_MESSAGE, eta: '' });
  });

  it('keeps a custom message and ETA, trimmed and capped', () => {
    const m = parseMaintenance({ on: true, message: '  Back soon  ', eta: 'About 3:30 PM', extra: 1 });
    expect(m).toEqual({ on: true, message: 'Back soon', eta: 'About 3:30 PM' });
    expect(parseMaintenance({ on: true, message: 'a'.repeat(1000) }).message).toHaveLength(300);
  });
});

describe('gateView', () => {
  const on = parseMaintenance({ on: true });
  it('OFF: everyone sees the site', () => {
    expect(gateView(MAINTENANCE_OFF, false)).toBe('open');
    expect(gateView(MAINTENANCE_OFF, true)).toBe('open');
  });
  it('ON: visitors are blocked', () => {
    expect(gateView(on, false)).toBe('block');
  });
  it('ON: an admin sees the site with a banner', () => {
    expect(gateView(on, true)).toBe('banner');
  });
});
