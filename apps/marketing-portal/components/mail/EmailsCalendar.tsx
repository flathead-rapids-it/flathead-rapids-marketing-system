'use client';

// The month calendar of the Emails page (design 3.3). A grid on a wide screen, a day-by-day agenda on a phone.
// Data: scheduled and running emails (all of them) plus the emails that started in the month (PR 8a's dated list).
import { useMemo, useRef } from 'react';
import { secondary } from '../ui';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Badge, LoadState, card, muted, useLoad } from '../people/parts';
import { SEND_STATUS_LABEL, SEND_STATUS_TONE, sendHref, type MailApi } from '../../lib/mail-api';
import { totalsApi } from '../../lib/mail-api-totals';
import { EMAIL_NEW } from '../../lib/mail-routes';
import {
  TILES_PER_DAY, byDay, calendarItem, dayKey, dayLabel, loadStarted, loadUpcoming, monthGrid, monthTitle, shiftMonth, thisMonth, timeLabel, type CalendarItem,
} from '../../lib/mail-calendar';
import type { Api } from '../../lib/api';

const TILE = { ok: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100', warn: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100', bad: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100', plain: 'bg-neutral-100 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100' } as const;
const newOn = (day: string) => `${EMAIL_NEW}?date=${day}`;

function Tile({ it, zone }: { it: CalendarItem; zone: string }) {
  return (
    <a href={sendHref(it.id)} className={`flex min-h-11 min-w-0 items-center gap-1 rounded px-1.5 py-1 text-xs ${TILE[SEND_STATUS_TONE[it.status]]}`} title={`${it.name}: ${SEND_STATUS_LABEL[it.status]}`}>
      <span className="shrink-0 font-semibold">{timeLabel(it.at, zone)}</span><span className="truncate">{it.name}</span>
    </a>
  );
}

function DayList({ day, items, zone, onClose }: { day: string; items: CalendarItem[]; zone: string; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useReveal(ref, day);
  return (
    <section ref={ref} aria-labelledby="day-list-h" className={`${card} ${REVEAL_MARGIN}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id="day-list-h" tabIndex={-1} className="text-lg font-semibold">{dayLabel(day)}</h2>
        <button type="button" className={secondary} onClick={onClose}>Close</button>
      </div>
      {items.length === 0 ? <p className={muted}>Nothing planned on this day.</p> : (
        <ul className="grid gap-2">{items.map((it) => <li key={it.id} className="flex flex-wrap items-center gap-2"><Tile it={it} zone={zone} /><Badge tone={SEND_STATUS_TONE[it.status]}>{SEND_STATUS_LABEL[it.status]}</Badge></li>)}</ul>
      )}
      <a href={newOn(day)} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">New email on {dayLabel(day)}</a>
    </section>
  );
}

export function EmailsCalendar({ api, shared, zone, month, day, onMonth, onDay }: { api: MailApi; shared: Pick<Api, 'request'>; zone: string; month: string; day: string | null; onMonth: (m: string | null) => void; onDay: (d: string | null) => void }) {
  const now = useMemo(() => new Date(), []);
  const today = thisMonth(now, zone);
  const upcoming = useLoad(() => loadUpcoming(api), [api]);
  const started = useLoad(() => loadStarted(totalsApi(shared), month), [shared, month]);
  const items = useMemo(() => {
    const all = [...(upcoming.data ?? []), ...(started.data ?? [])].map(calendarItem).filter((x): x is CalendarItem => x !== null);
    return byDay(all, zone);
  }, [upcoming.data, started.data, zone]);
  const weeks = useMemo(() => monthGrid(month), [month]);
  const inMonth = weeks.flat().filter((c) => c.inMonth);
  const planned = inMonth.filter((c) => items.has(c.day));
  const go = (m: string) => { onMonth(m === today ? null : m); onDay(null); };
  const busy = upcoming.busy || started.busy;
  const todayKey = dayKey(now.toISOString(), zone);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button type="button" className={secondary} aria-label="Previous month" onClick={() => go(shiftMonth(month, -1))}>Previous</button>
          <h2 className="min-w-36 text-center text-lg font-semibold" aria-live="polite">{monthTitle(month)}</h2>
          <button type="button" className={secondary} aria-label="Next month" onClick={() => go(shiftMonth(month, 1))}>Next</button>
        </div>
        <button type="button" className={secondary} disabled={month === today} onClick={() => go(today)}>This month</button>
      </div>
      <p className={`text-sm ${muted}`}>Times are in {zone}. An email starts within 5 minutes of its time. Drafts have no date, so they show in the list only.</p>
      <LoadState busy={busy} error={upcoming.error ?? started.error} onRetry={() => { upcoming.reload(); started.reload(); }} message="Loading the calendar" />
      {!busy && !upcoming.error && !started.error && planned.length === 0 && (
        <div className={card}>
          <p>Nothing planned in {monthTitle(month).split(' ')[0]}.</p>
          <a href={EMAIL_NEW} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">New email</a>
        </div>
      )}
      {!busy && (
        <>
          <div role="grid" aria-label={monthTitle(month)} className="hidden grid-cols-7 gap-1 sm:grid">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} role="columnheader" className="px-1 text-sm font-medium">{d}</div>)}
            {weeks.flat().map((c) => {
              const list = c.inMonth ? items.get(c.day) ?? [] : [];
              return (
                <div key={c.day} role="gridcell" aria-label={dayLabel(c.day)} className={`grid min-h-28 min-w-0 content-start gap-1 rounded border p-1 ${c.inMonth ? 'border-neutral-300 dark:border-neutral-700' : 'border-transparent opacity-40'} ${c.day === todayKey ? 'ring-2 ring-brand' : ''}`}>
                  <span className="text-xs font-medium">{Number(c.day.slice(8))}</span>
                  {list.slice(0, TILES_PER_DAY).map((it) => <Tile key={it.id} it={it} zone={zone} />)}
                  {list.length > TILES_PER_DAY && <button type="button" className="min-h-11 rounded text-left text-xs underline" onClick={() => onDay(c.day)}>+{list.length - TILES_PER_DAY} more</button>}
                  {c.inMonth && list.length === 0 && c.day >= todayKey && <a href={newOn(c.day)} className="inline-flex min-h-11 items-center text-xs text-neutral-500 underline dark:text-neutral-400" aria-label={`New email on ${dayLabel(c.day)}`}>+ New</a>}
                </div>
              );
            })}
          </div>
          <ul className="grid gap-2 sm:hidden" aria-label="Agenda">
            {planned.map((c) => (
              <li key={c.day} className={`${card} p-3`}>
                <h3 className="font-semibold">{dayLabel(c.day)}</h3>
                {(items.get(c.day) ?? []).map((it) => <Tile key={it.id} it={it} zone={zone} />)}
              </li>
            ))}
          </ul>
        </>
      )}
      {day && <DayList day={day} items={items.get(day) ?? []} zone={zone} onClose={() => onDay(null)} />}
    </div>
  );
}
