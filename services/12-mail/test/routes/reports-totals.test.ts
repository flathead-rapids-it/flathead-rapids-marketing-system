// GET /reports/totals and the from/to range of GET /reports/sends (PR 8a).
import { api } from '../helpers/api';
import { manager, as } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { MAIL, TODAY } from '../helpers/audience-world';
import { joeyOnTeam, suppress, useSendWorld } from '../helpers/sends-world';
import { sesBounce, sesClick, sesComplaint, sesDelivery, sesOpen, sqsBatch, sqsRecord } from '../helpers/fake-sns';
import { handleEvents } from '../../src/worker/events';

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');
const run = (...events: unknown[]) => handleEvents(sqsBatch(...events.map((e) => sqsRecord(e, { raw: true }))));
// The database stamps rows with its own NOW(), not the fake clock, so ranges for data use the real day (a day either side).
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const NEAR = `from=${day(-1)}&to=${day(1)}`;
const totals = async (qs = '') => (await api().get(`/reports/totals${qs}`).set(manager())).body.data;

async function sentSend() {
  const { team } = await joeyOnTeam();
  const send = await w.mkSend({ team });
  await w.go(send.id);
  await w.drain();
  const mail = (to: string) => {
    const m = w.mails().find((x) => x.to[0] === to)!;
    return { messageId: m.messageId, to: [to], tags: Object.fromEntries(Object.entries(m.tags ?? {}).map(([k, v]) => [k, [v]])) };
  };
  return { send, mail };
}

describe('GET /reports/totals', () => {
  it('is all zeros with null rates when nothing was sent, and the range defaults to the last 30 days', async () => {
    const t = await totals();
    expect(t).toMatchObject({ to: TODAY, sends: 0, mailed: 0, delivered: 0, bounced: 0, complained: 0, clicked: 0, opened: 0, opted_out: 0, tracking_on: false });
    expect(t.rates).toEqual({ delivered: null, bounced: null, complained: null });
    expect((Date.parse(`${t.to}T00:00:00Z`) - Date.parse(`${t.from}T00:00:00Z`)) / 86_400_000).toBe(29);
  });

  it('counts mailed, delivered, bounced, complained as rows, clicked and opened as people, with rates of mailed', async () => {
    const { mail } = await sentSend();
    const d = mail(MAIL.dad);
    await run(sesDelivery(d), sesBounce({ ...mail(MAIL.mom), type: 'Permanent', subType: 'General' }), sesComplaint({ ...mail(MAIL.joey), feedbackType: 'abuse' }));
    await run(sesOpen({ ...d, at: 1_000 }), sesOpen({ ...d, at: 2_000 }), sesClick({ ...d, at: 3_000, link: 'https://example.com/a' }), sesClick({ ...d, at: 4_000, link: 'https://example.com/a' }));
    const t = await totals(`?${NEAR}`);
    expect(t).toMatchObject({ sends: 1, mailed: 3, delivered: 1, bounced: 1, complained: 1, clicked: 1, opened: 1 });
    expect(t.rates.delivered).toBeCloseTo(0.3333, 3);
    expect(t.rates.bounced).toBeCloseTo(0.3333, 3);
  });

  it('only counts sends that started inside the range, and the last day is included', async () => {
    await sentSend();
    expect((await totals(`?${NEAR}`)).sends).toBe(1);
    expect((await totals(`?from=${day(0)}&to=${day(0)}`)).sends).toBe(1);
    expect((await totals('?from=2020-01-01&to=2020-01-31')).sends).toBe(0);
    expect((await totals(`?from=${day(1)}&to=${day(2)}`)).sends).toBe(0);
    expect((await totals(`?from=${day(-2)}&to=${day(-1)}`)).sends).toBe(0);
  });

  it('counts recipient opt-outs in the range, not staff or bounce rows', async () => {
    await sentSend();
    await suppress(MAIL.dad, 'unsubscribed');
    await suppress(MAIL.mom, 'staff_marketing');
    await suppress(MAIL.joey, 'bounce');
    expect((await totals(`?${NEAR}`)).opted_out).toBe(1);
    expect((await totals('?from=2020-01-01&to=2020-01-31')).opted_out).toBe(0);
  });

  it('rejects a bad date, from after to, and a range over 366 days; accepts exactly 366', async () => {
    const get = (qs: string) => api().get(`/reports/totals${qs}`).set(manager());
    expect((await get('?from=nope')).status).toBe(400);
    expect((await get('?from=2026-02-30')).status).toBe(400);
    expect((await get('?from=2026-12-02&to=2026-12-01')).status).toBe(400);
    expect((await get('?from=2025-01-01&to=2026-01-02')).status).toBe(400);
    expect((await get('?from=2025-01-01&to=2026-01-01')).status).toBe(200);
  });

  it('needs a manager or admin sign-in', async () => {
    expect((await api().get('/reports/totals')).status).toBe(401);
    expect((await api().get('/reports/totals').set(as('volunteer'))).status).toBe(403);
  });
});

describe('GET /reports/sends with from and to', () => {
  it('keeps the sends that started in the range and rejects a bad range', async () => {
    const { send } = await sentSend();
    const get = (qs: string) => api().get(`/reports/sends${qs}`).set(manager());
    expect((await get(`?${NEAR}`)).body.data.map((r: any) => r.id)).toEqual([send.id]);
    expect((await get('?from=2020-01-01&to=2020-01-31')).body.data).toEqual([]);
    expect((await get('')).body.data).toHaveLength(1);
    expect((await get('?to=2020-13-01')).status).toBe(400);
  });
});
