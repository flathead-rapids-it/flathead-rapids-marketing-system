'use client';

// The bar under the Email tabs on every Email page: the sending mode, how many emails are going out, and Stop all sending.
// Also holds SendingCard (the long version, shown on Settings).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import { Alert, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, card, muted, when } from '../people/parts';
import { Confirm, useIsAdmin } from './parts';
import { KILL_CONFIRM_OFF, KILL_CONFIRM_ON, KILL_HELP, MODE_HELP, MODE_LABEL, mailApi, modeWarning, type MailApi, type SendControl } from '../../lib/mail-api';

/** Sending mode (read only) and the kill switch. There is no control here that changes the mode. */
export function SendingCard({ c, admin, api, onChanged }: { c: SendControl; admin: boolean; api: MailApi; onChanged: () => void }) {
  const warn = modeWarning(c.mode);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const on = c.kill_switch.paused;
  async function flip() {
    setBusy(true); setErr(null);
    try { await (on ? api.resumeAll('resumed from the portal') : api.pauseAll('stopped from the portal')); pushToast({ text: on ? 'Sending is allowed again.' : 'All sending is stopped.' }); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not change the kill switch.')); } finally { setBusy(false); }
  }
  return (
    <section className={card} aria-label="Sending">
      <h2 className="text-lg font-semibold">Sending</h2>
      <div className="grid gap-1">
        <p><span className={muted}>Mode: </span><Badge tone={c.mode === 'off' ? 'plain' : c.mode === 'live' ? 'bad' : 'warn'}>{MODE_LABEL[c.mode] ?? c.mode}</Badge></p>
        {c.mode === 'off' && <p className="text-sm">Sending is off. No send can start, and nothing is mailed.</p>}
        {warn && <p role="alert" className="rounded-md bg-amber-100 p-3 font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">{warn}</p>}
        <p className={`text-sm ${muted}`}>{MODE_HELP}</p>
        {c.mode_note && <p className={`text-sm ${muted}`}>{c.mode_note}</p>}
      </div>
      <div className="grid gap-1">
        <p><span className={muted}>Kill switch: </span><Badge tone={on ? 'bad' : 'ok'}>{on ? 'ON: all sending is stopped' : 'Off: sending is allowed'}</Badge></p>
        {on && <p className="text-sm">{c.kill_switch.reason ? `Reason: ${c.kill_switch.reason}. ` : ''}{c.kill_switch.updated_at ? `Since ${when(c.kill_switch.updated_at)}.` : ''}</p>}
        <p className={`text-sm ${muted}`}>{KILL_HELP}</p>
      </div>
      {(!on || admin) && (
        <Confirm text={on ? KILL_CONFIRM_OFF : KILL_CONFIRM_ON} yes={on ? 'Yes, allow sending' : 'Yes, stop all sending'} busy={busy} onYes={flip}>
          {(open) => <button type="button" onClick={open} className={`${on ? secondary : 'min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white'} justify-self-start`}>{on ? 'Allow sending again' : 'Stop all sending'}</button>}
        </Confirm>
      )}
      {on && !admin && <p className={`text-sm ${muted}`}>Only an admin can switch it off.</p>}
      {err && <Alert>{err}</Alert>}
    </section>
  );
}

/** How often the bar asks the service, while the page is visible. */
export const STATUS_POLL_MS = 10_000;

/** "Sending: LIVE" and how many emails are going out. */
export function statusLine(mode: string, sending: number | null): string {
  const m = (MODE_LABEL[mode] ?? mode).toUpperCase();
  if (sending === null) return `Sending: ${m}`;
  return `Sending: ${m}. ${sending === 0 ? 'No emails sending now' : sending === 1 ? '1 email sending now' : `${sending} emails sending now`}`;
}

/** The one question before Stop all sending, with the number of emails going out. */
export function stopText(sending: number | null): string {
  const n = sending === null ? 'Some emails may be' : sending === 0 ? 'No emails are' : sending === 1 ? '1 email is' : `${sending} emails are`;
  return `Stop all sending now? ${n} sending. Nothing more goes out until an admin resumes.`;
}

/** The bar without data fetching, so it tests in node. `control` null = not loaded yet or the service did not answer. */
export function StatusView({ control, sending, admin, busy, error, onStop, onResume }: { control: SendControl | null; sending: number | null; admin: boolean; busy: boolean; error: string | null; onStop: () => void | Promise<void>; onResume: () => void | Promise<void> }) {
  if (!control) return <div role="status" className={`text-sm ${muted}`}>Checking the sending state…</div>;
  const stopped = control.kill_switch.paused;
  return (
    <div className="grid gap-1">
      <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className={`text-sm font-medium ${control.mode === 'live' && !stopped ? 'text-red-800 dark:text-red-200' : ''}`}>
          {stopped ? 'Sending is stopped' : statusLine(control.mode, sending)}
        </p>
        {stopped ? (
          admin
            ? (
              <Confirm text={KILL_CONFIRM_OFF} yes="Yes, allow sending" busy={busy} onYes={onResume}>
                {(open) => <button type="button" onClick={open} className={secondary}>Resume sending</button>}
              </Confirm>
            )
            : <span className={`text-sm ${muted}`}>Ask an admin to resume</span>
        ) : (
          <Confirm text={stopText(sending)} yes="Yes, stop all sending" busy={busy} onYes={onStop}>
            {(open) => <button type="button" onClick={open} className="min-h-11 rounded-lg bg-red-700 px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">Stop all sending</button>}
          </Confirm>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

/** Polls the mode, the kill switch and the number of emails going out. Returns what it last saw. */
export function useSendStatus(api: MailApi) {
  const [control, setControl] = useState<SendControl | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    try { setControl((await api.sendControl()).data); } catch { setControl(null); }
    try {
      const [a, b] = await Promise.all([api.sends({ status: 'sending' }), api.sends({ status: 'queued' })]);
      setSending(a.data.length + b.data.length);
    } catch { setSending(null); }
  }, [api]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, STATUS_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [refresh]);
  return { control, sending, refresh };
}

/** Must sit inside Shell (it needs the API). PeoplePage puts it there. */
export default function StatusBar() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const { control, sending, refresh } = useSendStatus(api);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = (stop: boolean) => async () => {
    setBusy(true); setErr(null);
    try {
      await (stop ? api.pauseAll('stopped from the portal') : api.resumeAll('resumed from the portal'));
      pushToast({ text: stop ? 'All sending is stopped.' : 'Sending is allowed again.' });
      await refresh();
    } catch (e) { setErr(msg(e, 'Could not change the kill switch.')); } finally { setBusy(false); }
  };
  return <StatusView control={control} sending={sending} admin={admin} busy={busy} error={err} onStop={run(true)} onResume={run(false)} />;
}
