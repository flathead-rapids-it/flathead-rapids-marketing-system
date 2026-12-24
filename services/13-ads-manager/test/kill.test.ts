// Kill switch (K1): fake adapters, a fake DB that understands only the statements the kill path sends. No network.
import { AdsError, FakeAdsAdapter } from '@frys/ads-core';
import { runKill, runSetFlag, type KillDeps } from '../src/kill/run';

class FakeDb {
  flags = new Map<string, string>([['ads_enabled', 'true']]);
  audit: any[] = [];
  accounts: any[] = [];
  refs: any[] = [];
  plans: any[] = [];
  failFlag = false;
  failAuditStart = false;
  order: string[] = [];
  async query(text: string, params: unknown[] = []): Promise<{ rows: any[] }> {
    const t = text.replace(/\s+/g, ' ');
    if (t.startsWith('SELECT value FROM ad_flags')) return { rows: this.flags.has(params[0] as string) ? [{ value: this.flags.get(params[0] as string) }] : [] };
    if (t.startsWith('INSERT INTO ad_flags')) {
      if (this.failFlag) throw new Error('flag write down');
      this.flags.set(params[0] as string, params[1] as string);
      this.order.push('flag');
      return { rows: [] };
    }
    if (t.startsWith('INSERT INTO ad_audit')) {
      const phase = /'note'|'started'|'finished'/.exec(t)?.[0].replace(/'/g, '');
      if (this.failAuditStart && t.includes("'started'")) throw new Error('audit down');
      this.audit.push({ t, params, phase });
      return { rows: [] };
    }
    if (t.startsWith('SELECT id, platform, platform_account_id')) return { rows: this.accounts };
    if (t.includes('FROM ad_platform_refs')) return { rows: this.refs };
    if (t.startsWith("UPDATE ad_accounts SET status = 'needs_auth'")) { this.accounts.find((a) => a.id === params[0]).status = 'needs_auth'; return { rows: [] }; }
    if (t.startsWith("UPDATE ad_platform_refs SET state = 'paused'")) {
      this.refs.filter((r) => this.plans.some((p) => p.id === r.plan_id && p.account_id === params[0])).forEach((r) => { r.state = 'paused'; });
      return { rows: [] };
    }
    if (t.startsWith("UPDATE ad_plans SET status = 'killed'")) {
      const hit = this.plans.filter((p) => p.account_id === params[0] && ['live', 'live_requested'].includes(p.status));
      hit.forEach((p) => { p.status = 'killed'; });
      return { rows: hit.map((p) => ({ id: p.id })) };
    }
    throw new Error(`unexpected SQL: ${t}`);
  }
  async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> { return fn(this); }
}

const ADMIN = { oid: '11111111-1111-4111-8111-111111111111', email: 'a@x', roles: ['admin'] };
const MANAGER = { oid: '22222222-2222-4222-8222-222222222222', email: 'm@x', roles: ['marketing_manager'] };

function setup(adapters: FakeAdsAdapter[], over: Partial<KillDeps> = {}) {
  const db = new FakeDb();
  adapters.forEach((a, i) => db.accounts.push({ id: `acct-${i}`, platform: a.platform, platform_account_id: `pa-${i}`, env: 'production', credential_ref: `frys/ads/${i}`, status: 'active' }));
  const reads: string[] = [];
  const deps: KillDeps = {
    db: db as any,
    registry: { get: (p: string) => adapters.find((a) => a.platform === p) },
    verify: async (tok) => { if (tok === 'admin') return ADMIN; if (tok === 'manager') return MANAGER; throw new Error('bad'); },
    readCredentials: async (ref) => { reads.push(String(ref)); return { token: 'secret-value' }; },
    fetch: async () => { throw new Error('the fake adapters make no HTTP call'); },
    now: () => new Date('2027-01-01T00:00:00Z'),
    ...over,
  };
  return { db, deps, reads };
}

/** Make `n` active campaigns on the fake for account index i; returns the platform ids. */
async function activeOn(a: FakeAdsAdapter, accountId: string, n = 2): Promise<string[]> {
  const ids: string[] = [];
  for (let k = 0; k < n; k++) ids.push(a.addForeignActive(accountId, `hand-made ${k}`));
  return ids;
}

describe('kill switch, owner break-glass (H4)', () => {
  it('a direct invoke with source owner_cli needs no Entra token, and is audited as owner_cli', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { db, deps } = setup([a], { verify: async () => { throw new Error('Entra is down'); }, ownerKey: async () => 'owner-key-123' });
    const res: any = await runKill(deps, { source: 'owner_cli', owner_key: 'owner-key-123', reason: 'test' });
    expect(res).toMatchObject({ ok: true, by: 'owner_cli' });
    expect(db.flags.get('ads_enabled')).toBe('false');
    expect(db.audit.length).toBeGreaterThan(0);
    expect(db.audit.every((r) => r.params.includes('owner_cli'))).toBe(true);
  });

  it('L6: owner_cli without the right key is refused and changes nothing (the web API role can invoke the function)', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { db, deps } = setup([a], { ownerKey: async () => 'owner-key-123' });
    for (const ev of [{ source: 'owner_cli' }, { source: 'owner_cli', owner_key: 'wrong-key-1234' }, { source: 'owner_cli', owner_key: '' }, { source: 'owner_cli', owner_key: 5 }]) {
      expect(await runKill(deps, ev)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    }
    expect(db.audit).toHaveLength(0);
    // No key set up (empty secret, or a read error): the way stays closed whatever the event says.
    for (const ownerKey of [undefined, async () => undefined, async () => { throw new Error('denied'); }]) {
      const s2 = setup([new FakeAdsAdapter({ platform: 'meta_ads' })], { ownerKey });
      expect(await runKill(s2.deps, { source: 'owner_cli', owner_key: 'owner-key-123' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    }
  });

  it('any other source still needs the token', async () => {
    const { deps } = setup([new FakeAdsAdapter({ platform: 'meta_ads' })]);
    expect(await runKill(deps, { source: 'someone' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
  });

  it('M6: the refs of a fully paused account are marked paused', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { db, deps } = setup([a]);
    db.plans.push({ id: 'p1', account_id: 'acct-0', status: 'live' });
    db.refs.push({ platform: 'meta_ads', ref_type: 'campaign', platform_id: 'c1', name: 'n', unit_key: 'u', plan_account: 'acct-0', plan_id: 'p1', state: 'active' });
    await runKill(deps, { token: 'admin' });
    expect(db.refs[0].state).toBe('paused');
  });
});

describe('kill switch', () => {
  it('refuses a missing, bad or non-admin token and changes nothing', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { db, deps } = setup([a]);
    expect(await runKill(deps, {})).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runKill(deps, { token: 'nope' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runKill(deps, { token: 'manager' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(db.flags.get('ads_enabled')).toBe('true');
    expect(db.audit).toEqual([]);
    expect(a.calls).toEqual([]);
  });

  it('sets the flag first, pauses every account, audits started and finished, and bypasses guards', async () => {
    const meta = new FakeAdsAdapter({ platform: 'meta_ads' });
    const goog = new FakeAdsAdapter({ platform: 'google_ads', channels: ['youtube'] });
    const { db, deps, reads } = setup([meta, goog]);
    const m = await activeOn(meta, 'pa-0', 2);
    const g = await activeOn(goog, 'pa-1', 1);
    const res: any = await runKill(deps, { token: 'admin', reason: 'test' });
    expect(res.ok).toBe(true);
    expect(db.flags.get('ads_enabled')).toBe('false');
    expect(res.accounts.map((x: any) => [x.platform, x.outcome, x.paused])).toEqual([['meta_ads', 'paused', 2], ['google_ads', 'paused', 1]]);
    expect([...m, ...g].map((id) => meta.statusOf(id) ?? goog.statusOf(id))).toEqual(['paused', 'paused', 'paused']);
    expect(reads.sort()).toEqual(['frys/ads/0', 'frys/ads/1']);
    // flag audit row + (started, finished) per account
    expect(db.audit.map((x) => x.phase)).toEqual(['note', 'started', 'started', 'finished', 'finished']);
    expect(db.audit.every((x) => x.params.includes(ADMIN.oid))).toBe(true);
    // the kill path never calls a guarded op
    expect(meta.calls.map((c) => c.op).filter((o) => !['pause_all', 'list_active', 'pause'].includes(o))).toEqual([]);
  });

  it('is repeatable: a second kill pauses nothing new and is still ok', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { deps } = setup([a]);
    await activeOn(a, 'pa-0', 1);
    await runKill(deps, { token: 'admin' });
    const again: any = await runKill(deps, { token: 'admin' });
    expect(again.ok).toBe(true);
    expect(again.accounts[0].paused).toBe(0);
  });

  it('one adapter failing does not stop the others; the failure is reported', async () => {
    const bad = new FakeAdsAdapter({ platform: 'meta_ads', faults: [{ op: 'list_active', kind: 'transient', repeat: true }, { op: 'pause', kind: 'transient', repeat: true }] });
    const good = new FakeAdsAdapter({ platform: 'google_ads', channels: ['youtube'] });
    const { deps } = setup([bad, good]);
    const [id] = await activeOn(good, 'pa-1', 1);
    const res: any = await runKill(deps, { token: 'admin' });
    expect(res.ok).toBe(false);
    expect(res.accounts[0].outcome).toBe('failed');
    expect(res.accounts[1].outcome).toBe('paused');
    expect(good.statusOf(id)).toBe('paused');
  });

  it('falls back to pausing the known campaigns when listing fails', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads', faults: [{ op: 'list_active', kind: 'transient' }] });
    const { db, deps } = setup([a]);
    const [id] = await activeOn(a, 'pa-0', 1);
    db.refs.push({ platform: 'meta_ads', ref_type: 'campaign', platform_id: id, name: 'hand-made 0', unit_key: 'u', plan_account: 'acct-0' });
    const res: any = await runKill(deps, { token: 'admin' });
    expect(res.accounts[0]).toMatchObject({ outcome: 'paused', used_fallback: true, paused: 1 });
    expect(a.statusOf(id)).toBe('paused');
  });

  it('marks an account needs_auth when the platform refuses the token, and says so', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads', faults: [{ op: 'list_active', kind: 'auth', repeat: true }] });
    const { db, deps } = setup([a]);
    db.refs.push({ platform: 'meta_ads', ref_type: 'campaign', platform_id: 'c1', name: 'n', unit_key: 'u', plan_account: 'acct-0' });
    const res: any = await runKill(deps, { token: 'admin' });
    expect(res.ok).toBe(false);
    expect(res.accounts[0].outcome).toBe('needs_auth');
    expect(res.needs_auth).toEqual(['acct-0']);
    expect(db.accounts[0].status).toBe('needs_auth');
    expect(a.callCount('pause')).toBe(0); // same credentials, no second try
  });

  it('still pauses when the flag write or the audit write fails, and reports both', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const { db, deps } = setup([a]);
    db.failFlag = true;
    db.failAuditStart = true;
    const [id] = await activeOn(a, 'pa-0', 1);
    const res: any = await runKill(deps, { token: 'admin' });
    expect(a.statusOf(id)).toBe('paused');
    expect(res.ok).toBe(false);
    expect(res.flag.written).toBe(false);
    expect(res.accounts[0].audit_ok).toBe(false);
  });

  it('reports an account with no adapter, and an adapter that never answers', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    const hang = new FakeAdsAdapter({ platform: 'google_ads', channels: ['youtube'] });
    hang.pauseAll = () => new Promise(() => undefined);
    const { db, deps } = setup([a, hang], { accountTimeoutMs: 20 });
    db.accounts.push({ id: 'acct-9', platform: 'tiktok_ads', platform_account_id: 'pa-9', env: 'sandbox', credential_ref: null, status: 'active' });
    const res: any = await runKill(deps, { token: 'admin' });
    expect(res.accounts.map((x: any) => x.outcome)).toEqual(['paused', 'failed', 'no_adapter']);
    expect(res.accounts[1].error.kind).toBe('unknown');
  });

  it('marks live plans killed only on fully paused accounts', async () => {
    const ok = new FakeAdsAdapter({ platform: 'meta_ads' });
    const bad = new FakeAdsAdapter({ platform: 'google_ads', channels: ['youtube'], faults: [{ op: 'list_active', kind: 'transient', repeat: true }] });
    const { db, deps } = setup([ok, bad]);
    db.plans.push({ id: 'p1', account_id: 'acct-0', status: 'live' }, { id: 'p2', account_id: 'acct-0', status: 'draft' }, { id: 'p3', account_id: 'acct-1', status: 'live' });
    const res: any = await runKill(deps, { token: 'admin' });
    expect(res.plans_killed).toBe(1);
    expect(db.plans.map((p) => p.status)).toEqual(['killed', 'draft', 'live']);
  });

  it('never puts a credential in the result', async () => {
    const a = new FakeAdsAdapter({ platform: 'meta_ads' });
    a.pauseAll = async () => { throw new AdsError('permanent', 'denied Bearer abcdefghijklmnopqrstuvwxyz0123'); };
    const { deps } = setup([a]);
    const res = await runKill(deps, { token: 'admin' });
    expect(JSON.stringify(res)).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
  });
});


describe('set_flag (review H3: the API cannot write ad_flags, so this is the only path)', () => {
  const admin = { oid: ADMIN.oid, email: 'a@x', roles: ['admin'] };
  const mk = (caller: any = admin) => { const db = new FakeDb(); return { db, deps: { db: db as any, verify: async (t: string) => { if (t !== 'good') throw new Error('bad'); return caller; } } }; };

  it('an admin token sets a flag and leaves the audit row', async () => {
    const { db, deps } = mk();
    expect(await runSetFlag(deps, { action: 'set_flag', token: 'good', key: 'live_allowed', value: 'true' })).toEqual({ ok: true, key: 'live_allowed', value: 'true' });
    expect(db.flags.get('live_allowed')).toBe('true');
    expect(db.audit).toHaveLength(1);
    expect((await runSetFlag(deps, { token: 'good', key: 'monthly_cap_cents', value: '5000' })).ok).toBe(true);
    expect(db.flags.get('monthly_cap_cents')).toBe('5000');
  });

  it('refuses a manager, a bad token, no token, and owner_cli (a source the API could forge)', async () => {
    const m = mk(MANAGER);
    expect(await runSetFlag(m.deps, { token: 'good', key: 'ads_enabled', value: 'true' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const a = mk();
    expect(await runSetFlag(a.deps, { token: 'nope', key: 'ads_enabled', value: 'true' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runSetFlag(a.deps, { key: 'ads_enabled', value: 'true' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runSetFlag(a.deps, { source: 'owner_cli', key: 'ads_enabled', value: 'true' } as any)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(a.db.flags.get('ads_enabled')).toBe('true'); // untouched seed
    expect(a.db.order).toEqual([]);
  });

  it('refuses flags that are not switches and bad values', async () => {
    const { db, deps } = mk();
    for (const [key, value] of [['spend_lock', 'false'], ['enabled:nope', 'true'], ['ads_enabled', 'yes'], ['monthly_cap_cents', '-1'], ['monthly_cap_cents', '1.5']] as const) {
      expect(await runSetFlag(deps, { token: 'good', key, value })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
    expect(db.order).toEqual([]);
  });
});
