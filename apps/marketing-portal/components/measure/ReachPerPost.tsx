'use client';

import Link from 'next/link';
import { useApi } from '../Shell';
import { CARD, Empty, H2, InfoIcon, Load } from './parts';
import { measureHref, objectTypeName, platformName, qs, shown, type ReachPerPost as Data } from '../../lib/measure';

/**
 * Reach per post for posts published in the chosen days: the typical (middle) post, the average, the best post, and each post type.
 * Reach of posts is never added into a total (one person can see several posts), so this section has no total.
 */
export default function ReachPerPost({ from, to, platform, keep }: { from: string; to: string; platform: string; keep: Record<string, string | number | null> }) {
  const api = useApi();
  return (
    <section aria-label="Reach per post">
      <H2>Reach per post <InfoIcon metric="reach_per_post" label="Reach per post" /></H2>
      <Load label="Loading reach per post" deps={`${from}|${to}|${platform}|reach`} minH="min-h-28" fn={() => api.measureReach(qs({ from, to, platform }))}>
        {(d: Data) => (d.n_posts === 0 ? (
          <Empty title="No posts with reach in these days">
            {d.without > 0 ? `${d.without} ${d.without === 1 ? 'post was' : 'posts were'} made in these days, but Meta has not given a reach number yet.` : 'Reach shows for posts made in the chosen days, about an hour after they go live.'}
          </Empty>
        ) : (
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className={`${CARD} min-w-0`}><p className="text-sm text-neutral-600 dark:text-neutral-400">Typical post</p><p className="text-2xl font-semibold">{shown(d.median, 'count').text}</p><p className="text-xs text-neutral-600 dark:text-neutral-400">people reached, the middle of {d.n_posts} {d.n_posts === 1 ? 'post' : 'posts'}</p></div>
              <div className={`${CARD} min-w-0`}><p className="text-sm text-neutral-600 dark:text-neutral-400">Average post</p><p className="text-2xl font-semibold">{shown(d.average, 'count').text}</p><p className="text-xs text-neutral-600 dark:text-neutral-400">pulled up by big posts</p></div>
            </div>
            {d.best && (
              <Link href={measureHref('object', { id: d.best.id, ...keep })} className={`${CARD} flex min-h-16 min-w-0 items-center justify-between gap-3`}>
                <span className="min-w-0">
                  <span className="block text-sm text-neutral-600 dark:text-neutral-400">Best post</span>
                  <span className="line-clamp-2 break-words font-medium" title={d.best.title ?? undefined}>{d.best.title || `${objectTypeName(d.best.type)} on ${platformName(d.best.platform)}`}</span>
                  <span className="block text-xs text-neutral-600 dark:text-neutral-400">{platformName(d.best.platform)} · {objectTypeName(d.best.type)}</span>
                </span>
                <span className="shrink-0 text-xl font-semibold">{shown(d.best.value, 'count').text}</span>
              </Link>
            )}
            <div>
              <p className="mb-1 text-sm font-medium">By post type (typical post)</p>
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-1">
                {d.by_type.map((g) => (
                  <li key={g.key} className="flex items-baseline justify-between gap-2 border-b border-neutral-100 py-1 text-sm dark:border-neutral-900">
                    <span className="min-w-0 break-words">{objectTypeName(g.key)} <span className="text-xs text-neutral-600 dark:text-neutral-400">({g.n} {g.n === 1 ? 'post' : 'posts'})</span></span>
                    <span className="shrink-0 font-semibold">{shown(g.median, 'count').text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Posts made {from} to {to}. Facebook and Instagram count people in their own way. No total is shown: one person can see several posts.
              {d.without > 0 && ` ${d.without} ${d.without === 1 ? 'post has' : 'posts have'} no reach number yet and ${d.without === 1 ? 'is' : 'are'} left out.`}
              {d.n_settling > 0 && ` ${d.n_settling} ${d.n_settling === 1 ? 'post is' : 'posts are'} under 48 hours old, so Meta may still raise ${d.n_settling === 1 ? 'its' : 'their'} number.`}
            </p>
          </div>
        ))}
      </Load>
    </section>
  );
}
