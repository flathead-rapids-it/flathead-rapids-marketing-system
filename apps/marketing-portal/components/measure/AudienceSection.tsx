'use client';

import { useApi } from '../Shell';
import { CARD, Empty, H2, InfoIcon, Load } from './parts';
import { platformName, qs, shown, windowNote, type Audience, type AudienceRow } from '../../lib/measure';

const MUTED = 'text-xs text-neutral-600 dark:text-neutral-400';

/** The words for "no split", one per reason. Facebook is stated plainly: its follower split exists for views only. */
const NO_SPLIT: Record<string, string> = {
  facebook_views_only: 'Facebook does not split reach into followers and new people. Meta gives that split for views only, so none is shown.',
  no_window: 'Pick 7 days or 28 days to see followers and new people.',
  no_data: 'No followers / new people number yet. Meta gives it a day or two after the days end.',
};

/** One channel: reach, followers, reach rate, and for Instagram the bar of followers vs new people. Nothing here is added across channels. */
export function AudienceCard({ a }: { a: AudienceRow }) {
  const reach = shown(a.reach.value, 'count', a.reach.availability, a.reach.reason);
  const s = a.split;
  return (
    <div className={`${CARD} grid min-w-0 content-start gap-2`}>
      <p className="break-words text-sm font-medium">{platformName(a.platform)}</p>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <div className="min-w-0">
          <p className={MUTED}>People reached</p>
          <p className="text-xl font-semibold">{reach.text}</p>
          <p className={`${MUTED} break-words`}>{windowNote(a.reach) || (reach.na ? reach.note : '')}</p>
        </div>
        <div className="min-w-0">
          <p className={MUTED}>Followers now</p>
          <p className="text-xl font-semibold">{a.followers ? shown(a.followers.value, 'count').text : '—'}</p>
          <p className={`${MUTED} break-words`}>{a.followers ? 'read once a day' : 'Not read yet. It starts the first time the daily read runs.'}</p>
        </div>
      </div>
      <p className="text-sm">
        <span className={MUTED}>Reach rate </span>
        <span className="font-semibold">{a.reach_rate === null ? '—' : `${a.reach_rate}%`}</span>
        <InfoIcon metric="reach_rate" label="Reach rate" />
        {a.reach_rate === null && <span className={`${MUTED} break-words`}> Needs both reach and followers.</span>}
      </p>
      <div>
        <p className="flex items-center gap-1 text-sm font-medium">Followers / New people <InfoIcon metric="reach_split" label="Followers / New people" /></p>
        {s ? (
          <div className="grid gap-1">
            <div className="flex h-3 w-full overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800" role="img" aria-label={`${s.share_followers}% followers, ${s.share_new_people}% new people`}>
              <div className="bg-blue-700" style={{ width: `${s.share_followers}%` }} />
            </div>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5 text-sm">
              <li className="flex justify-between gap-2"><span className="min-w-0 break-words">Followers reached</span><span className="shrink-0 font-semibold">{shown(s.followers, 'count').text} ({s.share_followers}%)</span></li>
              <li className="flex justify-between gap-2"><span className="min-w-0 break-words">New people</span><span className="shrink-0 font-semibold">{shown(s.new_people, 'count').text} ({s.share_new_people}%)</span></li>
            </ul>
          </div>
        ) : <p className={`${MUTED} break-words`}>{NO_SPLIT[a.split_reason ?? 'no_data']}</p>}
      </div>
    </div>
  );
}

/**
 * Who we reached: per channel, never combined (one person can follow both, and Meta gives no joint number).
 * Reach is Meta's own number for 7 or 28 days; the split is Instagram's own follower breakdown.
 */
export default function AudienceSection({ from, to, platform }: { from: string; to: string; platform: string }) {
  const api = useApi();
  return (
    <section aria-label="Who we reached">
      <H2>Who we reached <InfoIcon metric="reach_split" label="Who we reached" /></H2>
      <Load label="Loading who we reached" deps={`${from}|${to}|${platform}|aud`} minH="min-h-28" fn={() => api.measureAudience(qs({ from, to, platform }))}>
        {(d: Audience) => (d.empty ? (
          <Empty title="No audience numbers yet">Followers and reach for the whole account are read once a day. The first ones show tomorrow.</Empty>
        ) : (
          <div className="grid gap-3">
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">{d.platforms.map((a) => <AudienceCard key={a.platform} a={a} />)}</div>
            <p className={`${MUTED} break-words`}>Facebook and Instagram count people separately, and one person can be on both, so there is no combined number. Reach is Meta&apos;s own count for the days, shown for 7 or 28 days.</p>
          </div>
        ))}
      </Load>
    </section>
  );
}
