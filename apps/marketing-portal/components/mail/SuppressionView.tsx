'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { ApiError } from '../../lib/api';
import { Alert, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import IdChip from '../IdChip';
import { Badge, LoadState, NotFoundPanel, PeoplePage, card, muted, useLoad, when } from '../people/parts';
import { Confirm, useIsAdmin } from './parts';
import { SCOPE_LABEL, SOURCE_LABEL, canLift, eventText, mailApi, reasonText } from '../../lib/mail-api';
import { fullName, personHref } from '../../lib/people-api';

/** One blocked address: its state, the reason, who owns it and what happened to it. An admin can lift an opt-out. */
export default function SuppressionView() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [id, , ready] = useQueryParam('id');
  const load = useLoad(() => (id ? api.suppression(id) : Promise.resolve(null)), [api, id]);
  const s = load.data?.data ?? null;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lifted, setLifted] = useState(false);
  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;
  async function lift() {
    if (!id) return;
    setBusy(true); setErr(null);
    try { await api.removeSuppression(id); setLifted(true); pushToast({ text: 'Opt-out lifted. This address can get mail again.' }); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not lift this block.'); } finally { setBusy(false); }
  }
  const body = () => {
    if (missing) return <NotFoundPanel what="blocked address" id="(none in the address)" backHref="/mail/suppressions/" backLabel="Back to the list" />;
    if (lifted) return <div role="status" className={card}><p className="font-medium">This block is gone. The address can get mail again.</p><a href="/mail/suppressions/" className="inline-flex min-h-11 items-center underline underline-offset-2">Back to the list</a></div>;
    if (notFound && id) return <NotFoundPanel what="blocked address" id={id} backHref="/mail/suppressions/" backLabel="Back to the list" />;
    if (!s) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this address" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={s.source === 'bounce' || s.source === 'complaint' ? 'bad' : 'warn'}>{SOURCE_LABEL[s.source] ?? s.source}</Badge>
          <Badge tone="plain">{SCOPE_LABEL[s.scope]}</Badge>
        </div>
        <dl className={card}>
          <div><dt className={`text-sm ${muted}`}>Reason</dt><dd className="font-medium">{reasonText(s.reason_code, s.reason_text)}</dd></div>
          <div><dt className={`text-sm ${muted}`}>Since</dt><dd>{when(s.created_at)}</dd></div>
          <div><dt className={`text-sm ${muted}`}>What this stops</dt><dd>{s.scope === 'all' ? 'All mail, including service messages.' : 'News and updates. Service messages still go to this address.'}</dd></div>
          <div><dt className={`text-sm ${muted}`}>People with this address</dt><dd>{s.people.length ? s.people.map((p, i) => <span key={p.id}>{i > 0 && ', '}<a href={personHref(p.id)} className="underline underline-offset-2">{fullName(p)}</a></span>) : 'Nobody has this address on file.'}</dd></div>
          {s.send_id && <div><dt className={`text-sm ${muted}`}>From the send</dt><dd className="flex flex-wrap items-center gap-2"><a href={`/mail/sends/view/?id=${encodeURIComponent(s.send_id)}`} className="inline-flex min-h-11 items-center underline underline-offset-2">Open the send</a><IdChip id={s.send_id} label="Send ID" /></dd></div>}
        </dl>
        {canLift(s)
          ? admin
            ? <Confirm text="Lift this block? This address will get mail again. Do it only if the person asked." yes="Yes, lift it" busy={busy} onYes={lift}>{(open) => <button type="button" onClick={open} className={`${secondary} justify-self-start`}>Lift this opt-out</button>}</Confirm>
            : <p className={muted}>Only an admin can lift this block.</p>
          : <p className={muted}>This block stays. The address does not work, or the person marked mail as spam.</p>}
        {err && <Alert>{err}</Alert>}
        <section className={card} aria-label="History">
          <h2 className="text-lg font-semibold">History</h2>
          {s.events.length === 0 ? <p className={muted}>No history yet.</p> : (
            <ul className="grid gap-2">{s.events.map((e) => <li key={e.id} className="text-sm"><span className="font-medium">{eventText(e.event)}</span> · {when(e.created_at)}{e.reason_code ? ` · ${reasonText(e.reason_code, null)}` : ''}</li>)}</ul>
          )}
        </section>
      </>
    );
  };
  return (
    <PeoplePage title={s ? (s.address ?? s.address_norm) : 'Blocked address'} id={id ?? undefined} idLabel="Block ID" linkParams={{ id }}
      actions={<a href="/mail/suppressions/" className={`${secondary} inline-flex items-center`}>All blocked addresses</a>}>
      {body()}
    </PeoplePage>
  );
}
