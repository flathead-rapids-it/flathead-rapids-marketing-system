'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { REASON_LABEL, SCOPE_LABEL, SCOPES, SOURCES, SOURCE_LABEL, SUPPRESSION_PAGE, mailApi, parseScope, parseSource, reasonText, type MailApi, type Suppression } from '../../lib/mail-api';
import { emailLooksValid, fullName, personHref } from '../../lib/people-api';

export const suppressionHref = (id: string) => `/mail/suppressions/view/?id=${encodeURIComponent(id)}`;

export function SuppressionRows({ rows }: { rows: Suppression[] }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>Nobody matches. Nothing is blocked for this search.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((s) => (
        <li key={s.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={suppressionHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-all font-medium underline underline-offset-2">{s.address ?? s.address_norm}</a>
            <IdChip id={s.id} label="Block ID" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={s.source === 'bounce' || s.source === 'complaint' ? 'bad' : 'warn'}>{SOURCE_LABEL[s.source] ?? s.source}</Badge>
            <Badge tone="plain">{SCOPE_LABEL[s.scope]}</Badge>
            <span className={`text-sm ${muted}`}>{reasonText(s.reason_code, s.reason_text)} · {when(s.created_at)}</span>
          </div>
          {s.people.length > 0 && <p className="text-sm">{s.people.map((p, i) => <span key={p.id}>{i > 0 && ', '}<a href={personHref(p.id)} className="underline underline-offset-2">{fullName(p)}</a></span>)}</p>}
        </li>
      ))}
    </ul>
  );
}

function StopForm({ api, onDone }: { api: MailApi; onDone: () => void }) {
  const [address, setAddress] = useState('');
  const [scope, setScope] = useState<'marketing' | 'all'>('marketing');
  const [reason, setReason] = useState('other');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function add() {
    setBusy(true); setErr(null);
    try { const r = await api.addSuppression({ address: address.trim(), scope, reason_code: reason }); pushToast({ text: r.created ? 'Address blocked.' : 'That address was already blocked.' }); setAddress(''); onDone(); }
    catch (e) { setErr(msg(e, 'Could not block this address.')); } finally { setBusy(false); }
  }
  return (
    <form className={card} aria-label="Stop mail to an address" onSubmit={(e) => { e.preventDefault(); if (emailLooksValid(address)) void add(); }}>
      <h2 className="text-lg font-semibold">Stop mail to an address</h2>
      <p className={`text-sm ${muted}`}>Use this when someone writes in and asks. Only an admin can lift it again.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Labeled label="Email address"><input className={field} type="email" inputMode="email" value={address} onChange={(e) => setAddress(e.target.value)} /></Labeled>
        <Labeled label="Stop"><select className={field} value={scope} onChange={(e) => setScope(e.target.value as 'marketing' | 'all')}>{(['marketing', 'all'] as const).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}</select></Labeled>
        <Labeled label="Reason"><select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(REASON_LABEL).filter(([k]) => k !== 'not_asked').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Labeled>
      </div>
      <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!emailLooksValid(address)} className="justify-self-start">Stop mail to this address</BusyButton>
      {err && <Alert>{err}</Alert>}
    </form>
  );
}

/** Opted-out and blocked addresses. Search, filters and page live in the address. */
export default function SuppressionsPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [q, setQ] = useQueryParam('q');
  const [scopeParam, setScope] = useQueryParam('scope');
  const [sourceParam, setSource] = useQueryParam('source');
  const [pageParam, setPage] = useQueryParam('page');
  const scope = parseScope(scopeParam);
  const source = parseSource(sourceParam);
  const page = Math.max(0, Number(pageParam) || 0);
  const load = useLoad(() => api.suppressions({ q, scope, source, page }), [api, q, scope, source, page]);
  const rows = load.data?.data ?? [];
  const total = load.data?.total ?? rows.length;
  const pages = Math.max(1, Math.ceil(total / SUPPRESSION_PAGE));
  return (
    <PeoplePage title="Opted-out and blocked addresses" linkParams={{ q, scope, source, page: page ? String(page) : null }} actions={<a href="/mail/" className={`${secondary} inline-flex items-center`}>Mail home</a>}>
      <p className={muted}>An opt-out belongs to the email address, so two parents who share one address share one opt-out. A bounced or spam-reported address stays blocked for everything.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Labeled label="Search an address"><input className={field} type="search" value={q ?? ''} onChange={(e) => { setQ(e.target.value || null); setPage(null); }} /></Labeled>
        <Labeled label="What is stopped"><select className={field} value={scope ?? ''} onChange={(e) => { setScope(e.target.value || null); setPage(null); }}><option value="">Any</option>{SCOPES.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}</select></Labeled>
        <Labeled label="How it happened"><select className={field} value={source ?? ''} onChange={(e) => { setSource(e.target.value || null); setPage(null); }}><option value="">Any</option>{SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}</select></Labeled>
      </div>
      <LoadState busy={load.busy} error={load.error} onRetry={load.reload} message="Loading addresses" />
      {!load.busy && !load.error && <p role="status" className={`text-sm ${muted}`}>{total} {total === 1 ? 'address' : 'addresses'}</p>}
      {!load.busy && !load.error && <SuppressionRows rows={rows} />}
      {!load.error && pages > 1 && (
        <div className="flex items-center gap-2">
          <button type="button" className={secondary} disabled={page === 0} onClick={() => setPage(page > 1 ? String(page - 1) : null)}>Previous</button>
          <span className="text-sm">Page {page + 1} of {pages}</span>
          <button type="button" className={secondary} disabled={page + 1 >= pages} onClick={() => setPage(String(page + 1))}>Next</button>
        </div>
      )}
      {!load.error && <StopForm api={api} onDone={load.reload} />}
    </PeoplePage>
  );
}
