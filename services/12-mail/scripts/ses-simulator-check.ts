// Live check of the whole mail path against the Amazon SES MAILBOX SIMULATOR, for the day the owner switches on `allowlist` mode on staging.
// It talks to the mail API like a staff member does (so it exercises the gate, the queue, SES, SNS, SQS and the events worker end to end).
//
//   Mails go ONLY to  success@ / bounce@ / complaint@simulator.amazonses.com  (with an optional +label). The script refuses every other address.
//   It does NOTHING until you add --yes. Without --yes it prints the plan and exits. Nobody ran it against SES when it was written.
//
//   MAIL_API_TOKEN=<a staff sign-in token>  npm run ses:check -- --api https://<gateway>/mail/v1 \
//       --sender-id <marketing sender uuid> --content-version-id <marketing content version uuid> [--label run2] [--yes]
//
// What it checks, in order (each line prints PASS or FAIL; the exit code is 1 when any failed):
//   1 mode is allowlist (or live with --allow-live) and the kill switch is off     2 3 simulator people and a group exist
//   3 a marketing send to the group reviews as 3 addresses, with no blockers       4 a test send goes out, then Start
//   5 the report reaches delivered 1, bounced 1, complained 1 (SES -> SNS -> SQS -> events worker worked)
//   6 bounce@ and complaint@ now have an "all mail" suppression, success@ has none   7 the raw events exist
//   8 a second send to the same group would mail only 1 address (the other 2 skipped as bounced and complained). It is created, reviewed and canceled, never started.
// The bounce and complaint suppressions stay (nobody may remove them by accident). Use `--label` on the next run: bounce+run2@ is a new address.
// The reputation guard (5% bounces) does not trip: it needs at least 50 mails in the send.
export const SIM_DOMAIN = 'simulator.amazonses.com';
export const KINDS = ['success', 'bounce', 'complaint'] as const;
export type Kind = (typeof KINDS)[number];

export type Call = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<{ status: number; body: any }>;

export interface Options {
  senderId: string;
  contentVersionId: string;
  label?: string;
  allowLive?: boolean;
  /** Only tests change these. */
  domain?: string;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before every poll. Tests use it to play SES's part; the real run leaves it out. */
  onPoll?: () => Promise<void>;
  log?: (line: string) => void;
}

export interface Check { name: string; ok: boolean; detail: string }

