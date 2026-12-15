'use client';

// The From and To pickers. The Start step and the checklist use the same two, so a choice looks the same in both places.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, msg } from '../ui';
import { useReveal } from '../useReveal';
import { LoadState, Labeled, card, field, muted, useLoad } from '../people/parts';
import { GROUPS } from '../../lib/mail-routes';
import { audienceBody } from '../../lib/mail-api-compose';
import { DEDUPE_TEXT, audText, countOf, parseAud, skipReasonText, type AudChoice, type AudiencePreview, type Kind, type MailApi, type Sender } from '../../lib/mail-api';

/** Senders that can be used for this kind of email: active, email, and the same kind. */
export const usableSenders = (all: Sender[], type: Kind): Sender[] => all.filter((s) => s.active && s.channel === 'email' && s.kind === type);

export function SenderPicker({ api, type, value, onChange }: { api: MailApi; type: Kind; value: string | null; onChange: (id: string | null) => void }) {
  const senders = useLoad(() => api.senders(), [api]);
  const ok = useMemo(() => usableSenders(senders.data?.data ?? [], type), [senders.data, type]);
  // Preselect the first usable sender when nothing is picked or the pick does not fit this kind.
  useEffect(() => {
    if (!senders.data) return;
    if (value && ok.some((s) => s.id === value)) return;
    onChange(ok[0]?.id ?? null);
    // onChange is the parent's setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [senders.data, type, ok]);
  return (
    <div className="grid gap-2">
      <LoadState busy={senders.busy} error={senders.error} onRetry={senders.reload} message="Loading From addresses" />
      {!senders.busy && !senders.error && !ok.length && <p className={muted}>No active From address is set up for this kind of email.</p>}
      {ok.length > 0 && (
        <Labeled label="From">
          <select className={field} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
            {ok.map((s) => <option key={s.id} value={s.id}>{s.display_name} &lt;{s.from_address}&gt;</option>)}
          </select>
        </Labeled>
      )}
    </div>
  );
}

/** One group or segment, picked by name, with the count read now. The service has no "do not send to" rule, so that stays a People job. */
export function AudiencePicker({ api, type, value, onChange, current }: { api: MailApi; type: Kind; value: AudChoice | null; onChange: (a: AudChoice | null) => void; current?: string | null }) {
  const groups = useLoad(() => api.groups(), [api]);
  const segments = useLoad(() => api.segments(), [api]);
  const [p, setP] = useState<AudiencePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, p);
  useEffect(() => {
    setP(null); setErr(null);
    if (!value) return;
    let live = true;
    setBusy(true);
    api.audiencePreview({ ...audienceBody(value), type })
      .then((r) => { if (live) setP(r.data); }, (e) => { if (live) setErr(msg(e, 'Could not count this audience.')); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [api, value?.kind, value?.id, type]); // eslint-disable-line react-hooks/exhaustive-deps
  const skipped = Object.entries((p?.counts.skipped_by_reason ?? {}) as Record<string, number>);
  return (
    <div className="grid gap-2">
      <LoadState busy={groups.busy || segments.busy} error={groups.error ?? segments.error} onRetry={() => { groups.reload(); segments.reload(); }} message="Loading groups and segments" />
      <Labeled label="To">
        <select className={field} value={audText0(value)} onChange={(e) => onChange(parseAud(e.target.value))}>
          <option value="">{current && !value ? `${current} (keep)` : 'Pick a group or segment'}</option>
          {(groups.data?.data ?? []).length > 0 && <optgroup label="Groups">{groups.data!.data.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}</optgroup>}
          {(segments.data?.data ?? []).length > 0 && <optgroup label="Segments (a rule that fills itself)">{segments.data!.data.map((s) => <option key={s.id} value={`segment:${s.id}`}>{s.name}</option>)}</optgroup>}
        </select>
      </Labeled>
      <div ref={ref} role="status" aria-live="polite" className="grid gap-1">
        {busy && <p className="flex items-center gap-2 text-sm"><span aria-hidden className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />Counting…</p>}
        {p && (
          <div className={`${card} bg-neutral-50 dark:bg-neutral-900`}>
            <p className="font-semibold">{p.empty ? 'Nobody would get mail from this.' : `${countOf(p.counts, 'addresses_to_mail')} addresses would get it`}</p>
            {countOf(p.counts, 'addresses_skipped') > 0 && <p className="text-sm">{countOf(p.counts, 'addresses_skipped')} skipped{skipped.length ? `: ${skipped.map(([k, n]) => `${n} ${skipReasonText(k).toLowerCase()}`).join(', ')}` : ''}.</p>}
            <p className={`text-sm ${muted}`}>{DEDUPE_TEXT}</p>
          </div>
        )}
        {err && <Alert>{err}</Alert>}
      </div>
      <p className={`text-sm ${muted}`}>
        To leave some people out, make a segment first. <a className="underline underline-offset-2" href={GROUPS} target="_blank" rel="noreferrer">Manage groups (new tab)</a>
      </p>
    </div>
  );
}
const audText0 = (a: AudChoice | null) => (a ? audText(a) : '');
