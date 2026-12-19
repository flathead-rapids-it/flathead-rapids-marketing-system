import CopyButton from './CopyButton';
import Wait from './Wait';
import type { ReelUsage } from '../lib/api';
import { CHANNEL_NAME, POST_STATUS_TEXT, postTone, shortId, type Tone } from '../lib/reel-library';

const TONE: Record<Tone, string> = {
  good: 'text-green-800 dark:text-green-300',
  grey: 'text-neutral-600 dark:text-neutral-400',
  bad: 'text-red-800 dark:text-red-300',
  wait: 'text-amber-800 dark:text-amber-300',
};
const MARK: Record<Tone, string> = { good: '●', grey: '◐', bad: '✕', wait: '…' };
type Post = ReelUsage['posts'][number];

const LINK = 'inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-3 font-medium underline dark:border-neutral-700';

/** The post's own ID, short, with a copy button. */
function PostId({ id }: { id: string }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <code className="rounded bg-neutral-100 px-2 py-1 text-xs dark:bg-neutral-800" title={id}>{shortId(id)}</code>
      <CopyButton text={id} label="Copy ID" what="post ID" />
    </span>
  );
}

/** Every post made from this Reel, newest first. A test run (saved before test runs were removed) is grey and says so. */
export default function PostLog({ usage, state, onRetry }: { usage: ReelUsage | null; state: 'loading' | 'ready' | 'unavailable' | 'error'; onRetry?: () => void }) {
  return (
    <section aria-label="Post log" className="grid min-w-0 gap-2">
      <h2 className="text-base font-semibold">Post log</h2>
      <Wait active={state === 'loading'} message="Loading the Post log" scroll={false} />
      {state === 'unavailable' && <p className="text-sm text-neutral-600 dark:text-neutral-400">The Post log is not available yet. Check Posts to see what was sent.</p>}
      {state === 'error' && <Wait active={false} message="" error="Could not load the Post log." onRetry={onRetry} scroll={false} />}
      {state === 'ready' && usage && usage.posts.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">Not posted yet.</p>}
      {state === 'ready' && usage && usage.posts.length > 0 && (
        <>
          {/* Under 640 px: one card per post, so nothing is cut off at the right edge. */}
          <ul className="grid gap-3 sm:hidden" aria-label="Posts">
            {usage.posts.map((p) => (
              <li key={p.id} className="grid min-w-0 gap-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
                <PostCard p={p} />
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-neutral-800">
                  <th className="py-1 pr-3 font-medium">When</th>
                  <th className="py-1 pr-3 font-medium">Channel</th>
                  <th className="py-1 pr-3 font-medium">Result</th>
                  <th className="py-1 pr-3 font-medium">Link or error</th>
                  <th className="py-1 font-medium">ID</th>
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
                      <td className="py-1 pr-3">
                        {p.permalink ? <a href={p.permalink} target="_blank" rel="noreferrer" className="hit underline">Open on {CHANNEL_NAME[p.channel] ?? p.channel}</a> : p.status === 'dry_run' ? <span className="text-neutral-600 dark:text-neutral-400">Nothing was sent</span> : null}
                        {p.error && <span className="block break-words text-xs text-red-700 dark:text-red-300">{p.error}</span>}
                      </td>
                      <td className="py-1"><PostId id={p.id} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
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
          . <a href="/objectives/" className="hit underline">Open Objectives</a>
        </p>
      )}
    </section>
  );
}

function PostCard({ p }: { p: Post }) {
  const tone = postTone(p.status);
  const when = p.published_at ?? p.created_at;
  const channel = CHANNEL_NAME[p.channel] ?? p.channel;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-semibold">{channel}</span>
        <span className={TONE[tone]}>{MARK[tone]} {POST_STATUS_TEXT[p.status] ?? p.status}</span>
      </div>
      <time dateTime={when} className="text-neutral-600 dark:text-neutral-400">{new Date(when).toLocaleString()}</time>
      {p.status === 'unknown' && <p className="text-xs">Meta did not answer. Do not post again until checked.</p>}
      {p.permalink && <a href={p.permalink} target="_blank" rel="noreferrer" className={`${LINK} justify-self-start`}>Open on {channel}</a>}
      {!p.permalink && p.status === 'dry_run' && <p className="text-neutral-600 dark:text-neutral-400">Nothing was sent</p>}
      {p.error && <p className="break-words text-xs text-red-700 dark:text-red-300">{p.error}</p>}
      <PostId id={p.id} />
    </>
  );
}
