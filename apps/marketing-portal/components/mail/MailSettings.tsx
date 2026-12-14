'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { Confirm, useIsAdmin } from './parts';
import { KIND_LABEL, KILL_CONFIRM_OFF, KILL_CONFIRM_ON, KILL_HELP, MODE_HELP, MODE_LABEL, SETTING_LABEL, mailApi, modeWarning, orderSettings, type MailApi, type SendControl, type SettingRow, type Sender } from '../../lib/mail-api';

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

function Row({ s, admin, api, onSaved }: { s: SettingRow; admin: boolean; api: MailApi; onSaved: () => void }) {
  const meta = SETTING_LABEL[s.key];
  const [value, setValue] = useState(s.value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const edit = admin && meta.editable;
  async function save() {
    setBusy(true); setErr(null);
    try { await api.saveSettings({ [s.key]: value.trim() }); pushToast({ text: `${meta.label} saved.` }); onSaved(); }
    catch (e) { setErr(msg(e, 'Could not save.')); } finally { setBusy(false); }
  }
  return (
    <form className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700" onSubmit={(e) => { e.preventDefault(); if (edit && value.trim()) void save(); }}>
      <Labeled label={meta.label}>
        {s.key === 'postal_address'
          ? <textarea className={`${field} min-h-24 py-2`} value={value} readOnly={!edit} maxLength={300} onChange={(e) => setValue(e.target.value)} />
          : <input className={field} value={value} readOnly={!edit} onChange={(e) => setValue(e.target.value)} />}
      </Labeled>
      <p className={`text-sm ${muted}`}>{meta.help}</p>
      {s.key === 'postal_address' && !s.value.trim() && <p role="alert" className="text-sm font-medium text-amber-800 dark:text-amber-200">Not set yet. News and updates cannot start until this is filled in.</p>}
      {s.updated_at && <p className={`text-sm ${muted}`}>Changed {when(s.updated_at)}</p>}
      {edit && <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!value.trim() || value.trim() === s.value} className="justify-self-start">Save</BusyButton>}
      {err && <Alert>{err}</Alert>}
    </form>
  );
}

function Senders({ rows }: { rows: Sender[] }) {
  return (
    <section className={card} aria-label="Senders">
      <h2 className="text-lg font-semibold">Who mail comes from</h2>
      <p className={`text-sm ${muted}`}>Each kind of mail has its own From address. Adding or changing one is done by an admin in the service.</p>
      <ul className="grid gap-2">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
            <div className="grid min-w-0 gap-1">
              <span className="font-medium">{s.display_name} &lt;{s.from_address}&gt;</span>
              <span className={`text-sm ${muted}`}>{s.reply_to ? `Replies go to ${s.reply_to}` : 'No reply-to address'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2"><Badge tone="plain">{KIND_LABEL[s.kind]}</Badge>{!s.active && <Badge tone="warn">Switched off</Badge>}<IdChip id={s.id} label="Sender ID" /></div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function MailSettings() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const control = useLoad(() => api.sendControl(), [api]);
  const settings = useLoad(() => api.settings(), [api]);
  const senders = useLoad(() => api.senders(), [api]);
  return (
    <PeoplePage title="Mail settings" linkParams={{}} actions={<a href="/mail/" className={`${secondary} inline-flex items-center`}>Mail home</a>}>
      <LoadState busy={control.busy} error={control.error} onRetry={control.reload} message="Loading the sending state" />
      {control.data && <SendingCard c={control.data.data} admin={admin} api={api} onChanged={control.reload} />}
      <LoadState busy={settings.busy} error={settings.error} onRetry={settings.reload} message="Loading settings" />
      {settings.data && (
        <section className="grid gap-3" aria-label="Settings">
          <h2 className="text-lg font-semibold">Club settings</h2>
          {!admin && <p className={`text-sm ${muted}`}>Only an admin can change these.</p>}
          {orderSettings(settings.data.data).map((s) => <Row key={`${s.key}-${s.value}`} s={s} admin={admin} api={api} onSaved={settings.reload} />)}
        </section>
      )}
      {senders.data && <Senders rows={senders.data.data} />}
      {admin && (
        <section className={card} aria-label="Live check">
          <h2 className="text-lg font-semibold">Live check</h2>
          <p className={`text-sm ${muted}`}>Proves the whole mail path with 3 test mails to Amazon&apos;s simulator addresses. No real person gets mail. Admins only.</p>
          <a href="/mail/live-check/" className={`${secondary} inline-flex items-center justify-self-start`}>Open the live check</a>
        </section>
      )}
    </PeoplePage>
  );
}
