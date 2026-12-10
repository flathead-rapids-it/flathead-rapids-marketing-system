'use client';

import { countdownText, nextUp, stateText } from '../../lib/today';
import type { TodayView } from '../../lib/objectives';
import PostRow from './PostRow';

/** The next 3 posts to go out, with a countdown from the local clock. */
export default function NextUp({ view, now, showObjective }: { view: TodayView; now: number; showObjective: boolean }) {
  const posts = nextUp(view);
  return (
    <section aria-labelledby="next-up" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h2 id="next-up" className="text-lg font-semibold">Next up</h2>
      {posts.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">Nothing is scheduled in the next 2 days.</p>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {posts.map((p) => (
            <PostRow key={`${p.item_id}|${p.scheduled_at}`} post={p} now={now} showObjective={showObjective}>
              <p className="text-sm font-medium">{stateText(p)}, {p.state === 'firing' ? 'working on it' : countdownText(p.scheduled_at, now)}</p>
            </PostRow>
          ))}
        </ul>
      )}
    </section>
  );
}