/** The only addresses this script may mail. The domain parameter exists so a test can run the same code on a fake domain; the command line cannot set it. */
export function addressFor(kind: Kind, label: string | undefined, domain = SIM_DOMAIN): string {
  if (label !== undefined && !/^[a-z0-9]{1,20}$/i.test(label)) throw new Error('--label must be 1 to 20 letters or digits');
  return `${kind}${label ? `+${label}` : ''}@${domain}`;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runCheck(call: Call, o: Options): Promise<Check[]> {
  const domain = o.domain ?? SIM_DOMAIN;
  const log = o.log ?? (() => {});
  const sleep = o.sleep ?? wait;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail = ''): boolean => { checks.push({ name, ok, detail }); log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); return ok; };
  const addr = (k: Kind) => addressFor(k, o.label, domain);
  const must = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const r = await call(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} answered ${r.status} ${r.body?.code ?? ''} ${r.body?.message ?? ''}`.trim());
    return r.body;
  };

  try {
    // 1. Is it safe and possible?
    const ctl = (await must('GET', '/send-control')).data;
    const modeOk = ctl.mode === 'allowlist' || (ctl.mode === 'live' && o.allowLive === true);
    if (!add('send mode lets the simulator through', modeOk, `mode is ${ctl.mode}${ctl.mode === 'live' ? ' (add --allow-live to run on live)' : ''}`)) return checks;
    if (!add('kill switch is off', ctl.kill_switch?.paused === false, ctl.kill_switch?.paused ? `on: ${ctl.kill_switch.reason}` : '')) return checks;

    // 2. People and a group
    const ids: string[] = [];
    for (const k of KINDS) {
      const last = k[0].toUpperCase() + k.slice(1) + (o.label ? ` ${o.label}` : ''); // one person per label, so an older address never joins a newer run
      const found = (await must('GET', `/people?q=${encodeURIComponent(`Simulator ${last}`)}`)).data.find((p: any) => p.first_name === 'Simulator' && p.last_name === last);
      const person = found ?? (await must('POST', '/people', { first_name: 'Simulator', last_name: last })).data;
      const have = (await must('GET', `/people/${person.id}/addresses`)).data ?? [];
      if (!have.some((a: any) => String(a.address).toLowerCase() === addr(k))) await must('POST', `/people/${person.id}/addresses`, { address: addr(k) });
      ids.push(person.id);
    }
    const runName = `SES simulator check ${o.label ?? 'run'} ${new Date().toISOString().slice(0, 16)} ${Math.random().toString(36).slice(2, 6)}`;
    const group = (await must('POST', '/groups', { name: runName, deliver_to: 'subjects', person_ids: ids })).data;
    add('3 simulator people and a group exist', ids.length === 3 && group.member_count === 3, `group ${group.id}`);

    // 3. Create the send and test-send it to success@ only (Start needs a test), then review
    const mk = async (name: string) => (await must('POST', '/sends', { name, type: 'marketing', sender_id: o.senderId, content_version_id: o.contentVersionId, audience: { group_id: group.id, deliver_to: 'subjects' } })).data;
    const send = await mk(`${runName} (1)`);
    const test = await must('POST', `/sends/${send.id}/test`, { to: [addr('success')] });
    if (!add('test send accepted', test.data?.test_recorded === true, JSON.stringify(test.data?.results ?? []))) return checks;
    const review = (await must('GET', `/sends/${send.id}/review`)).data;
    const mailTo: string[] = (review.samples ?? []).map((s: any) => s.to);
    const strays = mailTo.filter((a) => !KINDS.some((k) => a === addr(k)));
    if (!add('review: 3 addresses, only simulator addresses, no blockers', review.counts?.addresses_to_mail === 3 && strays.length === 0 && (review.blockers ?? []).length === 0,
      `count ${review.counts?.addresses_to_mail}, blockers ${(review.blockers ?? []).map((b: any) => b.code).join(',') || 'none'}${strays.length ? `, STRAY ${strays.join(',')}` : ''}`)) return checks;

    // 4. Start
    await must('POST', `/sends/${send.id}/start`, { expected_count: 3 });
    log(`started send ${send.id}`);

    // 5. Wait for SES, SNS, SQS and the events worker
    const deadline = Date.now() + (o.waitMs ?? 180_000);
    let rep: any = null;
    for (;;) {
      await o.onPoll?.();
      rep = (await must('GET', `/sends/${send.id}/report`)).data;
      const h = rep.headline;
      if (h.delivered >= 1 && h.bounced >= 1 && h.complained >= 1) break;
      if (Date.now() > deadline) break;
      await sleep(o.pollMs ?? 5000);
    }
    const h = rep.headline;
    add('report: delivered 1, bounced 1, complained 1', h.delivered === 1 && h.bounced === 1 && h.complained === 1 && h.mailed === 3,
      `mailed ${h.mailed}, delivered ${h.delivered}, bounced ${h.bounced}, complained ${h.complained}, failed ${rep.other.failed}, unknown ${rep.other.unknown}, still waiting ${rep.other.accepted_no_result_yet}`);

    // 6. Suppressions
    const sup = async (k: Kind) => (await must('GET', `/suppressions?q=${encodeURIComponent(addr(k))}`)).data as any[];
    const [sb, sc, ss] = [await sup('bounce'), await sup('complaint'), await sup('success')];
    add('bounce@ is suppressed for all mail (source bounce)', sb.some((r) => r.scope === 'all' && r.source === 'bounce'), `${sb.length} row(s)`);
    add('complaint@ is suppressed for all mail (source complaint)', sc.some((r) => r.scope === 'all' && r.source === 'complaint'), `${sc.length} row(s)`);
    add('success@ is not suppressed', ss.length === 0, `${ss.length} row(s)`);

    // 7. Raw events
    const ev = (await must('GET', `/sends/${send.id}/events?limit=200`)).data as any[];
    const types = new Set(ev.map((e) => e.event_type));
    add('events stored: delivery, bounce, complaint', ['delivery', 'bounce', 'complaint'].every((t) => types.has(t)), [...types].sort().join(','));

    // 8. The next send skips the two bad addresses. Never started.
    const second = await mk(`${runName} (2)`);
    const r2 = (await must('GET', `/sends/${second.id}/review`)).data;
    const reasons = (r2.skipped?.items ?? []).map((s: any) => s.reason).sort();
    add('a second send would mail 1 address and skip the bounce and the complaint', r2.counts?.addresses_to_mail === 1 && reasons.includes('bounced') && reasons.includes('complained'), `count ${r2.counts?.addresses_to_mail}, skipped ${reasons.join(',')}`);
    await must('POST', `/sends/${second.id}/cancel`, {});
  } catch (e: any) {
    add('script ran without an error', false, String(e?.message ?? e).slice(0, 300));
  }
  return checks;
}

// ---------------------------------------------------------------- command line

function args(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
    else { out[a.slice(2)] = next; i++; }
  }
  return out;
}

async function main(): Promise<number> {
  const a = args(process.argv.slice(2));
  const api = typeof a.api === 'string' ? a.api.replace(/\/+$/, '') : '';
  const senderId = typeof a['sender-id'] === 'string' ? a['sender-id'] : '';
  const contentVersionId = typeof a['content-version-id'] === 'string' ? a['content-version-id'] : '';
  const label = typeof a.label === 'string' ? a.label : undefined;
  if (!api || !senderId || !contentVersionId) {
    console.error('Usage: MAIL_API_TOKEN=... ses:check --api https://<gateway>/mail/v1 --sender-id <uuid> --content-version-id <uuid> [--label x] [--allow-live] [--yes]');
    return 2;
  }
  const kinds = KINDS.map((k) => addressFor(k, label));
  console.log(`Plan: create 3 people, a group and 2 marketing sends on ${api}.\nMail goes to: ${kinds.join(', ')}\nThe first send is started; the second is only reviewed and canceled.`);
  if (a.yes !== true) { console.log('Nothing was done. Add --yes to run it.'); return 0; }
  const token = process.env.MAIL_API_TOKEN;
  if (!token) { console.error('Set MAIL_API_TOKEN to a staff sign-in token (not on the command line).'); return 2; }
  const call: Call = async (method, path, body) => {
    const res = await fetch(`${api}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const checks = await runCheck(call, { senderId, contentVersionId, label, allowLive: a['allow-live'] === true, log: console.log, waitMs: typeof a['wait-seconds'] === 'string' ? Number(a['wait-seconds']) * 1000 : undefined });
  const failed = checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
  return failed ? 1 : 0;
}

if (typeof require !== 'undefined' && require.main === module) main().then((c) => process.exit(c), (e) => { console.error(e?.message ?? e); process.exit(2); });
