'use client';

import { useEffect, useRef, useState } from 'react';
import IdChip from '../../../components/IdChip';
import NotFound from '../../../components/NotFound';
import PageShell from '../../../components/PageShell';
import { useQueryParam } from '../../../components/useQueryParam';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { PLATFORMS, type AdAccount } from '../../../lib/ads-api';
import { REVEAL_MARGIN, revealSection } from '../../../lib/scroll';
import { money, PLATFORM_NAME } from '../_lib/plans';
import { useAds, useLoad } from '../_lib/useAds';
import AddAccount from './AddAccount';
import { AdsPage, card, LoadError, Loading, muted } from './parts';

const ACCOUNT_STATUS: Record<AdAccount['status'], { text: string; cls: string }> = {
  active: { text: '✓ Signed in', cls: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' },
  needs_auth: { text: '✕ Needs sign-in', cls: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200' },
  disabled: { text: '○ Disabled', cls: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100' },
};

const Flag = ({ name, on, means }: { name: string; on: boolean; means: string }) => (
  <li className="grid gap-1 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
    <span className="flex flex-wrap items-center gap-2 font-medium"><span aria-hidden>{on ? '●' : '○'}</span>{name}: {on ? 'ON' : 'OFF'}</span>
    <span className={`text-sm ${muted}`}>{means}</span>
  </li>
);

/** One account's Disable control: two steps, so a stray tap does nothing. Disabling is one way here and never activates anything. */
function DisableAccount({ a, onDone }: { a: AdAccount; onDone: (a: AdAccount) => void }) {
  const { ads } = useAds();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (a.status === 'disabled') return null;
  if (!ask) return <button type="button" className="min-h-11 justify-self-start rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700" onClick={() => setAsk(true)}>Disable account</button>;
  return (
    <div className="grid gap-2">
      <p className="text-sm">Disable this account? Plans cannot use it. It is refused while a plan on it is live.</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <BusyButton variant="danger" busy={busy} busyLabel="Disabling…" onClick={async () => {
          setBusy(true); setError('');
          try { onDone(await ads.updateAccount(a.id, { status: 'disabled' })); setAsk(false); } catch (e) { setError(msg(e, 'The account was not disabled. Try again.')); } finally { setBusy(false); }
        }}>Yes, disable</BusyButton>
        <BusyButton variant="secondary" onClick={() => setAsk(false)} disabled={busy}>Keep it</BusyButton>
      </div>
    </div>
  );
}

/** /ads/settings/: Settings > Ads. Admins only. Flags are shown, not edited here (only the Ads switch, in the header, changes one). */
export default function SettingsAds() {
  const { ads, me } = useAds();
  const accounts = useLoad(() => ads.accounts(), [ads]);
  const flags = useLoad(() => ads.flags(), [ads]);
  // Page state in the address: ?add=1 is the open form, ?account=<id> is the account in focus (the one just added).
  const [adding, setAdding] = useQueryParam('add');
  const [focusId, setFocusId, urlReady] = useQueryParam('account');
  const justAdded = useRef<string | null>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    // A new account is brought into view once the list has it. An id typed into the address is not scrolled to.
    if (justAdded.current && accounts.data?.some((x) => x.id === justAdded.current)) {
      const el = cardRefs.current.get(justAdded.current);
      justAdded.current = null;
      setTimeout(() => revealSection(el, { block: 'center' }), 0);
    }
  }, [accounts.data]);
  if (!me.roles.includes('admin')) return <PageShell><NotFound what="page" id="ads-settings" kind="forbidden" backHref="/ads/" backLabel="Back to ad plans" /></PageShell>;
  const f = flags.data;
  return (
    <AdsPage title="Ads settings" linkParams={{ add: adding, account: focusId }}>
      <section className={card} aria-label="Safety switches">
        <h2 className="text-base font-semibold">Safety switches</h2>
        <p className={`text-sm ${muted}`}>The red Ads pill at the top is the kill switch: it pauses every live ad and turns Ads off. The other switches are set by the owner, not here.</p>
        {flags.busy && !f ? <Loading what="switches" /> : flags.error ? <LoadError error={flags.error} onRetry={flags.reload} /> : f && (
          <ul className="grid gap-2 md:grid-cols-2">
            <Flag name="Ads" on={f.ads_enabled} means="Master switch. Off: nothing is created, changed or started." />
            <Flag name="Going live allowed" on={f.live_allowed} means="Off: no plan can be put live, whatever else is true." />
            <Flag name="Spend lock" on={f.spend_lock} means="On: no new spend is allowed." />
            <Flag name="Test run" on={f.test_run} means="On: only test (sandbox) accounts may be used." />
            {PLATFORMS.map((p) => <Flag key={p} name={PLATFORM_NAME[p]} on={!!f.platforms[p]} means="Platform switch." />)}
            <li className="grid gap-1 rounded-md border border-neutral-300 p-3 dark:border-neutral-700"><span className="font-medium">Monthly cap (all accounts): {money(f.monthly_cap_cents)}</span><span className={`text-sm ${muted}`}>{f.monthly_cap_cents === 0 ? 'A cap of $0 means nothing may be spent.' : 'Spend stops being allowed at this amount.'}</span></li>
          </ul>
        )}
      </section>
      <section className={card} aria-label="Ad accounts">
        <h2 className="text-base font-semibold">Ad accounts</h2>
        <p className={`text-sm ${muted}`}>Passwords and tokens are never shown. Only whether one is stored.</p>
        {adding === '1' ? (
          <AddAccount ads={ads} onClose={() => setAdding(null)} onAdded={(a) => { justAdded.current = a.id; setAdding(null); setFocusId(a.id); accounts.reload(); }} />
        ) : <div><BusyButton onClick={() => setAdding('1')}>Add account</BusyButton></div>}
        {urlReady && focusId && accounts.data && !accounts.data.some((x) => x.id === focusId) && <NotFound what="account" id={focusId} backHref="/ads/settings/" backLabel="Show all accounts" />}
        {accounts.busy && !accounts.data ? <Loading what="accounts" /> : accounts.error ? <LoadError error={accounts.error} onRetry={accounts.reload} /> : (accounts.data ?? []).length === 0 ? <p className={`text-sm ${muted}`}>No ad accounts yet.</p> : (
          <ul className="grid gap-3 md:grid-cols-2">
            {accounts.data!.map((a) => (
              <li key={a.id} id={`account-${a.id}`} ref={(el) => { if (el) cardRefs.current.set(a.id, el); else cardRefs.current.delete(a.id); }} className={`grid gap-2 rounded-md border p-3 ${REVEAL_MARGIN} ${focusId === a.id ? 'border-2 border-brand' : 'border-neutral-300 dark:border-neutral-700'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.display_name || a.platform_account_id}</span>
                  <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-xs font-semibold ${ACCOUNT_STATUS[a.status].cls}`}>{ACCOUNT_STATUS[a.status].text}</span>
                </div>
                <p className="text-sm">{PLATFORM_NAME[a.platform]} · <strong>{a.env === 'sandbox' ? 'Sandbox (test)' : 'Production (real money)'}</strong></p>
                <p className="text-sm">Credential: {a.credential === 'stored' ? 'stored' : 'missing'}. Daily cap {a.daily_cap_cents == null ? 'none' : money(a.daily_cap_cents)}, monthly cap {a.monthly_cap_cents == null ? 'none' : money(a.monthly_cap_cents)}.</p>
                {a.status === 'needs_auth' && <p role="alert" className="text-sm font-medium text-red-800 dark:text-red-300">The sign-in to {PLATFORM_NAME[a.platform]} ended. Until it is renewed, the kill switch cannot pause this account. Ask the owner to sign in again.</p>}
                <div className="flex flex-wrap items-center gap-2"><IdChip id={a.id} label="Account ID" /><span className={`text-xs ${muted}`}>Platform ID {a.platform_account_id}</span></div>
                <DisableAccount a={a} onDone={() => accounts.reload()} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </AdsPage>
  );
}
