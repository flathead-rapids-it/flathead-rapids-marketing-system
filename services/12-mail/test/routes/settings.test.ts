// mail_settings: defaults, who may write, checks, reset. The send mode is an environment variable, not a setting.
import { api } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { useTestDb } from '../helpers/pg';

useTestDb();
const admin = () => as('admin');
const byKey = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.key, r]));

describe('settings', () => {
  it('shows defaults when nothing is saved (timezone America/Denver), and has no send mode', async () => {
    const r = await api().get('/settings').set(manager());
    expect(r.status).toBe(200);
    const s = byKey(r.body.data);
    expect(s.timezone).toMatchObject({ value: 'America/Denver', is_default: true });
    expect(Object.keys(s)).not.toContain('send_mode');
  });

  it('an admin saves, a marketing manager cannot, the change is read back', async () => {
    expect((await api().patch('/settings').set(manager()).send({ daily_cap: 100 })).status).toBe(403);
    const r = await api().patch('/settings').set(admin()).send({ timezone: 'America/Chicago', daily_cap: 100, postal_address: 'PO Box 1, Anytown' });
    expect(r.status).toBe(200);
    const s = byKey((await api().get('/settings').set(manager())).body.data);
    expect(s.timezone).toMatchObject({ value: 'America/Chicago', is_default: false, updated_by: '11111111-1111-4111-8111-111111111111' });
    expect(s.daily_cap.value).toBe('100');
    expect(s.postal_address.value).toBe('PO Box 1, Anytown');
  });

  it('checks every value and writes nothing when one is wrong', async () => {
    const bad = (b: unknown) => api().patch('/settings').set(admin()).send(b as object);
    expect((await bad({ timezone: 'Mars/Base' })).status).toBe(400);
    expect((await bad({ daily_cap: -1 })).status).toBe(400);
    expect((await bad({ daily_cap: 1.5 })).status).toBe(400);
    expect((await bad({ send_rate_per_sec: 0 })).status).toBe(400);
    expect((await bad({ send_mode: 'live' })).status).toBe(400); // not a setting
    expect((await bad({})).status).toBe(400);
    expect((await bad({ daily_cap: 10, timezone: 'Nope' })).status).toBe(400);
    expect(byKey((await api().get('/settings').set(manager())).body.data).daily_cap.is_default).toBe(true);
  });

  it('null puts a key back to its default', async () => {
    await api().patch('/settings').set(admin()).send({ daily_cap: 100 });
    await api().patch('/settings').set(admin()).send({ daily_cap: null });
    expect(byKey((await api().get('/settings').set(manager())).body.data).daily_cap.value).toBe('5000');
  });
});
