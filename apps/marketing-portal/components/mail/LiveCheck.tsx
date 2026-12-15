'use client';

import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { ApiError } from '../../lib/api';
import IdChip from '../IdChip';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, NotFoundPanel, PeoplePage, card, muted, useLoad } from '../people/parts';
import { Confirm, useIsAdmin } from './parts';
import { LIVE_CHECK, SETTINGS } from '../../lib/mail-routes';
import { KILL_CONFIRM_ON, MODE_LABEL, mailApi, reportHref, sendHref, type MailApi, type SendControl } from '../../lib/mail-api';
import { SENDER_ADDRESS, SIM_DOMAIN, freshSteps, isCheck, newLabel, parseLabel, runLiveCheck, verdict, type Step } from '../../lib/mail-live-check';

export const WARNING = `This sends 3 test mails to Amazon's simulator addresses only (success@, bounce@ and complaint@${SIM_DOMAIN}). No real person gets any mail.`;
const TONE = { pending: 'plain', running: 'warn', pass: 'ok', fail: 'bad' } as const;
const WORD = { pending: 'Waiting', running: 'Working', pass: 'PASS', fail: 'FAIL' } as const;

/** The raw API answer, folded away until asked for. */
export function StepRow({ s }: { s: Step }) {
  return (
    <li className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{s.title}</span>
        <Badge tone={TONE[s.status]}>{WORD[s.status]}</Badge>
      </div>
      <p className="text-sm">{s.plain}</p>
      {s.raw !== null && (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm underline underline-offset-2">Show the raw answer</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-neutral-100 p-2 text-xs dark:bg-neutral-900">{JSON.stringify(s.raw, null, 2)}</pre>
        </details>
      )}
    </li>
  );
}

/** Verdict and the stop button. Always on screen, so a stop is one tap away while the run goes on. */
export function StatusBar({ steps, running, control, onStop, stopping }: { steps: Step[]; running: boolean; control: SendControl | null; onStop: () => void | Promise<void>; stopping: boolean }) {
  const v = verdict(steps, running);
  const tone = v.kind === 'pass' ? 'ok' : v.kind === 'fail' ? 'bad' : v.kind === 'running' ? 'warn' : 'plain';
  return (
    <section aria-label="Verdict" className="sticky top-0 z-10 grid gap-2 rounded-lg border border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="flex flex-wrap items-center gap-2 font-semibold"><span>Verdict:</span><Badge tone={tone}>{v.text}</Badge></p>
        <Confirm text={KILL_CONFIRM_ON} yes="Yes, stop all sending" busy={stopping} onYes={onStop}>
          {(open) => <button type="button" onClick={open} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">Stop all sending</button>}
        </Confirm>
      </div>
      {control && (
        <p className={`text-sm ${muted}`}>Mode: {MODE_LABEL[control.mode] ?? control.mode}. Kill switch: {control.kill_switch.paused ? 'ON, all sending is stopped' : 'off'}.</p>
      )}
    </section>
  );
}

export function LiveCheckBody({ admin, steps, running, control, label, sendId, onRun, onStop, stopping, error }: {
  admin: boolean; steps: Step[]; running: boolean; control: SendControl | null; label: string | null; sendId: string | null;
  onRun: () => void; onStop: () => void | Promise<void>; stopping: boolean; error: string | null;
}) {
  if (!admin) return <div role="status" className={card}><p className="font-medium">Only an admin can run the live check.</p><a href={SETTINGS} className={`${secondary} inline-flex items-center justify-self-start`}>Back to Email settings</a></div>;
  return (
    <>
      <p role="alert" className="rounded-md bg-amber-100 p-3 font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">{WARNING}</p>
      <StatusBar steps={steps} running={running} control={control} onStop={onStop} stopping={stopping} />
      <section className={card} aria-label="Run">
        <p className="text-sm">The check uses your own sign-in. It picks the sender {SENDER_ADDRESS} and its own test layout and message. You enter nothing. It takes up to 4 minutes. Keep this page open.</p>
        <p className={`text-sm ${muted}`}>It refuses to start unless the sending mode is "allowlist" and the kill switch is off. The mode is switched through Terraform by a worker, not here.</p>
        <BusyButton busy={running} busyLabel="Running…" onClick={onRun} className="justify-self-start">Run live check</BusyButton>
        {label && <p className="flex flex-wrap items-center gap-2 text-sm"><span className={muted}>Label of this run:</span><code>{label}</code></p>}
        {sendId && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <IdChip id={sendId} label="Send ID" />
            <a href={sendHref(sendId)} className="inline-flex min-h-11 items-center underline underline-offset-2">Open the send</a>
            <a href={reportHref(sendId)} className="inline-flex min-h-11 items-center underline underline-offset-2">Open the report</a>
          </p>
        )}
        {error && <Alert>{error}</Alert>}
      </section>
      <section aria-label="Steps" className="grid gap-2">
        <h2 className="text-lg font-semibold">Steps ({steps.filter(isCheck).length} checks)</h2>
        <ol className="grid gap-2">{steps.map((s) => <StepRow key={s.key} s={s} />)}</ol>
      </section>
    </>
  );
}

/** Admin only. Runs the same 11 checks as the ses:check script, from the browser, with the signed-in session. */
export default function LiveCheck() {
  const shared = useApi();
  const api: MailApi = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [label, setLabel] = useQueryParam('label');
  const [sendParam, setSend, ready] = useQueryParam('send');
  const sendId = sendParam;
  const control = useLoad(() => api.sendControl(), [api]);
  const found = useLoad(() => (sendId ? api.send(sendId) : Promise.resolve(null)), [api, sendId]);
  const [steps, setSteps] = useState<Step[]>(freshSteps);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stopped = useRef(false);
  const notFound = found.error instanceof ApiError && (found.error.status === 404 || found.error.status === 400) && !!found.error.code;

  async function run() {
    stopped.current = false; setErr(null); setRunning(true); setSteps(freshSteps());
    const l = newLabel();
    setLabel(l); setSend(null);
    try { await runLiveCheck(shared, { label: l, onUpdate: setSteps, shouldStop: () => stopped.current, onSend: (id) => setSend(id) }); }
    catch (e) { setErr(msg(e, 'The check stopped with an error.')); }
    finally { setRunning(false); control.reload(); }
  }
  async function stop() {
    stopped.current = true; setStopping(true); setErr(null);
    try { await api.pauseAll('stopped from the live check'); pushToast({ text: 'All sending is stopped.' }); }
    catch (e) { setErr(msg(e, 'Could not stop sending. Use Stop all sending on Email settings.')); } finally { setStopping(false); control.reload(); }
  }

  const body = () => {
    if (ready && sendId && notFound) return <NotFoundPanel what="send" id={sendId} backHref={LIVE_CHECK} backLabel="Back to the live check" />;
    return (
      <>
        <LoadState busy={control.busy} error={control.error} onRetry={control.reload} message="Loading the sending state" />
        <LiveCheckBody admin={admin} steps={steps} running={running} control={control.data?.data ?? null} label={parseLabel(label)} sendId={sendId} onRun={run} onStop={stop} stopping={stopping} error={err} />
      </>
    );
  };
  return (
    <PeoplePage title="Live check" linkParams={{ label: parseLabel(label), send: sendId }} actions={<a href={SETTINGS} className={`${secondary} inline-flex items-center`}>Email settings</a>}>
      {body()}
    </PeoplePage>
  );
}
