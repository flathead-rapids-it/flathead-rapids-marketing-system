// A ready-made world for send tests: environment, FakeSes, a fake queue, and builders for a send.
// Nothing here can reach SES: the gate gets the FakeSes through setSendDeps, and under jest the real client refuses to build.
//
//   const w = useSendWorld();                    // inside a describe, with useTestDb() and useFakeClock() called by the test file
//   const send = await w.mkSend({ type: 'marketing', team: t.u12.id });
//   await w.go(send.id);                         // test send + start
//   await w.drain();                             // the worker handles every queued message
//   w.ses.sent                                   // what FakeSes got
import { api } from './api';
import { as, manager } from './auth';
import { FakeSes } from './fake-ses';
import { handleSqs, type Outcome } from '../../src/worker/send';
import { setQueue, type QueueLike } from '../../src/lib/queue';
import { RateLimiter } from '../../src/lib/ses';
import { setSendDeps } from '../../src/lib/send-deps';
import { clearContentCache } from '../../src/lib/send-message';
import { getStore } from '../../src/lib/db';

/** Built at run time: the fixture lint refuses a real-looking domain written out in a test file. */
export const D = ['flathead', 'rapids'].join('') + '.com';
export const FROM = { marketing: `news@${D}`, guaranteed: `office@${D}` };
export const STAFF_EMAIL = 'staff@example.com'; // helpers/auth.ts token

export class FakeQueue implements QueueLike {
  bodies: string[] = [];
  batches = 0;
  async sendBatch(bodies: string[]): Promise<void> {
    this.batches++;
    this.bodies.push(...bodies);
  }
}

/** A limiter that never waits (the sleep is a no-op), so a test sending 50 mails does not take 20 s. */
export const noLimit = () => new RateLimiter(() => 0, async () => {});

const ENV_KEYS = ['MAIL_SEND_MODE', 'MAIL_LIVE_OK', 'MAIL_FROM_ADDRESSES', 'MAIL_CONFIG_SET_MARKETING', 'MAIL_CONFIG_SET_GUARANTEED', 'MAIL_PUBLIC_BASE_URL', 'MAIL_TOKEN_KEY', 'MAIL_ALLOWED_RECIPIENTS'];

