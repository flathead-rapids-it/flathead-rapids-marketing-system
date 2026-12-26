'use client';

// Settings > Credentials. Admins only. Shows whether each channel credential is set, when it changed and whether it works.
// A value is typed into a write-only box and sent once; it is never shown again, by this page or by the API.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from '../AuthProvider';
import CopyButton from '../CopyButton';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import PageShell from '../PageShell';
import { useApi } from '../Shell';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg } from '../ui';
import { createFixtureCredentials, CREDENTIALS_LIVE, liveCredentialsClient, type CheckResult, type CredChannel, type CredentialsClient, type CredField, type CredStatus } from '../../lib/credentials-api';
import { errorText } from '../../lib/pageError';
import { REVEAL_MARGIN, revealSection } from '../../lib/scroll';
import { credChip, whenText } from './credentials-view';

const muted = 'text-neutral-600 dark:text-neutral-400';
const card = 'grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700';
const fixtureStores = new Map<string, CredentialsClient>();

export function useCredentialsClient(): { client: CredentialsClient; fixtures: boolean; admin: boolean } {
  const api = useApi();
  const { account } = useAuth();
  const roles = rolesOf(account);
  const admin = roles.includes('admin');
  const key = String((account as { localAccountId?: string; username?: string } | null)?.localAccountId ?? account?.username ?? 'me');
  const name = account?.name || account?.username || 'You';
  const client = useMemo(() => {
    if (CREDENTIALS_LIVE) return liveCredentialsClient(api);
    let c = fixtureStores.get(key);
    if (!c) { c = createFixtureCredentials({ id: key, name }); fixtureStores.set(key, c); }
    return c;
  }, [api, key, name]);
  return { client, fixtures: !CREDENTIALS_LIVE, admin };
}

function Chip({ status, set }: { status: CredStatus; set: boolean }) {
  const c = credChip(status, set);
  return <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-xs font-semibold ${c.cls}`}>{c.text}</span>;
}

/** One write-only field. The box is emptied the moment the value is sent. */
function FieldForm({ channel, field, client, onSaved }: { channel: string; field: CredField; client: CredentialsClient; onSaved: (c: CredChannel) => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const id = `cred-${channel}-${field.key}`;
  async function save() {
    const v = value;
    setBusy(true); setErr(null); setDone(false);
    try {
      const c = await client.setField(channel, field.key, v);
      setValue(''); setDone(true);
      onSaved(c);
    } catch (e) { setErr(msg(e, 'That did not save. Nothing was changed that we know of. Try again.')); }
    finally { setBusy(false); }
  }
  return (
    <li className="grid gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="font-medium">{field.label}</label>
        <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-xs font-semibold ${field.present ? 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' : 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'}`}>
          {field.present ? '● Stored' : '○ Not set'}
        </span>
        {!field.required && <span className={`text-xs ${muted}`}>optional</span>}
      </div>
      <p className={`text-sm ${muted}`}>{field.help}</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim() && !busy) void save(); }}>
        <input
          id={id}
          type={field.kind === 'secret' ? 'password' : 'text'}
          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          value={value} onChange={(e) => { setValue(e.target.value); setDone(false); }}
          placeholder={field.present ? 'Type a new value to replace it' : 'Type the value'}
          className="min-h-11 min-w-0 flex-1 basis-56 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900"
        />
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!value.trim()}>{field.present ? 'Replace' : 'Save'}</BusyButton>
      </form>
      <p className={`text-xs ${muted}`}>Write-only. The value is sent once and is never shown again.</p>
      {err && <Alert>{err}</Alert>}
      {done && <p role="status" className="text-sm text-green-800 dark:text-green-300">Saved. The status is back to “Not checked”. Run Check to test it.</p>}
    </li>
  );
}

function CheckBox({ result }: { result: CheckResult }) {
  const tone = result.status === 'ok' ? 'border-green-700' : result.status === 'needs_auth' ? 'border-red-700' : 'border-amber-600';
  return (
    <div role="status" className={`grid gap-2 rounded-md border-2 p-3 text-sm ${tone}`}>
      <p className="font-medium">{result.status === 'ok' ? '✓ ' : result.status === 'needs_auth' ? '✕ ' : '! '}{result.summary}</p>
      {result.facts.map((f) => (
        <div key={f.label}>
          <p className="font-medium">{f.label}</p>
          <ul className="list-disc pl-5">{f.items.map((i) => <li key={i}>{i}</li>)}</ul>
        </div>
      ))}
    </div>
  );
}

