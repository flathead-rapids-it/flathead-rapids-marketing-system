'use client';

// The Email Overview (design 3.1, 7.2): what is coming up, how the last weeks went, the newest emails and what needs a look.
// Page state in the address: ?range=7d|30d|90d. Read only except New email. No replies are handled here (owner ruling).
import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { secondary } from '../ui';
import { Badge, LoadState, PeoplePage, card, muted, useLoad } from '../people/parts';
import { SuppressionRows } from '../people/OptedOutPage';
import { SEND_PAGE, SUPPRESSION_PAGE, mailApi, modeWarning, sendHref, SEND_STATUS_LABEL, SEND_STATUS_TONE, type ReportRow, type Send, type Suppression } from '../../lib/mail-api';
import { rangeDates, totalsApi, type Totals } from '../../lib/mail-api-totals';
import { DEFAULT_ZONE, dayLabel, validZone, whenIn } from '../../lib/mail-calendar';
import { EMAIL_NEW, OPTED_OUT, REPORTS, emailsHref, reportHref } from '../../lib/mail-routes';
import {
  RANGE_KEYS, RANGE_LABEL, TRACKING_SINCE, comingUp, pageCount, startedRecent, fallbackTotals, isFresh, num, parseRange, rate, returnedDrafts, tiles, type Tile,
} from '../../lib/mail-overview';

const dayRange = (from: string, to: string) => `${dayLabel(from)} to ${dayLabel(to)}`;

export function TileGrid({ items }: { items: Tile[] }) {
  return (
    <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3">
      {items.map((t) => (
        <li key={t.key} className="grid gap-0.5 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <span className={`text-sm ${muted}`}>{t.label}</span>
          <span className="text-2xl font-semibold">{t.value}</span>
          {t.note && <span className={`text-sm ${muted}`}>{t.note}</span>}
        </li>
      ))}
    </ul>
  );
}

export function UpcomingList({ rows, zone }: { rows: Pick<Send, 'id' | 'name' | 'scheduled_at'>[]; zone: string }) {
  if (!rows.length) return <p className={muted}>Nothing is scheduled.</p>;
  return (
    <ul className="grid gap-1">
      {rows.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-x-2">
          <span className="text-sm">{s.scheduled_at ? whenIn(s.scheduled_at, zone) : ''}</span>
          <a href={sendHref(s.id)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{s.name}</a>
        </li>
      ))}
    </ul>
  );
}

/** One row per recent email. Under an hour old, the numbers are still arriving, so they are never shown as a problem. */
export function RecentRows({ rows, zone, now }: { rows: ReportRow[]; zone: string; now: number }) {
  if (!rows.length) return <p className={muted}>No email has been sent yet.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((r) => (
        <li key={r.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={reportHref(r.id)} className="inline-flex min-h-11 min-w-0 items-center break-words text-lg font-medium underline underline-offset-2">{r.name}</a>
            <IdChip id={r.id} label="Email ID" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={SEND_STATUS_TONE[r.status]}>{SEND_STATUS_LABEL[r.status]}</Badge>
            {r.recipient_count !== null && <span className="text-sm">{num(r.recipient_count)} {r.recipient_count === 1 ? 'address' : 'addresses'}</span>}
            {r.started_at && <span className={`text-sm ${muted}`}>Started {whenIn(r.started_at, zone)}</span>}
          </div>
          {isFresh(r, now)
            ? <p className={`text-sm ${muted}`}>Results are still arriving.</p>
            : <p className="text-sm">Delivered {num(r.delivered)} ({rate(r.delivered_rate)}). Bounced {num(r.bounced)} ({rate(r.bounce_rate)}).</p>}
        </li>
      ))}
    </ul>
  );
}