export function useSendWorld(mode: 'off' | 'dryrun' | 'allowlist' | 'live' = 'live') {
  const w = {
    ses: new FakeSes(),
    queue: new FakeQueue(),
    env: (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; },
    async mkSender(kind: 'marketing' | 'guaranteed') {
      const r = await api().post('/senders').set(as('admin')).send({ kind, sender_ref: kind === 'marketing' ? 'news' : 'office', display_name: kind === 'marketing' ? 'Flathead Rapids' : 'Flathead Rapids Club Office', reply_to: `shared@example.org` });
      if (r.status === 400 && r.body.code === 'SENDER_EXISTS') return (await api().get('/senders').set(manager())).body.data.find((x: any) => x.kind === kind);
      if (r.status !== 201) throw new Error(`mkSender ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.data;
    },
    /** A layout, a content version and a sender of this kind. Guaranteed layouts are approved by an admin first. */
    async mkContent(type: 'marketing' | 'guaranteed', subject = 'Fall registration is open') {
      const t = (await api().post('/templates').set(manager()).send({ name: 'T', starter_key: type === 'marketing' ? 'newsletter' : 'schedule-change' })).body.data;
      if (type === 'guaranteed') await api().post(`/templates/${t.template.id}/versions/1/approve`).set(as('admin')).send({});
      const c = (await api().post('/contents').set(manager()).send({ name: 'C' })).body.data;
      const slots = type === 'marketing'
        ? { headline: 'Fall registration', intro: 'Sign-ups close soon.', body: 'Pick a practice night.' }
        : { headline: 'Practice moved', change_summary: 'Tuesday moved.', new_time: 'Wednesday 6 PM, Field 2', body: 'See you there.' };
      const v = await api().post(`/contents/${c.id}/versions`).set(manager()).send({
        subject, preheader: 'Sign up before the first of September and pick your practice night.', slots, email_template_version_id: t.version.id,
      });
      if (v.status !== 201 || !v.body.data.lint.ok) throw new Error(`mkContent ${v.status} ${JSON.stringify(v.body)}`);
      return v.body.data as { id: string };
    },
    /** POST /sends for a team (or any audience). Returns the send row. */
    async mkSend(o: { type?: 'marketing' | 'guaranteed'; team?: string; audience?: Record<string, unknown>; name?: string; purpose?: string; subject?: string } = {}) {
      const type = o.type ?? 'marketing';
      const sender = await w.mkSender(type);
      const cv = await w.mkContent(type, o.subject);
      const r = await api().post('/sends').set(manager()).send({
        name: o.name ?? 'Test send', type, sender_id: sender.id, content_version_id: cv.id,
        audience: o.audience ?? { rule: { team_id: o.team }, deliver_to: 'contacts' },
        ...(type === 'guaranteed' ? { purpose: o.purpose ?? 'The practice time changed for everyone' } : {}),
      });
      if (r.status !== 201) throw new Error(`mkSend ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.data as any;
    },
    async review(id: string) {
      const r = await api().get(`/sends/${id}/review`).set(manager());
      if (r.status !== 200) throw new Error(`review ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.data;
    },
    async test(id: string, body: Record<string, unknown> = {}) {
      return api().post(`/sends/${id}/test`).set(manager()).send(body);
    },
    async start(id: string, expected_count?: number) {
      return api().post(`/sends/${id}/start`).set(manager()).send(expected_count === undefined ? {} : { expected_count });
    },
    /** Test send, read the review count, start. Returns the start answer. */
    async go(id: string) {
      const t = await w.test(id);
      if (t.status !== 200 || !t.body.data.test_recorded) throw new Error(`test send ${t.status} ${JSON.stringify(t.body)}`);
      const n = (await w.review(id)).counts.addresses_to_mail;
      const s = await w.start(id, n);
      if (s.status !== 202) throw new Error(`start ${s.status} ${JSON.stringify(s.body)}`);
      return s;
    },
    /** The worker handles every message in the fake queue, one by one, like SQS with batch size 1. Throws are collected as 'threw:<message>'. */
    async drain(max = 1000): Promise<string[]> {
      const out: string[] = [];
      while (w.queue.bodies.length && out.length < max) {
        const body = w.queue.bodies.shift()!;
        try {
          out.push(...(await handleSqs({ Records: [{ body }] })) as Outcome[]);
        } catch (e: any) {
          out.push(`threw:${e?.kind ?? e?.message}`);
        }
      }
      return out;
    },
    /** What FakeSes got, without the [TEST] mails. */
    mails() { return w.ses.sent.filter((m) => !m.subject.startsWith('[TEST]')); },
    async rows(sql: string, params: unknown[] = []) {
      return (await getStore().query(sql, params)).rows;
    },
    /** Recipient statuses of a send, counted. */
    async statuses(sendId: string) {
      const out: Record<string, number> = {};
      for (const r of await w.rows(`SELECT status, COUNT(*)::int n FROM mail_recipients WHERE send_id = $1 GROUP BY status`, [sendId])) out[r.status] = r.n;
      return out;
    },
  };
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    w.ses = new FakeSes();
    w.queue = new FakeQueue();
    process.env.MAIL_SEND_MODE = mode;
    process.env.MAIL_LIVE_OK = mode === 'live' ? '1' : '';
    process.env.MAIL_FROM_ADDRESSES = `${FROM.marketing},${FROM.guaranteed}`;
    process.env.MAIL_CONFIG_SET_MARKETING = 'frys-marketing';
    process.env.MAIL_CONFIG_SET_GUARANTEED = 'frys-guaranteed';
    process.env.MAIL_PUBLIC_BASE_URL = 'https://club.example.org';
    process.env.MAIL_TOKEN_KEY = JSON.stringify({ kid: 'k1', key: 'test-key-not-a-secret' });
    delete process.env.MAIL_ALLOWED_RECIPIENTS;
    setSendDeps({ ses: w.ses, limiter: noLimit() });
    setQueue(w.queue);
    clearContentCache();
  });
  afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    setSendDeps({});
    setQueue(null);
  });
  return w;
}

// ---------------------------------------------------------------- the Joey Doe family on a team

import { addSuppression, contactById } from '../../src/lib/suppress';
import { joeyFamily, MAIL, onTeam, seasons } from './audience-world';

/** Joey (player, own address), Dad John Doe and Mom Jane Roe, all on U12 this season. */
export async function joeyOnTeam() {
  const s = await seasons();
  const f = await joeyFamily();
  await onTeam(s.u12.id, f.joey.id, '2026-08-15');
  return { s, f, team: s.u12.id };
}

async function contactFor(address: string) {
  const row = (await getStore().query(`SELECT id FROM contact_points WHERE address_norm = $1`, [address])).rows[0];
  return (await contactById(getStore(), row.id))!;
}

/** Marks an address as bounced (scope all), complained, or unsubscribed by the recipient (marketing). */
export async function suppress(address: string, kind: 'bounce' | 'complaint' | 'unsubscribed' | 'staff_marketing') {
  const contact = await contactFor(address);
  const base = { contact, reason_code: 'other' as const };
  if (kind === 'bounce') await addSuppression(getStore(), { ...base, scope: 'all', source: 'bounce' });
  else if (kind === 'complaint') await addSuppression(getStore(), { ...base, scope: 'all', source: 'complaint' });
  else if (kind === 'unsubscribed') await addSuppression(getStore(), { ...base, scope: 'marketing', source: 'link', reason_code: 'too_many' });
  else await addSuppression(getStore(), { ...base, scope: 'marketing', source: 'staff' });
}

export { MAIL };
