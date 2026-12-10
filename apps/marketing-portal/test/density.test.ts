import { DENSITIES, DENSITY_KEY, DEFAULT_DENSITY, densityFromSearch, gridClass, parseDensity, readDensity, writeDensity } from '../lib/density';

/** Column counts per breakpoint from a Tailwind class string, carried forward to wider widths. */
function cols(cls: string) {
  const out: Record<string, number> = {};
  let cur = 0;
  for (const bp of ['base', 'sm', 'md', 'lg', 'xl']) {
    const m = cls.split(' ').find((c) => (bp === 'base' ? /^grid-cols-\d+$/.test(c) : c.startsWith(`${bp}:grid-cols-`)));
    if (m) cur = Number(m.split('grid-cols-')[1]);
    out[bp] = cur;
  }
  return out;
}

describe('density', () => {
  afterEach(() => jest.restoreAllMocks());

  it('falls back to Comfortable for an unknown value', () => {
    expect(parseDensity('huge')).toBe('comfortable');
    expect(parseDensity(null)).toBe('comfortable');
    expect(DEFAULT_DENSITY).toBe('comfortable');
  });

  it('keeps today\'s grid for Comfortable', () => {
    expect(gridClass('comfortable')).toBe('grid-cols-2 lg:grid-cols-4 xl:grid-cols-5');
  });

  it('Compact never has fewer columns than Comfortable', () => {
    const c = cols(gridClass('compact'));
    const k = cols(gridClass('comfortable'));
    for (const bp of Object.keys(k)) expect(c[bp]).toBeGreaterThanOrEqual(k[bp]);
  });

  it('every choice has a grid class', () => {
    for (const d of DENSITIES) expect(gridClass(d)).toMatch(/grid-cols-/);
  });

  it('does not throw when storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    (global as any).window = { localStorage: blocked };
    expect(readDensity()).toBe('comfortable');
    expect(() => writeDensity('compact')).not.toThrow();
  });

  it('reads and writes the stored choice', () => {
    const store: Record<string, string> = {};
    (global as any).window = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => (store[k] = v) } };
    writeDensity('compact');
    expect(store[DENSITY_KEY]).toBe('compact');
    expect(readDensity()).toBe('compact');
  });

  it('?density= overrides, unknown is ignored', () => {
    expect(densityFromSearch('?density=large&x=1')).toBe('large');
    expect(densityFromSearch('?density=huge')).toBeNull();
    expect(densityFromSearch('')).toBeNull();
  });
});
