'use client';

// Ads > Settings > Ad accounts > Add account. Admin only (the page already is). A new account is always "needs sign-in":
// nothing is switched on here. The credential is picked by NAME from Settings > Credentials; no secret is typed or shown.
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCredentialsClient } from '../../../components/credentials/CredentialsPage';
import Wait from '../../../components/Wait';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { accountProblem, capCents, laneProblem, refOptions } from '../../../lib/ads-accounts';
import { PLATFORMS, type AdAccount, type AdEnv, type AdPlatform, type AdsClient } from '../../../lib/ads-api';
import type { CredChannel } from '../../../lib/credentials-api';
import { REVEAL_MARGIN, revealSection } from '../../../lib/scroll';
import { PLATFORM_NAME } from '../_lib/plans';
import { Field, field, muted } from './parts';

export default function AddAccount({ ads, onAdded, onClose }: { ads: AdsClient; onAdded: (a: AdAccount) => void; onClose: () => void }) {
  const { client } = useCredentialsClient();
  const [channels, setChannels] = useState<CredChannel[] | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [platform, setPlatform] = useState<AdPlatform>('meta_ads');
  const [env, setEnv] = useState<AdEnv>('sandbox');
  const [pid, setPid] = useState('');
  const [name, setName] = useState('');
  const [ref, setRef] = useState('');
  const [daily, setDaily] = useState('');
  const [monthly, setMonthly] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const top = useRef<HTMLFormElement>(null);

  useEffect(() => { client.list().then(setChannels, () => setLoadErr(true)); }, [client]);
  // The form was opened by a click (or by the address): bring it into view.
  useEffect(() => { revealSection(top.current, { block: 'start' }); }, []);

  const options = useMemo(() => (channels ? refOptions(channels, platform) : []), [channels, platform]);
  // Keep the pick valid when the platform or lane changes: X sandbox picks the sandbox credential, everything else its own.
  useEffect(() => {
    const sandboxFirst = platform === 'x_ads' && env === 'sandbox';
    const pick = options.find((c) => (sandboxFirst ? c.id === 'x_sandbox' : c.id === platform));
    setRef(pick?.secret_name ?? '');
  }, [options, platform, env]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const d = capCents(daily), m = capCents(monthly);
    if (d === undefined || m === undefined) { setError('Caps are dollar amounts above $0, like 20 or 12.50. Leave a box empty for no cap.'); return; }
    const input = { platform, env, platform_account_id: pid.trim(), display_name: name.trim(), credential_ref: ref || null, daily_cap_cents: d, monthly_cap_cents: m };
    const bad = accountProblem(input) ?? laneProblem(channels ?? [], platform, env, input.credential_ref);
    if (bad) { setError(bad); return; }
    setBusy(true);
    try { onAdded(await ads.createAccount(input)); } catch (err) { setError(msg(err, 'The account was not added. Try again.')); } finally { setBusy(false); }
  }

  return (
    <form ref={top} onSubmit={submit} aria-label="Add account" className={`grid gap-3 rounded-md border border-neutral-300 p-3 dark:border-neutral-700 ${REVEAL_MARGIN}`}>
      <h3 className="text-base font-semibold">Add an ad account</h3>
      <p className={`text-sm ${muted}`}>The account starts as “Needs sign-in”. Adding it does not switch anything on and spends nothing. Store the platform credential first in <Link href="/settings/credentials/" className="font-medium underline">Settings &gt; Credentials</Link>.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Platform"><select className={field} value={platform} onChange={(e) => setPlatform(e.target.value as AdPlatform)}>{PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_NAME[p]}</option>)}</select></Field>
        <Field label="Lane" hint={env === 'production' ? 'Production uses real money. It needs both caps.' : 'Sandbox is for tests.'}>
          <select className={field} value={env} onChange={(e) => setEnv(e.target.value as AdEnv)}><option value="sandbox">Sandbox (test)</option><option value="production">Production (real money)</option></select>
        </Field>
        <Field label="Account id on the platform" hint="For example act_1234567890 (Meta) or 123-456-7890 (Google)."><input className={field} value={pid} onChange={(e) => setPid(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></Field>
        <Field label="Name (optional)"><input className={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Credential" hint={loadErr ? 'The credential list did not load. Try again later.' : 'Only the name is saved, never the value.'}>
          <select className={field} value={ref} onChange={(e) => setRef(e.target.value)} disabled={!channels}>
            <option value="">{channels ? 'None yet' : 'Loading…'}</option>
            {options.map((c) => <option key={c.id} value={c.secret_name}>{c.label}{c.set ? '' : ' (nothing stored yet)'}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Daily cap ($)"><input className={field} inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder="20" /></Field>
          <Field label="Monthly cap ($)"><input className={field} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="300" /></Field>
        </div>
      </div>
      {!channels && !loadErr && <Wait active message="Loading credentials" />}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={!channels && !loadErr}>Add account</BusyButton>
        <BusyButton variant="secondary" onClick={onClose} disabled={busy}>Cancel</BusyButton>
      </div>
    </form>
  );
}
