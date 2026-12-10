import VariantThumb from '../VariantThumb';
import { CHANNEL_LABEL, type Channel } from '../../lib/objectives';
import { postLink, ROW_STATE_LABEL, timeText, type CalRow } from '../../lib/calendar';

/** One scheduled post on one channel. A link that opens the post. Mode and state are words, never colour alone. */
export default function Chip({ row }: { row: CalRow }) {
  const channel = CHANNEL_LABEL[row.channel as Channel] ?? row.channel;
  const bad = row.state === 'failed' || row.state === 'unknown';
  const stateWord = row.state === 'scheduled' ? null : ROW_STATE_LABEL[row.state] ?? row.state;
  return (
    <a
      href={postLink(row)}
      className={`grid min-h-11 grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-2 rounded-md border p-1.5 text-left text-xs ${bad ? 'border-red-700' : 'border-neutral-300 dark:border-neutral-700'}`}
    >
      {row.photo_variant_id ? (
        <VariantThumb variantId={row.photo_variant_id} className="size-10 rounded" />
      ) : (
        <span className="grid size-10 place-items-center rounded bg-neutral-100 text-[10px] font-semibold dark:bg-neutral-900" aria-hidden>{row.kind === 'reel' ? 'Reel' : 'Post'}</span>
      )}
      <span className="grid min-w-0 gap-0.5">
        <span className="font-semibold">{timeText(row.scheduled_at)} · {channel}</span>
        <span className="truncate">{row.caption_start || row.objective_name}</span>
        <span className="flex flex-wrap gap-x-2 font-semibold">
          <span className={row.dry_run ? '' : 'text-red-700 dark:text-red-400'}>{row.dry_run ? 'PRACTICE' : 'LIVE'}</span>
          {stateWord && <span className={bad ? 'text-red-700 dark:text-red-400' : ''}>{stateWord}</span>}
        </span>
      </span>
    </a>
  );
}
