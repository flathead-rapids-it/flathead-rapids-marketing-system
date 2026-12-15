import { flagsOf, isUnscreened, levelOf, percent, topScore, type Level, type ScoreSource } from '../lib/review';

// Color plus a word, never color alone.
const STYLE: Record<Level, { bar: string; text: string; word: string }> = {
  high: { bar: 'bg-red-600', text: 'text-red-700 dark:text-red-400', word: 'High' },
  medium: { bar: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400', word: 'Check' },
  low: { bar: 'bg-emerald-600', text: 'text-emerald-700 dark:text-emerald-400', word: 'Low' },
};

/** Small badge for a list row: the worst score. */
export function ScoreBadge({ item }: { item: ScoreSource }) {
  if (isUnscreened(item)) return <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">Not AI-checked · look at it</span>;
  if (!flagsOf(item).length) return <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">No flags</span>;
  const top = topScore(item);
  const s = STYLE[levelOf(top.value)];
  return (
    <span className={`text-xs font-semibold ${s.text}`}>
      {s.word} · {top.label} {percent(top.value)}
    </span>
  );
}

/** All three AI scores as bars. */
export default function ScoreBars({ item }: { item: ScoreSource }) {
  if (isUnscreened(item)) {
    return (
      <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
        The AI could not check this file (it only checks JPEG and PNG photos up to 15 MB). Please look at it yourself before you approve it.
      </p>
    );
  }
  if (!flagsOf(item).length) return <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">No flags</p>;
  return (
    <dl className="grid gap-2">
      {flagsOf(item).map((score) => {
        const s = STYLE[levelOf(score.value)];
        return (
          <div key={score.label}>
            <div className="flex justify-between text-sm">
              <dt>{score.label}</dt>
              <dd className={`font-semibold ${s.text}`}>
                {s.word} · {percent(score.value)}
              </dd>
            </div>
            <div className="h-2 rounded bg-neutral-200 dark:bg-neutral-800" aria-hidden>
              <div className={`h-2 rounded ${s.bar}`} style={{ width: `${Math.min(score.value, 100)}%` }} />
            </div>
          </div>
        );
      })}
    </dl>
  );
}
