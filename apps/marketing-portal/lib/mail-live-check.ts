// Live check of the mail path against the Amazon SES MAILBOX SIMULATOR, run from the portal by a signed-in admin.
// It is the same 11 checks as services/12-mail/scripts/ses-simulator-check.ts, but it uses the portal's own signed-in API client,
// so no token is shown, copied or stored. Pure logic lives here so it tests in node. The page is components/mail/LiveCheck.tsx.
//
//   Mail goes ONLY to success@, bounce@ and complaint@ simulator.amazonses.com (with a +label). The domain is fixed below and
//   every address is checked against it before it is used. Nothing here changes the sending mode: the mode is read, never written.
//   The second send is created, reviewed and canceled. It is never started.

import type { Api } from './api';
import { slotNames } from './mail-api';

export const SIM_DOMAIN = 'simulator.amazonses.com';
export const KINDS = ['success', 'bounce', 'complaint'] as const;
export type SimKind = (typeof KINDS)[number];
export const SENDER_ADDRESS = 'news@flatheadrapids.com';
export const LAYOUT_NAME = 'Live check layout (simulator)';
export const MESSAGE_NAME = 'Live check message (simulator)';
const P = '/mail/v1';
const enc = encodeURIComponent;

export const isSimulator = (a: string) => new RegExp(`^(success|bounce|complaint)(\\+[a-z0-9]{1,20})?@${SIM_DOMAIN.replace(/\./g, '\\.')}$`, 'i').test(a);
export function simAddress(kind: SimKind, label: string): string {
  if (!/^[a-z0-9]{1,20}$/i.test(label)) throw new Error('The label must be 1 to 20 letters or digits');
  return `${kind}+${label}@${SIM_DOMAIN}`;
}
/** Every address goes through here before it is saved or mailed. */
export function safeAddress(a: string): string {
  if (!isSimulator(a)) throw new Error(`${a} is not a simulator address. The live check mails simulator addresses only.`);
  return a.toLowerCase();
}
/** A new label for each run, so the bounce and complaint addresses of an older run are never reused. */
export const newLabel = (now = Date.now(), rnd = Math.random()) => `lc${now.toString(36)}${Math.floor(rnd * 1296).toString(36).padStart(2, '0')}`.slice(0, 20);
export const parseLabel = (v: string | null): string | null => (v && /^[a-z0-9]{1,20}$/i.test(v) ? v : null);

export type StepStatus = 'pending' | 'running' | 'pass' | 'fail';
export interface Step { key: string; title: string; status: StepStatus; plain: string; raw: unknown }
export const STEP_DEFS: { key: string; title: string }[] = [
  { key: 'mode', title: '1. Sending mode lets only test mail through' },
  { key: 'kill', title: '2. The kill switch is off' },
  { key: 'ready', title: 'Set up: sender, layout and message' },
  { key: 'people', title: '3. Three simulator people and a group exist' },
  { key: 'test', title: '4. The test send is accepted' },
  { key: 'review', title: '5. Review: 3 addresses, only simulator addresses, no blockers' },
  { key: 'report', title: '6. Start the send. Report: delivered 1, bounced 1, spam 1' },
  { key: 'sup_bounce', title: '7. bounce@ is blocked for all mail' },
  { key: 'sup_complaint', title: '8. complaint@ is blocked for all mail' },
  { key: 'sup_success', title: '9. success@ is not blocked' },
  { key: 'events', title: '10. Raw events stored: delivery, bounce, complaint' },
  { key: 'second', title: '11. A second send would mail 1 address (created, reviewed, canceled, never started)' },
];
export const freshSteps = (): Step[] => STEP_DEFS.map((d) => ({ ...d, status: 'pending' as const, plain: 'Not run yet.', raw: null }));
/** The 11 numbered checks. "Set up" is not one of them. */
export const isCheck = (s: Step) => s.key !== 'ready';

