import Wait from './Wait';
import type { ReelUsage } from '../lib/api';
import { CHANNEL_NAME, POST_STATUS_TEXT, postTone, type Tone } from '../lib/reel-library';

const TONE: Record<Tone, string> = {
  good: 'text-green-800 dark:text-green-300',
  grey: 'text-neutral-500',
  bad: 'text-red-800 dark:text-red-300',
  wait: 'text-amber-800 dark:text-amber-300',
};
const MARK: Record<Tone, string> = { good: '●', grey: '◐', bad: '✕', wait: '…' };

/** Every post made from this Reel, newest first. A dry run is grey and says so: it is a rehearsal, never a real post. */
export default function PostLog({ usage, state, onRetry }: { usage: ReelUsage | null; state: 'loading' | 'ready' | 'unavailable' | 'error'; onRetry?: () => void }) {
  return (
    <section aria-label="Post log" className="grid gap-2">
      <h2 className="text-base font-semibold">Post log</h2>
      <Wait active={state === 'loading'} message="Loading the Post log" scroll={false} />
      {state === 'unavailable' && <p className="text-sm text-neutral-600 dark:text-neutral-400">The Post log is not available yet. Check Posts to see what was sent.</p>}
      {state === 'error' && <Wait active={false} message="" error="Could not load the Post log." onRetry={onRetry} scroll={false} />}
      {state === 'ready' && usage && usage.posts.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">Not posted yet.</p>}
      {state === 'ready' && usage && usage.posts.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-200 dark:border-neutral-800">
                <th className="py-1 pr-3 font-medium">When</th>
                <th className="py-1 pr-3 font-medium">Channel</th>
                <th className="py-1 pr-3 font-medium">Result</th>
                <th className="py-1 font-medium">Link or error</th>
              </tr>
            </thead>
            <tbody>
              {usage.posts.map((p) => {
                const tone = postTone(p.status);
                const when = p.published_at ?? p.created_at;
                return (
                  <tr key={p.id} className="border-b border-neutral-100 align-top dark:border-neutral-900">
                    <td className="py-1 pr-3 whitespace-nowrap"><time dateTime={when}>{new Date(when).toLocaleString()}</time></td>
                    <td className="py-1 pr-3">{CHANNEL_NAME[p.channel] ?? p.channel}</td>
                    <td className={`py-1 pr-3 whitespace-nowrap ${TONE[tone]}`}>
                      {MARK[tone]} {POST_STATUS_TEXT[p.status] ?? p.status}
                      {p.status === 'unknown' && <span className="block text-xs">Meta did not answer. Do not post again until checked.</span>}
                    </td>
                    <td className="py-1">
                      {p.permalink ? <a href={p.permalink} target="_blank" rel="noreferrer" className="hit underline">Open on {CHANNEL_NAME[p.channel] ?? p.channel}</a> : p.status === 'dry_run' ? <span className="text-neutral-500">Nothing was sent</span> : null}
                      {p.error && <span className="block break-words text-xs text-red-700 dark:text-red-300">{p.error}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {state === 'ready' && usage && usage.campaigns.length > 0 && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Campaigns:{' '}
          {usage.campaigns.map((c, i) => (
            <span key={c.id}>
              {i > 0 && ', '}
              {c.name} ({c.status})
            </span>
          ))}
          . <a href="/campaigns/" className="hit underline">Open Campaigns</a>
        </p>
      )}
    </section>
  );
}
