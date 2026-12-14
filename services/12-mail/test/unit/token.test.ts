// Token: tamper, expiry, key rotation, purpose, shape. No database.
import { loadKeys, signToken, verifyToken } from '../../src/lib/token';
import { useFakeClock } from '../helpers/clock';

const CP = '11111111-2222-4333-8444-555555555555';
const SEND = '66666666-7777-4888-8999-000000000000';
const K1 = { kid: 'k1', key: 'first-test-key-first-test-key' };
const K2 = { kid: 'k2', key: 'second-test-key-second-test-key' };

const clock = useFakeClock('2026-12-13T12:00:00Z');

describe('token', () => {
  it('round trips the address and the optional send id, and carries no email', () => {
    const t = signToken({ purpose: 'unsub', contactPointId: CP, sendId: SEND }, [K1]);
    expect(verifyToken(t, 'unsub', [K1])).toEqual({ purpose: 'unsub', contactPointId: CP, sendId: SEND, exp: null });
    expect(signToken({ purpose: 'unsub', contactPointId: CP }, [K1])).toBeTruthy();
    expect(verifyToken(signToken({ purpose: 'unsub', contactPointId: CP }, [K1]), 'unsub', [K1])?.sendId).toBeNull();
    expect(t).not.toMatch(/@/);
  });

  it('refuses a changed payload, a changed signature, a changed kid and junk', () => {
    const t = signToken({ purpose: 'unsub', contactPointId: CP }, [K1]);
    const [kid, body, sig] = t.split('.');
    const other = Buffer.from(`unsub|${CP.replace('1111', '9999')}||`).toString('base64url');
    expect(verifyToken(`${kid}.${other}.${sig}`, 'unsub', [K1])).toBeNull();
    expect(verifyToken(`${kid}.${body}.${sig.slice(0, -2)}AA`, 'unsub', [K1])).toBeNull();
    expect(verifyToken(`k9.${body}.${sig}`, 'unsub', [K1])).toBeNull();
    for (const junk of ['', 'a.b', 'a.b.c.d', 'x'.repeat(500), null, undefined, 42, '...']) expect(verifyToken(junk, 'unsub', [K1])).toBeNull();
  });

  it('refuses a token signed with another key that has the same kid', () => {
    const t = signToken({ purpose: 'unsub', contactPointId: CP }, [K1]);
    expect(verifyToken(t, 'unsub', [{ kid: 'k1', key: 'a-different-key-a-different-key' }])).toBeNull();
  });

  it('expires only when it has an exp', () => {
    const exp = Math.floor(clock.now().getTime() / 1000) + 60;
    const t = signToken({ purpose: 'unsub', contactPointId: CP, exp }, [K1]);
    expect(verifyToken(t, 'unsub', [K1])).not.toBeNull();
    clock.advance(61_000);
    expect(verifyToken(t, 'unsub', [K1])).toBeNull();
    const forever = signToken({ purpose: 'unsub', contactPointId: CP }, [K1]);
    clock.advance(10 * 365 * 86400_000);
    expect(verifyToken(forever, 'unsub', [K1])).not.toBeNull();
  });

  it('refuses a token made for another purpose, even with a good signature', () => {
    const t = signToken({ purpose: 'unsub', contactPointId: CP }, [K1]);
    expect(verifyToken(t, 'other' as any, [K1])).toBeNull();
  });

  it('key rotation: old mails still work with the previous key, new tokens use the current one', () => {
    const old = signToken({ purpose: 'unsub', contactPointId: CP }, [K1]);
    const rotated = [K2, K1]; // current, previous
    expect(verifyToken(old, 'unsub', rotated)).not.toBeNull();
    const fresh = signToken({ purpose: 'unsub', contactPointId: CP }, rotated);
    expect(fresh.startsWith('k2.')).toBe(true);
    expect(verifyToken(fresh, 'unsub', rotated)).not.toBeNull();
    // After the previous key is dropped the old mail stops working, and the new one does not.
    expect(verifyToken(old, 'unsub', [K2])).toBeNull();
    expect(verifyToken(fresh, 'unsub', [K2])).not.toBeNull();
  });

  it('reads keys from env: JSON, an empty previous key and kid "none" are ignored', () => {
    expect(loadKeys({ MAIL_TOKEN_KEY: JSON.stringify(K1), MAIL_TOKEN_KEY_PREVIOUS: JSON.stringify({ kid: 'none', key: '' }) } as any)).toEqual([K1]);
    expect(loadKeys({ MAIL_TOKEN_KEY: JSON.stringify(K2), MAIL_TOKEN_KEY_PREVIOUS: JSON.stringify(K1) } as any)).toEqual([K2, K1]);
    expect(loadKeys({} as any)).toEqual([]);
    expect(() => signToken({ purpose: 'unsub', contactPointId: CP }, [])).toThrow();
  });

  it('will not sign an id that is not a UUID', () => {
    expect(() => signToken({ purpose: 'unsub', contactPointId: 'x|y' }, [K1])).toThrow();
  });
});