export type Verdict = { kind: 'idle' | 'running' | 'pass' | 'fail'; text: string };
export function verdict(steps: Step[], running: boolean): Verdict {
  const checks = steps.filter(isCheck);
  const failed = steps.filter((s) => s.status === 'fail').length;
  if (failed) return { kind: 'fail', text: `FAIL. ${failed} of ${checks.length} steps failed.${running ? ' Stopping.' : ''}` };
  if (running) return { kind: 'running', text: `Running. ${checks.filter((s) => s.status === 'pass').length} of ${checks.length} checks passed so far.` };
  if (checks.every((s) => s.status === 'pass')) return { kind: 'pass', text: `PASS. All ${checks.length} checks passed.` };
  return { kind: 'idle', text: 'Not run yet.' };
}

/** The plain refusal for a sending mode that is not "allowlist". */
export function modeRefusal(mode: string): string {
  if (mode === 'live') return 'Sending mode is live. The live check does not run on live.';
  return `Sending mode is "${mode}", not "allowlist". The mode is switched through Terraform by a worker, not here. Ask for it to be set to allowlist, then run the check again.`;
}

export interface RunOptions {
  label: string;
  onUpdate: (steps: Step[]) => void;
  /** Called with the id of the first send, as soon as it exists. */
  onSend?: (id: string) => void;
  /** True once the person pressed Stop all sending. The run ends at the next step. */
  shouldStop?: () => boolean;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const short = (e: unknown) => String((e as { message?: string })?.message ?? e).slice(0, 300);
const asObj = (x: unknown): Record<string, any> => (x && typeof x === 'object' ? (x as Record<string, any>) : {});

class Halt extends Error {}

export async function runLiveCheck(api: Pick<Api, 'request'>, o: RunOptions): Promise<Step[]> {
  const steps = freshSteps();
  const sleep = o.sleep ?? wait;
  const now = o.now ?? Date.now;
  const emit = () => o.onUpdate(steps.map((s) => ({ ...s })));
  const get = (k: string) => steps.find((s) => s.key === k)!;
  const set = (k: string, status: StepStatus, plain: string, raw: unknown = null) => { const s = get(k); s.status = status; s.plain = plain; s.raw = raw; emit(); };
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> => api.request<any>(method, `${P}${path}`, body);
  /** Marks a step running, runs it, marks PASS or FAIL. `stopOnFail` ends the run, like the script returns early. */
  const step = async (k: string, stopOnFail: boolean, fn: () => Promise<{ ok: boolean; plain: string; raw?: unknown }>) => {
    if (o.shouldStop?.()) { set(k, 'fail', 'Stopped. Sending was stopped from this page.'); throw new Halt('stopped'); }
    set(k, 'running', 'Working…');
    let r: { ok: boolean; plain: string; raw?: unknown };
    try { r = await fn(); } catch (e) { set(k, 'fail', `The call failed: ${short(e)}`, asObj(e).code ?? null); throw new Halt(short(e)); }
    set(k, r.ok ? 'pass' : 'fail', r.plain, r.raw ?? null);
    if (!r.ok && stopOnFail) throw new Halt(r.plain);
  };

  const ids: string[] = [];
  let senderId = '';
  let contentVersionId = '';
  let groupId = '';

  const addr = (k: SimKind) => safeAddress(simAddress(k, o.label));
  const runName = `Live check ${o.label} ${new Date(now()).toISOString().slice(0, 16)}`;
  const mk = async (name: string) => (await call('POST', '/sends', { name, type: 'marketing', sender_id: senderId, content_version_id: contentVersionId, audience: { group_id: groupId, deliver_to: 'subjects' } })).data;

  try {
    await step('mode', true, async () => {
      const ctl = await call('GET', '/send-control');
      const mode = String(ctl.data?.mode);
      return mode === 'allowlist' ? { ok: true, plain: 'Sending mode is "allowlist". Only simulator addresses can get mail.', raw: ctl } : { ok: false, plain: modeRefusal(mode), raw: ctl };
    });
    await step('kill', true, async () => {
      const ctl = await call('GET', '/send-control');
      const ks = ctl.data?.kill_switch;
      return ks?.paused === false ? { ok: true, plain: 'The kill switch is off.', raw: ks } : { ok: false, plain: `The kill switch is on${ks?.reason ? ` (${ks.reason})` : ''}. An admin must allow sending again on Mail settings, then run the check again.`, raw: ks };
    });

    await step('ready', true, async () => {
      const senders: any[] = (await call('GET', '/senders')).data ?? [];
      const sender = senders.find((s) => s.kind === 'marketing' && s.active === true && String(s.from_address).toLowerCase() === SENDER_ADDRESS);
      if (!sender) return { ok: false, plain: `There is no active news and updates sender for ${SENDER_ADDRESS}. Check Mail settings.`, raw: senders };
      senderId = sender.id;
      const layouts: any[] = (await call('GET', '/templates?kind=marketing&limit=200')).data ?? [];
      let layout = layouts.find((t) => t.name === LAYOUT_NAME && t.starter_key === 'newsletter' && !t.archived);
      let layoutVersion: any;
      if (layout) layoutVersion = (await call('GET', `/templates/${enc(layout.id)}`)).data?.version;
      else { const c = (await call('POST', '/templates', { name: LAYOUT_NAME, starter_key: 'newsletter' })).data; layout = c.template; layoutVersion = c.version; }
      if (!layoutVersion?.id) return { ok: false, plain: 'The simulator layout has no saved version.', raw: layout };
      if (layoutVersion.lint && layoutVersion.lint.ok === false) return { ok: false, plain: `The simulator layout has problems: ${layoutVersion.lint.errors.map((e: { message: string }) => e.message).join(' ')}`, raw: layoutVersion.lint };
      const contents: any[] = (await call('GET', '/contents?limit=200')).data ?? [];
      let content = contents.find((c) => c.name === MESSAGE_NAME && !c.archived);
      if (!content) content = (await call('POST', '/contents', { name: MESSAGE_NAME })).data;
      const cur = (await call('GET', `/contents/${enc(content.id)}`)).data?.version;
      let version = cur && cur.email_template_version_id === layoutVersion.id && cur.lint?.ok === true ? cur : null;
      if (!version) {
        const slots: Record<string, string> = {};
        for (const n of slotNames(String(layoutVersion.mjml ?? ''))) slots[n] = fill(n);
        version = (await call('POST', `/contents/${enc(content.id)}/versions`, { subject: 'Simulator check', preheader: 'Test only', slots, email_template_version_id: layoutVersion.id })).data;
      }
      if (!version?.lint?.ok) return { ok: false, plain: `The simulator message has problems: ${(version?.lint?.errors ?? []).map((e: { message: string }) => e.message).join(' ') || 'not checked'}`, raw: version?.lint };
      contentVersionId = version.id;
      return { ok: true, plain: `Using sender ${SENDER_ADDRESS}, layout "${LAYOUT_NAME}" and message "${MESSAGE_NAME}" (version ${version.version}). Nothing was entered by hand.`, raw: { sender_id: senderId, layout_version_id: layoutVersion.id, content_version_id: contentVersionId } };
    });

    await step('people', true, async () => {
      for (const k of KINDS) {
        const last = `${k[0].toUpperCase()}${k.slice(1)} ${o.label}`;
        const person = (await call('POST', '/people', { first_name: 'Simulator', last_name: last })).data;
        await call('POST', `/people/${enc(person.id)}/addresses`, { address: addr(k) });
        ids.push(person.id);
      }
      const group = (await call('POST', '/groups', { name: runName, deliver_to: 'subjects', person_ids: ids })).data;
      groupId = group.id;
      return { ok: ids.length === 3 && group.member_count === 3, plain: `Made 3 simulator people (${KINDS.map((k) => addr(k)).join(', ')}) and group ${group.id}.`, raw: group };
    });

    let sendId = '';
    await step('test', true, async () => {
      const send = await mk(`${runName} (1)`);
      sendId = send.id; o.onSend?.(send.id);
      const to = [safeAddress(addr('success'))];
      const test = await call('POST', `/sends/${enc(send.id)}/test`, { to });
      return { ok: test.data?.test_recorded === true, plain: test.data?.test_recorded === true ? `Test mail accepted for ${to[0]}.` : 'The test send was not accepted.', raw: test };
    });
    await step('review', true, async () => {
      const review = (await call('GET', `/sends/${enc(sendId)}/review`)).data;
      const mailTo: string[] = (review.samples ?? []).map((s: { to: string }) => s.to);
      const strays = mailTo.filter((a) => !isSimulator(a));
      const blockers: { code: string }[] = review.blockers ?? [];
      const ok = review.counts?.addresses_to_mail === 3 && strays.length === 0 && blockers.length === 0;
      return { ok, plain: `${review.counts?.addresses_to_mail} addresses would get mail. Blockers: ${blockers.map((b) => b.code).join(', ') || 'none'}.${strays.length ? ` NOT A SIMULATOR ADDRESS: ${strays.join(', ')}.` : ''}`, raw: review };
    });

    await step('report', false, async () => {
      await call('POST', `/sends/${enc(sendId)}/start`, { expected_count: 3 });
      const deadline = now() + (o.waitMs ?? 180_000);
      let rep: any = null;
      for (;;) {
        rep = (await call('GET', `/sends/${enc(sendId)}/report`)).data;
        const h = rep.headline;
        if (h.delivered >= 1 && h.bounced >= 1 && h.complained >= 1) break;
        if (now() > deadline || o.shouldStop?.()) break;
        set('report', 'running', `Waiting for Amazon's answers. Mailed ${h.mailed}, delivered ${h.delivered}, bounced ${h.bounced}, spam ${h.complained}.`, rep);
        await sleep(o.pollMs ?? 5000);
      }
      const h = rep.headline;
      const ok = h.delivered === 1 && h.bounced === 1 && h.complained === 1 && h.mailed === 3;
      return { ok, plain: `Mailed ${h.mailed}, delivered ${h.delivered}, bounced ${h.bounced}, spam ${h.complained}. Failed ${rep.other?.failed}, unknown ${rep.other?.unknown}, still waiting ${rep.other?.accepted_no_result_yet}.`, raw: rep };
    });

    const sup = async (k: SimKind): Promise<any[]> => (await call('GET', `/suppressions?q=${enc(addr(k))}`)).data ?? [];
    await step('sup_bounce', false, async () => { const r = await sup('bounce'); return { ok: r.some((x) => x.scope === 'all' && x.source === 'bounce'), plain: `${r.length} block row(s) for bounce@.`, raw: r }; });
    await step('sup_complaint', false, async () => { const r = await sup('complaint'); return { ok: r.some((x) => x.scope === 'all' && x.source === 'complaint'), plain: `${r.length} block row(s) for complaint@.`, raw: r }; });
    await step('sup_success', false, async () => { const r = await sup('success'); return { ok: r.length === 0, plain: `${r.length} block row(s) for success@.`, raw: r }; });
    await step('events', false, async () => {
      const ev: { event_type: string }[] = (await call('GET', `/sends/${enc(sendId)}/events?limit=200`)).data ?? [];
      const types = [...new Set(ev.map((e) => e.event_type))].sort();
      return { ok: ['delivery', 'bounce', 'complaint'].every((t) => types.includes(t)), plain: `Event types stored: ${types.join(', ') || 'none'}.`, raw: ev };
    });
    await step('second', false, async () => {
      const second = await mk(`${runName} (2)`);
      const r2 = (await call('GET', `/sends/${enc(second.id)}/review`)).data;
      const reasons: string[] = (r2.skipped?.items ?? []).map((s: { reason: string }) => s.reason).sort();
      const ok = r2.counts?.addresses_to_mail === 1 && reasons.includes('bounced') && reasons.includes('complained');
      await call('POST', `/sends/${enc(second.id)}/cancel`, {});
      return { ok, plain: `${r2.counts?.addresses_to_mail} address would get mail. Skipped: ${reasons.join(', ') || 'none'}. This send was canceled and never started.`, raw: r2 };
    });
  } catch (e) {
    if (!(e instanceof Halt)) throw e;
  }
  return steps;
}

/** Test words for a layout slot. Links are https, the rest is plain words. */
export function fill(name: string): string {
  if (name.endsWith('_url') && name !== 'image_url') return 'https://flatheadrapids.com';
  if (name === 'image_url' || name === 'image_alt' || name === 'who_to_ask') return '';
  if (name === 'button_text') return 'Open the site';
  if (name === 'headline') return 'Simulator check';
  return 'This is a test for the mail system. Nobody receives it.';
}
