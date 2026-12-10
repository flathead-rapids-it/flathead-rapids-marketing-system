'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import Wait from '../Wait';
import ModeChip from '../objective/ModeChip';
import { useQueryParam } from '../useQueryParam';
import { setParams } from '../../lib/deeplink';
import { modeOf } from '../../lib/campaigns';
import { objErrorText, type Objective } from '../../lib/objectives';
import {
  applyFilters, dayTitle, groupByDay, parseChannel, parseDay, parseMode, parseView, rangeFor, rangeTitle, shift, todayKey,
  type CalRow, type CalView,
} from '../../lib/calendar';
import { input, secondary } from '../ui';
import Chip from './Chip';

const POLL_MS = 60_000;

/** True from the md breakpoint up. False on the first render, so the phone layout is the default. */
function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(min-width: 768px)');
    const on = () => setWide(q.matches);
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return wide;
}

/**
 * Scheduled posts by day, in Denver time. ?view=week|month, ?date=YYYY-MM-DD, ?objective=<id>, ?channel=, ?mode=live|practice.
 * Phone: an agenda list of days that have posts. Wide screens: a week or month grid. Read only: a chip opens the post.
 */
export default function Calendar() {
  const api = useApi();
  const [viewP] = useQueryParam('view');
  const [dateP] = useQueryParam('date');
  const [objective] = useQueryParam('objective');
  const [channelP] = useQueryParam('channel');
  const [modeP] = useQueryParam('mode');
  const view = parseView(viewP);
  const anchor = parseDay(dateP);
  const channel = parseChannel(channelP);
  const mode = parseMode(modeP);
  const wide = useWide();

  const [rows, setRows] = useState<CalRow[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [objectives, setObjectives] = useState<Objective[]>([]);
  const range = useMemo(() => rangeFor(view, anchor), [view, anchor]);

  useEffect(() => {
    let live = true;
    api.request<{ data: Objective[] }>('GET', '/campaigns/v1/objectives').then((r) => live && setObjectives(r.data)).catch(() => undefined);
    return () => { live = false; };
  }, [api]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setRows(null);
    try {
      const q = new URLSearchParams({ from: range.from, to: range.to });
      if (objective) q.set('objective_id', objective);
      const r = await api.request<{ data: CalRow[]; truncated: boolean }>('GET', `/campaigns/v1/objectives/calendar?${q}`);
      setRows(r.data);
      setTruncated(r.truncated);
      setError(null);
    } catch (e) {
      setError(objErrorText(e, 'Could not load the calendar.'));
    }
  }, [api, range, objective]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const shown = useMemo(() => applyFilters(rows ?? [], { channel, mode }), [rows, channel, mode]);
  const byDay = useMemo(() => groupByDay(shown), [shown]);
  const today = todayKey();
  const go = (d: string, v: CalView = view) => setParams({ view: v, date: d });

  return (
    <main className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 p-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Calendar</h1>
        {rows && rows.length > 0 && <ModeChip mode={modeOf(shown.map((r) => r.dry_run))} />}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => go(shift(view, anchor, -1))} aria-label={view === 'week' ? 'Previous week' : 'Previous month'} className={secondary}>←</button>
        <button type="button" onClick={() => go(today)} className={secondary}>Today</button>
        <button type="button" onClick={() => go(shift(view, anchor, 1))} aria-label={view === 'week' ? 'Next week' : 'Next month'} className={secondary}>→</button>
        <p aria-live="polite" className="mx-2 font-semibold">{rangeTitle(view, anchor)}</p>
        <div role="group" aria-label="View" className="ml-auto flex gap-1">
          {(['week', 'month'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => go(anchor, v)} className={`${secondary} ${view === v ? 'bg-neutral-200 dark:bg-neutral-800' : ''}`}>{v === 'week' ? 'Week' : 'Month'}</button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <select aria-label="Objective" value={objective ?? ''} onChange={(e) => setParams({ objective: e.target.value || null })} className={`${input} max-w-full`}>
          <option value="">All objectives</option>
          {objectives.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select aria-label="Channel" value={channel ?? ''} onChange={(e) => setParams({ channel: e.target.value || null })} className={input}>
          <option value="">All channels</option>
          <option value="facebook">Facebook</option>
          <option value="instagram">Instagram</option>
        </select>
        <select aria-label="Mode" value={mode ?? ''} onChange={(e) => setParams({ mode: e.target.value || null })} className={input}>
          <option value="">Live and practice</option>
          <option value="live">LIVE only</option>
          <option value="practice">PRACTICE only</option>
        </select>
      </div>

      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />}
      {!rows && !error && <Wait active message="Loading the calendar" />}
      {truncated && <p role="status" className="rounded-md bg-amber-100 p-3 text-sm text-amber-950">Showing the first 1000 posts. Pick one objective or a shorter range to see the rest.</p>}
      {rows && rows.length === 0 && !error && <p className="text-sm text-neutral-600 dark:text-neutral-400">Nothing is scheduled in this range.</p>}
      {rows && rows.length > 0 && shown.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No posts match these filters.</p>}

      {rows && (wide ? <Grid days={range.days} byDay={byDay} today={today} month={view === 'month' ? anchor.slice(0, 7) : null} /> : <Agenda days={range.days} byDay={byDay} today={today} />)}
    </main>
  );
}

/** Phone: only the days that have posts, and today. */
function Agenda({ days, byDay, today }: { days: string[]; byDay: Map<string, CalRow[]>; today: string }) {
  const shown = days.filter((d) => byDay.has(d));
  return (
    <ol aria-label="Agenda" className="grid gap-3">
      {shown.map((d) => (
        <li key={d} className="grid gap-2">
          <h2 className="text-sm font-semibold">{dayTitle(d)}{d === today ? ' (today)' : ''}</h2>
          <ul className="grid gap-2">{byDay.get(d)!.map((r) => <li key={`${r.item_id}:${r.channel}`}><Chip row={r} /></li>)}</ul>
        </li>
      ))}
    </ol>
  );
}

/** Wide: seven columns. In a month view, days of other months are dimmed. */
function Grid({ days, byDay, today, month }: { days: string[]; byDay: Map<string, CalRow[]>; today: string; month: string | null }) {
  return (
    <div role="grid" aria-label="Calendar" className="grid grid-cols-7 gap-px rounded-md border border-neutral-300 bg-neutral-300 dark:border-neutral-700 dark:bg-neutral-700">
      {days.map((d) => {
        const list = byDay.get(d) ?? [];
        const other = month !== null && !d.startsWith(month);
        return (
          <div key={d} role="gridcell" aria-label={dayTitle(d)} className={`grid min-h-24 min-w-0 content-start gap-1 bg-white p-1.5 dark:bg-neutral-950 ${other ? 'opacity-50' : ''}`}>
            <p className={`text-xs font-semibold ${d === today ? 'w-fit rounded-full bg-brand px-2 py-0.5 text-white' : ''}`}>{dayTitle(d)}</p>
            {list.map((r) => <Chip key={`${r.item_id}:${r.channel}`} row={r} />)}
          </div>
        );
      })}
    </div>
  );
}
