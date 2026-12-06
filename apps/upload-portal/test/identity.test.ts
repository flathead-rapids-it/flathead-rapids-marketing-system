import { clearIdentity, loadIdentity, maskContact, saveIdentity, type Identity, type Store } from '../lib/identity';

const mem = (): Store & { data: Record<string, string> } => {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => void (data[k] = v),
    removeItem: (k) => void delete data[k],
  };
};

const NOW = Date.parse('2026-12-06T00:00:00Z');
const id = (over: Partial<Identity> = {}): Identity => ({
  name: 'Pat',
  kind: 'email',
  contact: 'pat@example.com',
  token: 'a.b',
  expires_at: new Date(NOW + 86400_000).toISOString(),
  ...over,
});

describe('remembered identity', () => {
  it('remember on: saved to localStorage and found next visit', () => {
    const local = mem(), session = mem();
    saveIdentity({ local, session }, id(), true);
    expect(Object.keys(session.data)).toHaveLength(0);
    expect(loadIdentity({ local, session: mem() }, NOW)).toMatchObject({ name: 'Pat', contact: 'pat@example.com' });
  });

  it('remember off: kept for this tab only', () => {
    const local = mem(), session = mem();
    saveIdentity({ local, session }, id(), false);
    expect(Object.keys(local.data)).toHaveLength(0);
    expect(loadIdentity({ local, session }, NOW)).not.toBeNull();
    expect(loadIdentity({ local, session: mem() }, NOW)).toBeNull();
  });

  it('an expired or damaged entry is ignored and removed', () => {
    const local = mem();
    saveIdentity({ local }, id({ expires_at: new Date(NOW - 1).toISOString() }), true);
    expect(loadIdentity({ local }, NOW)).toBeNull();
    expect(Object.keys(local.data)).toHaveLength(0);
    local.setItem('frys-upload-identity-v1', '{not json');
    expect(loadIdentity({ local }, NOW)).toBeNull();
  });

  it('Not you? Switch clears both stores', () => {
    const local = mem(), session = mem();
    saveIdentity({ local, session }, id(), true);
    clearIdentity({ local, session });
    expect(loadIdentity({ local, session }, NOW)).toBeNull();
  });

  it('masks the contact on screen', () => {
    expect(maskContact('email', 'pat@example.com')).toBe('p••@example.com');
    expect(maskContact('phone', '+14065550134')).toBe('+1••••••0134');
  });
});
