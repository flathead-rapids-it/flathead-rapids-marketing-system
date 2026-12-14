// Reports: delivered, bounced and complained lead, every row is counted once, opens and clicks come after.
import { api } from '../helpers/api';
import { manager } from '../helpers/auth';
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
const U = '00000000-0000-4000-8000-000000000000';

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
const report = async (id: string) => (await api().get(`/sends/${id}/report`).set(manager())).body.data;

describe('GET /sends/:id/report', () => {
  it('leads with delivered, bounced and complained, and every row of the send is in exactly one number', async () => {
    const { send, mail } = await sentSend();
    await run(sesDelivery(mail(MAIL.dad)), sesBounce({ ...mail(MAIL.mom), type: 'Permanent', subType: 'General' }), sesComplaint({ ...mail(MAIL.joey), feedbackType: 'abuse' }));
    const r = await report(send.id);
    expect(Object.keys(r).slice(0, 3)).toEqual(['send', 'headline', 'other']);
    expect(r.headline).toMatchObject({ to_mail: 3, mailed: 3, delivered: 1, bounced: 1, complained: 1 });
    expect(r.headline.delivered_rate).toBeCloseTo(0.3333, 3);
    expect(r.bounces.kinds).toEqual([{ bounce_type: 'Permanent', sub_type: 'General', n: 1 }]);
    expect(r.complaints.kinds).toEqual([{ feedback_type: 'abuse', n: 1 }]);
    const h = r.headline;
    const rest = Object.entries(r.other).filter(([k]) => k !== 'skipped_by_reason').reduce((a, [, v]) => a + (v as number), 0);
    expect(h.delivered + h.bounced + h.complained + rest - r.other.skipped).toBe(h.to_mail);
  });

  it('a send with nothing back yet: accepted_no_result_yet counts the rows, nothing is delivered yet', async () => {
    const { send } = await sentSend();
    const r = await report(send.id);
    expect(r.headline).toMatchObject({ mailed: 3, delivered: 0 });
    expect(r.other.accepted_no_result_yet).toBe(3);
  });

  it('opens and clicks come last, are counted per person and per event, and say they are estimates', async () => {
    const { send, mail } = await sentSend();
    const d = mail(MAIL.dad);
    await run(sesOpen({ ...d, at: 1_000 }), sesOpen({ ...d, at: 2_000 }), sesOpen({ ...mail(MAIL.mom), at: 1_000 }),
      sesClick({ ...d, at: 3_000, link: 'https://example.com/a' }), sesClick({ ...d, at: 4_000, link: 'https://example.com/a' }), sesClick({ ...mail(MAIL.mom), at: 5_000, link: 'https://example.com/b' }));
    const r = await report(send.id);
    expect(Object.keys(r).indexOf('engagement')).toBeGreaterThan(Object.keys(r).indexOf('headline'));
    expect(r.engagement.opens_estimated).toEqual({ recipients: 2, events: 3 });
    expect(r.engagement.clicks_estimated).toMatchObject({ recipients: 2, events: 3, top_links: [{ link: 'https://example.com/a', clicks: 2, recipients: 1 }, { link: 'https://example.com/b', clicks: 1, recipients: 1 }] });
    expect(r.engagement.note).toMatch(/not reliable/);
    expect(r.engagement.tracking_on).toBe(false);
    // Opens and clicks never touch the headline.
    expect(r.headline).toMatchObject({ delivered: 0, bounced: 0, complained: 0 });
  });

  it('skipped rows are counted by reason; a draft send has an empty report; unknown send is 404', async () => {
    const { team } = await joeyOnTeam();
    await suppress(MAIL.dad, 'unsubscribed');
    const send = await w.mkSend({ team });
    await w.go(send.id);
    await w.drain();
    const r = await report(send.id);
    expect(r.headline.to_mail).toBe(2);
    expect(r.other.skipped_by_reason).toEqual({ unsubscribed: 1 });
    expect(r.other.skipped).toBe(1);
    const draft = await w.mkSend({ team });
    expect((await report(draft.id)).headline).toMatchObject({ to_mail: 0, mailed: 0, delivered_rate: null });
    expect((await api().get(`/sends/${U}/report`).set(manager())).status).toBe(404);
    expect((await api().get('/sends/not-a-uuid/report').set(manager())).status).toBe(400);
  });
});

describe('GET /reports/sends and /sends/:id/events', () => {
  it('lists the sends that left draft with their three numbers', async () => {
    const { send, mail } = await sentSend();
    await run(sesDelivery(mail(MAIL.dad)), sesBounce({ ...mail(MAIL.mom), type: 'Permanent' }));
    const r = await api().get('/reports/sends').set(manager());
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ id: send.id, mailed: 3, delivered: 1, bounced: 1, complained: 0 });
  });

  it('lists raw events, newest first, filtered by type', async () => {
    const { send, mail } = await sentSend();
    await run(sesDelivery(mail(MAIL.dad)), sesBounce({ ...mail(MAIL.mom), type: 'Permanent' }));
    const all = (await api().get(`/sends/${send.id}/events`).set(manager())).body.data;
    expect(all.map((e: any) => e.event_type).sort()).toEqual(['bounce', 'delivery']);
    const b = (await api().get(`/sends/${send.id}/events?type=bounce`).set(manager())).body.data;
    expect(b).toMatchObject([{ event_type: 'bounce', address: MAIL.mom, detail: { bounce_type: 'Permanent' } }]);
    expect((await api().get(`/sends/${send.id}/events?type=nope`).set(manager())).status).toBe(400);
  });
});