/** Per platform wording and the keys of the app's own id and secret. */
const GRANT_COPY: Record<string, { name: string; keys: string[]; where: string; token: string }> = {
  amazon: { name: 'Amazon', keys: ['client_id', 'client_secret'], where: 'under Allowed Return URLs in the platform app (Login with Amazon console, your security profile, Web Settings)', token: 'refresh token' },
  google: { name: 'Google', keys: ['client_id', 'client_secret'], where: 'under Authorized redirect URIs of your Web application client (Google Cloud console, Google Auth platform, Clients)', token: 'refresh token' },
  tiktok: { name: 'TikTok', keys: ['app_id', 'secret'], where: 'as the Redirect URL of your app (TikTok API for Business portal, My Apps, your app, Basic Information), and save the app', token: 'access token' },
  x: { name: 'X', keys: ['client_id', 'client_secret'], where: 'as a Callback URL in the X app (X developer console, your app, User authentication settings, turn on OAuth 2.0 with type Web App, Automated App or bot) and save', token: 'refresh token' },
};

/** Platform sign-in (OAuth grant). Shows the return URL to register, and a button that goes to the platform's consent page. */
function GrantBox({ ch, client }: { ch: CredChannel; client: CredentialsClient }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const g = ch.grant;
  if (!g) return null;
  const t = GRANT_COPY[g.provider] ?? GRANT_COPY.amazon;
  const idsStored = ch.fields.filter((f) => t.keys.includes(f.key)).every((f) => f.present);
  async function go() {
    setBusy(true); setErr(null);
    try {
      const url = await client.startGrant(g!.provider);
      window.location.assign(url); // the spinner stays until the browser leaves
    } catch (e) { setErr(msg(e, 'Could not start the sign-in. Nothing was changed. Try again.')); setBusy(false); }
  }
  return (
    <div className="grid gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
      <p className="font-medium">Connect with a sign-in</p>
      <p className={`text-sm ${muted}`}>Instead of pasting the {t.token}: sign in at the platform and allow access. The token is stored here by the server and is never shown.</p>
      <p className="text-sm">Register this exact address <strong>{t.where}</strong>, once, before you press Connect:</p>
      <code className="block break-all rounded bg-neutral-100 p-2 text-xs dark:bg-neutral-900">{g.redirect_uri}</code>
      <div><CopyButton text={g.redirect_uri} label="Copy return URL" what="the return URL" /></div>
      <div className="flex flex-wrap items-center gap-2">
        <BusyButton busy={busy} busyLabel="Opening…" disabled={!idsStored} onClick={go}>Connect {t.name}</BusyButton>
        {!idsStored && <span className={`text-sm ${muted}`}>Store the app's id and secret first.</span>}
      </div>
      {err && <Alert>{err}</Alert>}
    </div>
  );
}

function Panel({ ch, client, onChange, panelRef, autoCheck, onAutoChecked }: { ch: CredChannel; client: CredentialsClient; onChange: (c: CredChannel) => void; panelRef: React.Ref<HTMLDivElement>; autoCheck?: boolean; onAutoChecked?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const out = useRef<HTMLDivElement>(null);
  async function check() {
    setBusy(true); setErr(null); setResult(null);
    try {
      const r = await client.check(ch.id);
      setResult(r.result); onChange(r.credential);
      setTimeout(() => revealSection(out.current, { block: 'center' }), 0);
    } catch (e) { setErr(msg(e, 'The check could not run. Try again.')); }
    finally { setBusy(false); }
  }
  // Back from a platform sign-in: run the Check once, so the card shows Connected (or what is wrong).
  const auto = useRef(false);
  useEffect(() => {
    if (!autoCheck || auto.current) return;
    auto.current = true;
    void check().finally(() => onAutoChecked?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCheck]);
  return (
    <div ref={panelRef} id={`panel-${ch.id}`} tabIndex={-1} className={`${REVEAL_MARGIN} grid gap-3`}>
      <p className={`text-sm ${muted}`}>{ch.help}</p>
      {ch.malformed && <Alert>The stored value is not the expected JSON, so fields cannot be added here. Replace it from your own terminal (see the credentials handover doc).</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={ch.id} label="Channel ID" showLabel />
        <CopyButton text={ch.secret_name} label="Copy secret name" what={`secret name ${ch.secret_name}`} />
      </div>
      <p className={`text-xs ${muted}`}>Secret name: {ch.secret_name}</p>
      <GrantBox ch={ch} client={client} />
      <ul className="grid gap-3">{ch.fields.map((f) => <FieldForm key={f.key} channel={ch.id} field={f} client={client} onSaved={onChange} />)}</ul>
      <div className="flex flex-wrap items-center gap-2">
        <BusyButton variant="secondary" busy={busy} busyLabel="Checking…" disabled={!ch.set || ch.malformed} onClick={check}>Check</BusyButton>
        {!ch.set && <span className={`text-sm ${muted}`}>Store every required field first.</span>}
      </div>
      <p className={`text-xs ${muted}`}>Check makes one read-only call to the platform. It changes nothing there.</p>
      <div ref={out} className={REVEAL_MARGIN}>
        {busy && <Wait active message="Asking the platform" />}
        {err && <Alert>{err}</Alert>}
        {result && <CheckBox result={result} />}
        {!result && !busy && ch.last_check && <p className={`text-sm ${muted}`}>Last check ({whenText(ch.last_check.at)}): {ch.last_check.summary}</p>}
      </div>
    </div>
  );
}

export default function CredentialsPage() {
  const { client, fixtures, admin } = useCredentialsClient();
  const [open, setOpen, ready] = useQueryParam('open');
  const [connected, setConnected] = useQueryParam('connected'); // set by the server when it sends the browser back after a platform sign-in
  const [rows, setRows] = useState<CredChannel[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const clicked = useRef(false);

  const load = useCallback(() => {
    setBusy(true); setError(null);
    client.list().then((d) => setRows(d), (e) => setError(e)).finally(() => setBusy(false));
  }, [client]);
  useEffect(() => { if (admin) load(); }, [admin, load]);
  // A person opened a panel: bring it into view. Not for a panel opened by the address (they may be reading).
  useEffect(() => { if (clicked.current && open) { clicked.current = false; setTimeout(() => revealSection(panel.current, { block: 'start' }), 0); } }, [open, rows]);

  // Back from a sign-in: open that card, bring it into view.
  const returned = !!connected && !!rows?.some((r) => r.id === open && r.grant?.provider === connected);
  useEffect(() => { if (returned) clicked.current = true; }, [returned]);

  const replace = (c: CredChannel) => setRows((cur) => (cur ?? []).map((x) => (x.id === c.id ? c : x)));

  if (!admin) return <PageShell><NotFound what="page" id="settings-credentials" kind="forbidden" backHref="/settings/" backLabel="Back to Settings" /></PageShell>;
  const known = rows?.some((r) => r.id === open);
  return (
    <PageShell>
      <header className="grid gap-3">
        <h1 className="text-xl font-semibold">Credentials</h1>
        <p className={`text-sm ${muted}`}>Check and change the sign-ins for every channel. Values are never shown: you can only store a new one.</p>
        <div className="flex flex-wrap items-center gap-2"><CopyLink params={{ open }} /></div>
        {fixtures && <p role="note" className="rounded-md border border-amber-600 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">Sample data. The ads service is not connected yet, so nothing here is real and nothing is stored or sent anywhere.</p>}
      </header>
      {busy && !rows ? <Wait active message="Loading credentials" /> : error ? <Wait active={false} message="" error={errorText(error)} onRetry={load} /> : (
        <>
          {ready && open && !known && rows && <NotFound what="channel" id={open} backHref="/settings/credentials/" backLabel="Show all credentials" />}
          {(['ads', 'publisher'] as const).map((g) => {
            const list = (rows ?? []).filter((r) => r.group === g);
            if (!list.length) return null;
            return (
              <section key={g} className="grid gap-3" aria-label={g === 'ads' ? 'Paid ads' : 'Posting and measurement'}>
                <h2 className="text-base font-semibold">{g === 'ads' ? 'Paid ads' : 'Posting and measurement'}</h2>
                <ul className="grid gap-3">
                  {list.map((ch) => {
                    const isOpen = open === ch.id;
                    return (
                      <li key={ch.id} className={card}>
                        <button
                          type="button" aria-expanded={isOpen} aria-controls={`panel-${ch.id}`}
                          onClick={() => { if (!isOpen) clicked.current = true; setOpen(isOpen ? null : ch.id); }}
                          className="grid min-h-11 w-full gap-1 text-left"
                        >
                          <span className="flex flex-wrap items-center gap-2">
                            <span aria-hidden>{isOpen ? '▾' : '▸'}</span>
                            <span className="font-medium">{ch.label}</span>
                            <Chip status={ch.status} set={ch.set} />
                          </span>
                          <span className={`text-sm ${muted}`}>
                            {ch.set ? 'Stored' : `${ch.fields.filter((f) => f.required && !f.present).length} required field${ch.fields.filter((f) => f.required && !f.present).length === 1 ? '' : 's'} missing`}
                            {' · '}Changed {whenText(ch.changed_at)}{ch.changed_by?.name ? ` by ${ch.changed_by.name}` : ''}
                            {ch.last_check ? ` · Checked ${whenText(ch.last_check.at)}` : ''}
                          </span>
                        </button>
                        {isOpen && <Panel ch={ch} client={client} onChange={replace} panelRef={panel} autoCheck={returned && ch.grant?.provider === connected} onAutoChecked={() => setConnected(null)} />}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </PageShell>
  );
}
