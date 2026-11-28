import { validateInboundKey, requireWebhookSecret, INBOUND_PREFIX } from '../src/webhook';

describe('validateInboundKey', () => {
  it('accepts a key under the channel prefix', () => {
    expect(validateInboundKey('inbound/email/2026/msg-1/photo.jpg', 'email')).toEqual({ ok: true });
    expect(validateInboundKey('inbound/sms/abc.jpg', 'sms')).toEqual({ ok: true });
  });

  it('keeps the channels apart', () => {
    expect(validateInboundKey('inbound/sms/abc.jpg', 'email')).toMatchObject({ ok: false });
    expect(validateInboundKey('inbound/email/abc.jpg', 'sms')).toMatchObject({ ok: false });
  });

  it.each([
    ['another upload', 'uploads/3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f/x/y.jpg'],
    ['the bucket root', 'secret.jpg'],
    ['a path outside the prefix', 'other/inbound/email/a.jpg'],
    ['a leading slash', '/inbound/email/a.jpg'],
    ['dot-dot traversal', 'inbound/email/../../uploads/x.jpg'],
    ['a single dot segment', 'inbound/email/./a.jpg'],
    ['an empty segment', 'inbound/email//a.jpg'],
    ['a backslash', 'inbound/email/a\\b.jpg'],
    ['a NUL byte', 'inbound/email/a\u0000.jpg'],
    ['a newline', 'inbound/email/a\n.jpg'],
    ['just the prefix', 'inbound/email/'],
    ['an empty string', ''],
    ['a non-string', 42],
    ['null', null],
    ['undefined', undefined],
    ['a very long key', 'inbound/email/' + 'a'.repeat(1100)],
  ])('rejects %s', (_label, key) => {
    expect(validateInboundKey(key, 'email')).toMatchObject({ ok: false });
  });

  it('exposes the prefixes', () => {
    expect(INBOUND_PREFIX).toEqual({ email: 'inbound/email/', sms: 'inbound/sms/' });
  });
});

describe('requireWebhookSecret', () => {
  const SECRET = 'x'.repeat(40);
  const run = (supplied: string | undefined, secret: string | undefined) => {
    const req: any = { header: (n: string) => (n.toLowerCase() === 'x-webhook-secret' ? supplied : undefined) };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    requireWebhookSecret(() => secret)(req, res, next);
    return { res, next };
  };

  it('lets the right secret through', () => {
    const { next, res } = run(SECRET, SECRET);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'wrong', SECRET + 'x', SECRET.slice(1)])('returns 401 for %p', (supplied) => {
    const { res, next } = run(supplied, SECRET);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'short-secret'])('fails closed with 503 when the server secret is %p', (secret) => {
    const { res, next } = run(secret ?? '', secret);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not accept an empty header even when the server secret is empty', () => {
    const { next } = run('', '');
    expect(next).not.toHaveBeenCalled();
  });
});
