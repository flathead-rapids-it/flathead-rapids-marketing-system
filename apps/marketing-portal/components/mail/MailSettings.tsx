'use client';

import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import IdChip from '../IdChip';
import { Alert, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { LIVE_CHECK, OVERVIEW, SETTINGS, TEMPLATE_LAYOUTS } from '../../lib/mail-routes';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { BusyButton, useIsAdmin } from './parts';
import { SendingCard } from './StatusBar';
import { KIND_LABEL, SETTING_LABEL, mailApi, orderSettings, type MailApi, type SettingRow, type Sender } from '../../lib/mail-api';

export const SETTINGS_TABS = [
  { key: 'senders', label: 'Senders' },
  { key: 'sending', label: 'Sending' },
  { key: 'club', label: 'Club' },
  { key: 'admin', label: 'Admin tools' },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]['key'];
/** Null for a missing tab (the first one shows). 'bad' for a value we do not know. */
export function parseSettingsTab(v: string | null): SettingsTab | 'bad' {
  if (!v) return 'senders';
  return SETTINGS_TABS.some((t) => t.key === v) ? (v as SettingsTab) : 'bad';
}
/** Which settings rows sit on which tab. Rate and daily limit are shown on Sending, the rest on Club. */
export const SENDING_KEYS = ['send_rate_per_sec', 'daily_cap'];
export const ROLES_LINE = 'Any staff: pause all sending, send, send a test. Admin only: allow sending again, approve layouts, edit senders and settings.';

/** Until PR 7 the layouts list is a view of the templates page; after it, TEMPLATE_LAYOUTS is its own page. */
export const LAYOUTS_HREF = TEMPLATE_LAYOUTS.includes('layouts') ? TEMPLATE_LAYOUTS : `${TEMPLATE_LAYOUTS}?view=layouts`;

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
      <p className="flex flex-wrap items-center gap-2 text-sm"><IdChip id={s.key} label="Setting key" />{s.updated_at && <span className={muted}>Changed {when(s.updated_at)}</span>}</p>
      {err && <Alert>{err}</Alert>}
      {edit && (
        // Save always sits at the right end of this footer, above the phone tab bar.
        <div className="sticky bottom-[var(--tabbar-space)] z-20 flex justify-end border-t border-neutral-300 bg-white py-2 md:bottom-0 dark:border-neutral-700 dark:bg-neutral-950">
          <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!value.trim() || value.trim() === s.value}>Save</BusyButton>
        </div>
      )}
    </form>
  );
}

/** Same rule as the mail service (normEmail): one address, no spaces, no list. Empty is allowed and means none. Returns the error text or null. */
export function replyToError(v: string): string | null {
  const e = v.trim();
  if (!e) return null;
  return e.length > 254 || !/^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/.test(e) ? 'Enter one email address, like reply@flatheadrapids.com.' : null;
}

function ReplyToEdit({ s, api, onSaved }: { s: Sender; api: MailApi; onSaved: () => void }) {
  const [value, setValue] = useState(s.reply_to ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const bad = replyToError(value);
  const same = value.trim().toLowerCase() === (s.reply_to ?? '');
  async function save(next: string | null) {
    setBusy(true); setErr(null); setSaved(false);
    try { await api.saveSenderReplyTo(s.id, next); setValue(next ?? ''); setSaved(true); pushToast({ text: next ? 'Reply-to saved.' : 'Reply-to cleared.' }); onSaved(); }
    catch (e) { setErr(msg(e, 'Could not save the reply-to address.')); } finally { setBusy(false); }
  }
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (!bad && !same) void save(value.trim() ? value.trim() : null); }}>
      <Labeled label="Reply-to address">
        <input id={`reply-to-${s.id}`} type="email" inputMode="email" autoComplete="off" className={field} value={value} placeholder="None" aria-invalid={bad ? true : undefined}
          onChange={(e) => { setValue(e.target.value); setSaved(false); }} />
      </Labeled>
      {bad && value.trim() && <p className="text-sm text-red-700 dark:text-red-400" role="alert">{bad}</p>}
      {err && <Alert>{err}</Alert>}
      {saved && !err && <p className="text-sm text-green-700 dark:text-green-400" role="status">Saved.</p>}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!!bad || same}>Save</BusyButton>
        {s.reply_to && <BusyButton variant="secondary" busy={busy} busyLabel="Clearing…" onClick={() => void save(null)}>Clear</BusyButton>}
      </div>
    </form>
  );
}

