'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { useIsAdmin } from './parts';
import { SendingCard } from './StatusBar';
import { KIND_LABEL, SETTING_LABEL, mailApi, orderSettings, type MailApi, type SettingRow, type Sender } from '../../lib/mail-api';

// PR 1 moved SendingCard to StatusBar.tsx. PR 9 deletes this re-export in its own rewrite.
export { SendingCard };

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
        <input className={field} value={value} readOnly={!edit} onChange={(e) => setValue(e.target.value)} />
      </Labeled>
      <p className={`text-sm ${muted}`}>{meta.help}</p>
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