export default function MailHome() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const totalsClient = useMemo(() => totalsApi(shared), [shared]);
  const [rangeParam, setRange] = useQueryParam('range');
  const range = parseRange(rangeParam);
  const [jump, setJump] = useState(0);
  const problemsRef = useRef<HTMLElement>(null);
  useReveal(problemsRef, jump, { focus: true });

  const zoneLoad = useLoad(() => api.settings(), [api]);
  const zone = validZone(zoneLoad.data?.data.find((r) => r.key === 'timezone')?.value ?? DEFAULT_ZONE);
  const control = useLoad(() => api.sendControl(), [api]);
  const scheduled = useLoad(() => api.sends({ status: 'scheduled' }), [api]);
  const drafts = useLoad(() => api.sends({ status: 'draft' }), [api]);
  const recent = useLoad(async () => ({ data: startedRecent((await totalsClient.reportSendsInRange({ limit: 50 })).data) }), [totalsClient]);
  const blocked = useLoad(() => api.suppressions({ page: 0 }), [api]);
  // The numbers: the totals route; if it fails, the three tiles that the report list can give (design 3.1).
  const numbers = useLoad(async () => {
    const f = rangeDates(range);
    try {
      return { kind: 'totals' as const, t: (await totalsClient.totals(f)).data };
    } catch {
      const rows = (await totalsClient.reportSendsInRange({ ...f, limit: 100 })).data;
      return { kind: 'fallback' as const, rows, from: f.from, to: f.to };
    }
  }, [totalsClient, range]);

  const killed = control.data?.data.kill_switch.paused;
  const mode = control.data?.data.mode;
  const warn = mode && mode !== 'live' ? (mode === 'off' ? 'Sending is off. Nothing is mailed.' : modeWarning(mode)) : null;
  const upcoming = comingUp(scheduled.data?.data ?? []);
  const draftRows = drafts.data?.data ?? [];
  const returned = returnedDrafts(draftRows);
  const n = numbers.data;
  const t: Totals | null = n?.kind === 'totals' ? n.t : null;
  const fb = n?.kind === 'fallback' ? fallbackTotals(n.rows) : null;
  const from = t?.from ?? (n?.kind === 'fallback' ? n.from : rangeDates(range).from);
  const to = t?.to ?? (n?.kind === 'fallback' ? n.to : rangeDates(range).to);
  const bounced = t?.bounced ?? fb?.bounced ?? 0;
  const complained = t?.complained ?? fb?.complained ?? 0;
  const inRange: Suppression[] = (blocked.data?.data ?? []).filter((s) => s.created_at.slice(0, 10) >= from);
  const problemCount = returned.length + bounced + complained;
  const never = !recent.busy && !recent.error && !scheduled.busy && !drafts.busy && !(recent.data?.data.length) && !draftRows.length && !upcoming.length;

  return (
    <PeoplePage title="Overview" linkParams={{ range: range === '30d' ? null : range }}
      actions={<a href={EMAIL_NEW} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand px-4 font-semibold text-white sm:w-auto">New email</a>}>
      {(killed || warn) && (
        <div role="status" className={`${card} ${killed ? 'border-red-700' : ''}`}>
          {killed && <p className="font-medium">Sending is stopped. Nothing more goes out until an admin resumes it.</p>}
          {warn && <p className="text-sm font-medium text-amber-800 dark:text-amber-200">{warn}</p>}
        </div>
      )}
      <LoadState busy={control.busy} error={control.error} onRetry={control.reload} message="Checking if sending is on" />

      {never ? (
        <section className={card} aria-label="First email">
          <h2 className="text-lg font-semibold">Send your first email</h2>
          <p className={muted}>Pick a ready-made template, or start blank.</p>
          <a href={EMAIL_NEW} className="inline-flex min-h-11 items-center justify-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">New email</a>
        </section>
      ) : (
        <>
          <section className="grid gap-2" aria-label="Coming up">
            <h2 className="text-lg font-semibold">Coming up</h2>
            <p className={`text-sm ${muted}`}>Times are in the club zone, {zone}. A scheduled email starts within 5 minutes of its time.</p>
            <LoadState busy={scheduled.busy} error={scheduled.error} onRetry={scheduled.reload} message="Loading scheduled emails" />
            {!scheduled.busy && !scheduled.error && <UpcomingList rows={upcoming} zone={zone} />}
            <LoadState busy={drafts.busy} error={drafts.error} onRetry={drafts.reload} message="Loading drafts" />
            {!drafts.busy && !drafts.error && draftRows.length > 0 && (
              <p className="flex flex-wrap items-center gap-2">Drafts to finish: {pageCount(draftRows.length, SEND_PAGE)}
                <a href={emailsHref({ tab: 'drafts' })} className={`${secondary} inline-flex items-center`}>Resume</a>
              </p>
            )}
          </section>

          <section className="grid gap-2" aria-label="Numbers">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{RANGE_LABEL[range]}</h2>
              <div role="group" aria-label="Range" className="flex gap-1">
                {RANGE_KEYS.map((k) => (
                  <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k === '30d' ? null : k)}
                    className={`min-h-11 min-w-11 rounded-lg border px-3 text-sm font-medium ${range === k ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>{k}</button>
                ))}
              </div>
            </div>
            <p className={`text-sm ${muted}`}>{dayRange(from, to)}. Days count in UTC, so the last evening in Denver can fall on the next day.</p>
            <LoadState busy={numbers.busy} error={numbers.error} onRetry={numbers.reload} message="Counting results" />
            {t && !numbers.busy && (
              <>
                <TileGrid items={tiles(t)} />
                <p className={`text-sm ${muted}`}>
                  {num(t.sends)} emails started in this period, {num(t.mailed)} addresses mailed. Percentages are out of the addresses mailed.
                  {t.tracking_on ? ` Tracking on since ${TRACKING_SINCE}, so early opens and clicks are small.` : ' Tracking is off, so opens and clicks are not shown.'}
                </p>
              </>
            )}
            {fb && !numbers.busy && (
              <>
                <TileGrid items={tiles(fb, true)} />
                <p className={`text-sm ${muted}`}>Based on the last {n?.kind === 'fallback' ? n.rows.length : 0} emails. The full totals could not be loaded.</p>
              </>
            )}
          </section>

          <section className="grid gap-2" aria-label="Recent emails">
            <h2 className="text-lg font-semibold">Recent emails</h2>
            <LoadState busy={recent.busy} error={recent.error} onRetry={recent.reload} message="Loading recent emails" />
            {!recent.busy && !recent.error && <RecentRows rows={recent.data?.data ?? []} zone={zone} now={Date.now()} />}
            <a href={REPORTS} className={`${secondary} inline-flex items-center justify-self-start`}>All reports</a>
          </section>

          <section className={card} aria-label="Needs attention">
            <h2 className="text-lg font-semibold">Needs attention</h2>
            {problemCount === 0 && !numbers.busy && !drafts.busy ? <p className={muted}>Nothing needs a look.</p> : (
              <ul className="grid gap-1 text-sm">
                {returned.length > 0 && <li>{returned.length} returned to draft: {returned.slice(0, 3).map((s, i) => <span key={s.id}>{i > 0 && ', '}<a href={sendHref(s.id)} className="underline underline-offset-2">{s.name}</a> ({s.error})</span>)}</li>}
                {bounced > 0 && <li>{num(bounced)} bounced</li>}
                {complained > 0 && <li>{num(complained)} marked as spam</li>}
              </ul>
            )}
            <button type="button" onClick={() => setJump((j) => j + 1)} className={`${secondary} justify-self-start`}>See problems</button>
          </section>

          <section ref={problemsRef} tabIndex={-1} className="grid gap-2" aria-label="Problems">
            <h2 className="text-lg font-semibold">Problems</h2>
            <p className={`text-sm ${muted}`}>Addresses blocked since {dayLabel(from)}: bounces, spam reports and opt-outs. Read only. Soft bounces and delays are not listed.</p>
            <LoadState busy={blocked.busy} error={blocked.error} onRetry={blocked.reload} message="Loading blocked addresses" />
            {!blocked.busy && !blocked.error && (inRange.length ? <SuppressionRows rows={inRange.slice(0, 10)} /> : <p className={muted}>No address was blocked in this period.</p>)}
            {!blocked.busy && inRange.length > 10 && <p className={`text-sm ${muted}`}>Showing the newest 10 of {inRange.length}{(blocked.data?.data.length ?? 0) >= SUPPRESSION_PAGE ? '+' : ''}.</p>}
            <a href={OPTED_OUT} className={`${secondary} inline-flex items-center justify-self-start`}>All opted-out addresses</a>
          </section>
        </>
      )}
    </PeoplePage>
  );
}