export function Senders({ rows, admin = false, api, onSaved = () => {} }: { rows: Sender[]; admin?: boolean; api?: MailApi; onSaved?: () => void }) {
  return (
    <section className={card} aria-label="Senders">
      <h2 className="text-lg font-semibold">Who mail comes from</h2>
      <p className={`text-sm ${muted}`}>Each kind of mail has its own From address. Adding or changing one is done by an admin in the service.</p>
      {rows.length === 0 && <p>No senders yet.</p>}
      <ul className="grid gap-2">
        {rows.map((s) => (
          <li key={`${s.id}-${s.reply_to ?? ''}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
            <div className="grid min-w-0 gap-1">
              <span className="font-medium">{s.display_name} &lt;{s.from_address}&gt;</span>
              <span className={`text-sm ${muted}`}>{s.reply_to ? `Replies go to ${s.reply_to}` : 'No reply-to address'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2"><Badge tone="plain">{KIND_LABEL[s.kind]}</Badge>{!s.active && <Badge tone="warn">Switched off</Badge>}<IdChip id={s.id} label="Sender ID" /></div>
            {admin && api && <div className="w-full"><ReplyToEdit s={s} api={api} onSaved={onSaved} /></div>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The one-line roles table and, for an admin, the links to the admin pages. */
export function AdminTools({ admin }: { admin: boolean }) {
  return (
    <section className={card} aria-label="Admin tools">
      <h2 className="text-lg font-semibold">Admin tools</h2>
      <p className="text-sm">{ROLES_LINE}</p>
      {admin ? (
        <div className="grid gap-3">
          <div className="grid gap-1">
            <h3 className="font-medium">Live check</h3>
            <p className={`text-sm ${muted}`}>Proves the whole mail path with 3 test mails to Amazon&apos;s simulator addresses. No real person gets mail.</p>
            <a href={LIVE_CHECK} className={`${secondary} inline-flex items-center justify-self-start`}>Open the live check</a>
          </div>
          <div className="grid gap-1">
            <h3 className="font-medium">Layouts</h3>
            <p className={`text-sm ${muted}`}>The shells that emails are built in. Advanced.</p>
            <a href={LAYOUTS_HREF} className={`${secondary} inline-flex items-center justify-self-start`}>Open the layouts</a>
          </div>
        </div>
      ) : <p className={`text-sm ${muted}`}>Only an admin can use these tools.</p>}
    </section>
  );
}

export default function MailSettings() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [tabParam, setTab, ready] = useQueryParam('tab');
  const tab = parseSettingsTab(tabParam);
  const panel = useRef<HTMLDivElement>(null);
  useReveal(panel, tabParam ?? 'senders');
  const control = useLoad(() => api.sendControl(), [api]);
  const settings = useLoad(() => api.settings(), [api]);
  const senders = useLoad(() => api.senders(), [api]);
  const rows = settings.data ? orderSettings(settings.data.data) : [];
  const forTab = (club: boolean) => rows.filter((s) => SENDING_KEYS.includes(s.key) !== club);

  const body = () => {
    if (tab === 'bad') return <NotFoundPanel what="settings tab" id={tabParam ?? ''} backHref={SETTINGS} backLabel="Back to settings" />;
    if (tab === 'senders') return (
      <>
        <LoadState busy={senders.busy} error={senders.error} onRetry={senders.reload} message="Loading the senders" />
        {senders.data && <Senders rows={senders.data.data} admin={admin} api={api} onSaved={senders.reload} />}
      </>
    );
    if (tab === 'sending') return (
      <>
        <LoadState busy={control.busy} error={control.error} onRetry={control.reload} message="Loading the sending state" />
        {control.data && <SendingCard c={control.data.data} admin={admin} api={api} onChanged={control.reload} />}
        <LoadState busy={settings.busy} error={settings.error} onRetry={settings.reload} message="Loading settings" />
        {settings.data && <section className="grid gap-3" aria-label="Limits"><h2 className="text-lg font-semibold">Limits</h2>{forTab(false).map((s) => <Row key={`${s.key}-${s.value}`} s={s} admin={admin} api={api} onSaved={settings.reload} />)}</section>}
      </>
    );
    if (tab === 'club') return (
      <>
        <LoadState busy={settings.busy} error={settings.error} onRetry={settings.reload} message="Loading settings" />
        {settings.data && (
          <section className="grid gap-3" aria-label="Club settings">
            <h2 className="text-lg font-semibold">Club settings</h2>
            {!admin && <p className={`text-sm ${muted}`}>Only an admin can change these.</p>}
            {forTab(true).map((s) => <Row key={`${s.key}-${s.value}`} s={s} admin={admin} api={api} onSaved={settings.reload} />)}
          </section>
        )}
      </>
    );
    return <AdminTools admin={admin} />;
  };

  return (
    <PeoplePage title="Email settings" linkParams={{ tab: tabParam }} actions={<a href={OVERVIEW} className={`${secondary} inline-flex items-center`}>Email overview</a>}>
      <nav aria-label="Settings sections" className="flex items-center gap-1 overflow-x-auto">
        {SETTINGS_TABS.map((t) => {
          const here = ready && tab === t.key;
          return (
            <button
              key={t.key} type="button" aria-current={here ? 'page' : undefined} onClick={() => setTab(t.key === 'senders' ? null : t.key, 'push')}
              className={`inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${here ? 'border-brand text-brand dark:border-sky-400 dark:text-sky-400' : 'border-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'}`}
            >{t.label}</button>
          );
        })}
      </nav>
      <div ref={panel} className={`grid gap-3 ${REVEAL_MARGIN}`}>{body()}</div>
    </PeoplePage>
  );
}
