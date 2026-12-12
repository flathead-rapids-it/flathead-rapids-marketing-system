'use client';

import { CartesianGrid, Line as RLine, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { chartModel, periodLabel, platformName, shown, trendBuildNote, type ChartLine, type ChartRow, type Unit } from '../../lib/measure';

// Charts come from Recharts (MIT, SVG, keyboard arrows move the tooltip, touch shows it). This file only maps our data to it.
export const LINE_COLORS = ['#2563eb', '#db2777', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];
export type Line = ChartLine;

const AXIS = { fill: 'currentColor', fontSize: 11 } as const;

/** What one row says about one line: the number, or why there is none. Never a 0 for a missing day. */
function cell(row: ChartRow, id: string, unit: Unit): string {
  const c = row.info[id];
  if (!c) return '—';
  if (c.state === 'ok') return shown(c.value, unit).text;
  return c.state === 'gap' ? '— not available' : '— no reading';
}

/**
 * Line chart, 240 px high. Real points are dots; a line joins them, also across days nobody read. A day the platform could not
 * give breaks the line and is never drawn as 0. `settle` = how many of the last periods are under 72 h old; they are shaded.
 */
export function TrendChart({ series, previous, yoy, unit, labels, settle = 0, grain = 'day' }: {
  series: Line[]; previous?: Line[]; yoy?: Line[]; unit: Unit; labels?: Record<string, string>; settle?: number; grain?: 'day' | 'week';
}) {
  const prev = previous?.filter((s) => s.points.some((p) => p.value !== null));
  const lastYear = yoy?.filter((s) => s.points.some((p) => p.value !== null));
  const m = chartModel(series, prev, settle, 45, lastYear);
  const name = (k: string) => labels?.[k] ?? (k === 'one' || k === 'all' ? 'This period' : platformName(k));
  const colorOf = (k: string) => LINE_COLORS[Math.max(0, series.findIndex((s) => s.key === k)) % LINE_COLORS.length];
  const values = m.rows.flatMap((r) => Object.values(r.run)).filter((v): v is number => v !== null);
  const max = values.length ? Math.max(...values) : 0;
  const bridged = series.some((s) => s.points.some((p) => p.value === null && !p.na && !(p.n_na ?? 0) && !(p.n_pending ?? 0)));
  const note = trendBuildNote(series);
  const ids = [...series.map((s) => s.key), ...(prev ?? []).map((s) => `prev:${s.key}`), ...(lastYear ?? []).map((s) => `yoy:${s.key}`)];
  const idName = (id: string) => (id.startsWith('prev:') ? `${name(id.slice(5))}, days before` : id.startsWith('yoy:') ? `${name(id.slice(4))}, last year` : name(id));
  const wk = grain === 'week' ? 'Week of ' : '';
  return (
    <div className="min-w-0">
      <div role="group" aria-label={prev || lastYear?.length ? 'Trend over the chosen days. The dashed line is the days before, the dotted line is the same days last year. Use the left and right arrow keys to move through the days. A table of the numbers follows.' : 'Trend over the chosen days. Use the left and right arrow keys to move through the days. A table of the numbers follows.'} className="h-60 w-full min-w-0 text-neutral-600 dark:text-neutral-400">
        <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 320, height: 240 }}>
          <LineChart data={m.rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} accessibilityLayer>
            <CartesianGrid stroke="currentColor" strokeOpacity={0.15} vertical={false} />
            <XAxis dataKey="period" tickFormatter={periodLabel} tick={AXIS} interval="preserveStartEnd" minTickGap={28} tickMargin={4} stroke="currentColor" strokeOpacity={0.4} />
            <YAxis width={44} tick={AXIS} allowDecimals={unit !== 'count'} domain={[(lo: number) => Math.min(0, lo), (hi: number) => Math.max(1, hi)]} tickFormatter={(v: number) => shown(v, unit).text} stroke="currentColor" strokeOpacity={0.4} />
            {m.shadeFrom && <ReferenceArea x1={m.shadeFrom} x2={m.rows[m.rows.length - 1].period} fill="#d97706" fillOpacity={0.14} strokeOpacity={0} />}
            <Tooltip
              isAnimationActive={false}
              wrapperStyle={{ zIndex: 20, maxWidth: '85vw' }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
                if (!row) return null;
                return (
                  <div className="max-w-[16rem] rounded-md border border-neutral-300 bg-white p-2 text-xs text-neutral-900 shadow [overflow-wrap:anywhere] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">
                    <p className="font-medium">{wk}{periodLabel(row.period)}{m.settleFrom && row.period >= m.settleFrom ? ' (settling)' : ''}</p>
                    {ids.map((id) => {
                      const old = id.startsWith('prev:') || id.startsWith('yoy:');
                      return <p key={id}>{old ? `${idName(id)} (${periodLabel(row.info[id]?.period ?? '')}${id.startsWith('yoy:') ? ` ${(row.info[id]?.period ?? '').slice(0, 4)}` : ''})` : name(id)}: {cell(row, id, unit)}</p>;
                    })}
                  </div>
                );
              }}
            />
            {m.runs.map((r) => (
              <RLine
                key={r.dataKey} type="linear" dataKey={(row: ChartRow) => row.run[r.dataKey] ?? null} name={name(r.key)} stroke={colorOf(r.key)} strokeWidth={2}
                strokeOpacity={r.previous ? 0.7 : 1} strokeDasharray={r.yoy ? '2 4' : r.previous ? '6 4' : undefined} connectNulls isAnimationActive={false}
                dot={r.dots && !r.previous ? { r: 3, fill: colorOf(r.key), strokeWidth: 0 } : r.dots ? { r: 2.5, fill: colorOf(r.key), fillOpacity: 0.7, strokeWidth: 0 } : false}
                activeDot={{ r: 5 }}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 text-xs text-neutral-600 dark:text-neutral-400">
        <span>{m.okDays ? `Highest ${shown(max, unit).text}` : 'No numbers in these days'}</span>
        {bridged && m.okDays > 1 && <span>Lines join days with a number. Dots are real numbers.</span>}
      </div>
      {note && <p data-build-note className="text-xs text-neutral-600 dark:text-neutral-400">{note}</p>}
      {m.settleFrom && <p className="text-xs text-amber-800 dark:text-amber-300">Shaded days are still settling. Meta can take up to 48 hours to finish counting.</p>}
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {series.map((s) => <li key={s.key} className="flex items-center gap-1"><span aria-hidden className="inline-block h-0.5 w-4" style={{ background: colorOf(s.key) }} />{name(s.key)}</li>)}
        {(prev ?? []).map((s) => <li key={`p-${s.key}`} className="flex items-center gap-1"><span aria-hidden className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: colorOf(s.key) }} />{name(s.key)}, days before</li>)}
        {(lastYear ?? []).map((s) => <li key={`y-${s.key}`} className="flex items-center gap-1"><span aria-hidden className="inline-block w-4 border-t-2 border-dotted" style={{ borderColor: colorOf(s.key) }} />{name(s.key)}, last year</li>)}
      </ul>
      <details className="mt-1 text-xs">
        <summary className="min-h-11 cursor-pointer py-3 underline">Show the numbers as a table</summary>
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-left [overflow-wrap:anywhere]">
            <caption className="sr-only">Numbers behind the trend chart</caption>
            <thead><tr><th scope="col" className="py-1 pr-2 font-medium">{grain === 'week' ? 'Week of' : 'Day'}</th>{ids.map((id) => <th key={id} scope="col" className="py-1 pr-2 font-medium">{idName(id)}</th>)}</tr></thead>
            <tbody>
              {m.rows.map((r, i) => (
                <tr key={i} className="border-t border-neutral-100 dark:border-neutral-900">
                  <th scope="row" className="py-1 pr-2 font-normal">{periodLabel(r.period)}</th>
                  {ids.map((id) => <td key={id} className="py-1 pr-2">{cell(r, id, unit)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** Small line for a KPI card, no axes. A day with no number breaks the line; a lone number is a dot. */
export function Sparkline({ values, h = 32 }: { values: (number | null)[]; h?: number }) {
  const m = chartModel([{ key: 'one', points: values.map((value, i) => ({ period: String(i), value, na: value === null })) }], undefined, 0, 0);
  if (!m.runs.length) {
    return <svg viewBox={`0 0 120 ${h}`} width="100%" height={h} role="img" aria-label="No trend yet" preserveAspectRatio="none" className="text-brand"><line x1="0" x2="120" y1={h - 2} y2={h - 2} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="3 3" /></svg>;
  }
  return (
    <div role="img" aria-label="Last days, trend line" className="text-brand" style={{ height: h }}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 120, height: h }}>
        <LineChart data={m.rows} margin={{ top: 3, right: 3, bottom: 3, left: 3 }} accessibilityLayer={false}>
          <XAxis dataKey="period" hide />
          <YAxis hide domain={[(lo: number) => Math.min(0, lo), (hi: number) => Math.max(1, hi)]} />
          {m.runs.map((r) => <RLine key={r.dataKey} type="linear" dataKey={(row: ChartRow) => row.run[r.dataKey] ?? null} stroke="currentColor" strokeWidth={1.5} connectNulls isAnimationActive={false} dot={r.dots ? { r: 2, fill: 'currentColor', strokeWidth: 0 } : false} />)}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
