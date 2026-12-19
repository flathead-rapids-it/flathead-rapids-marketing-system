'use client';

import type { TodayView } from '../../lib/objectives';
import { justPosted, stateText } from '../../lib/today';
import PostRow from './PostRow';

/** The last 5 posts that went out. An old test run says so. */
export default function JustPosted({ view, now, showObjective }: { view: TodayView; now: number; showObjective: boolean }) {
  const posts = justPosted(view);
  return (
    <section aria-labelledby="just-posted" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h2 id="just-posted" className="text-lg font-semibold">Just posted</h2>
      {posts.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">Nothing has gone out in the last day.</p>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {posts.map((p) => (
            <PostRow key={`${p.item_id}|${p.scheduled_at}`} post={p} now={now} showObjective={showObjective}>
              <p className="text-sm font-medium">{stateText(p)}{p.dry_run ? '. Nothing was sent to Facebook or Instagram.' : ''}</p>
            </PostRow>
          ))}
        </ul>
      )}
    </section>
  );
}
