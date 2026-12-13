import { date, normEmail } from '../../src/lib/validate';
import { uuid } from '../../src/lib/ids';

describe('normEmail', () => {
  it('trims and lower-cases, and keeps dots and +tags (they are not folded)', () => {
    expect(normEmail('  Jane.Doe+Club@Example.COM ')).toBe('jane.doe+club@example.com');
  });
  it.each(['', 'jane', 'jane@', '@example.com', 'a@b', 'a b@example.com', 'a@example.com, b@example.com', 'a@example.com;b@example.com', '<a@example.com>', 5, null])('refuses %p', (v) => {
    expect(normEmail(v as any)).toBeNull();
  });
  it('refuses an address over 254 characters', () => {
    expect(normEmail(`${'a'.repeat(250)}@example.com`)).toBeNull();
  });
});

describe('date', () => {
  it('accepts a real day and refuses 30 February', () => {
    expect(date('2026-02-28', 'd')).toBe('2026-02-28');
    expect(() => date('2026-02-30', 'd')).toThrow();
    expect(() => date('26-1-1', 'd')).toThrow();
  });
});

describe('uuid', () => {
  it('lower-cases a good id and refuses a bad one', () => {
    expect(uuid('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', 'id')).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(() => uuid("1' OR '1'='1", 'id')).toThrow();
  });
});
