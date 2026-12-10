'use client';

import type { ReactNode } from 'react';
import IdChip from '../IdChip';
import VariantThumb from '../VariantThumb';
import ModeChip from '../objective/ModeChip';
import { CHANNEL_LABEL, KIND_LABEL } from '../../lib/objectives';
import { postHref, timeText, type TodayPost } from '../../lib/today';

/** One post on the Today page: picture, time, caption start, channels, mode, its ID with a copy button, and a link to open it. Read only. */
export default function PostRow({ post, now, when, children, showObjective = true }: { post: TodayPost; now: number; when?: string; children?: ReactNode; showObjective?: boolean }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800" data-item={post.item_id}>
      {post.photo_variant_id ? (
        <VariantThumb variantId={post.photo_variant_id} className="size-16 shrink-0 rounded" />
      ) : (
        <div className="flex size-16 shrink-0 items-center justify-center rounded bg-neutral-100 text-xs text-neutral-500 dark:bg-neutral-900">{KIND_LABEL[post.kind]}</div>
      )}
      <div className="grid min-w-0 gap-2">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-semibold">{when ?? timeText(post.scheduled_at, now)}</span>
          <span className="text-sm text-neutral-600 dark:text-neutral-400">{post.channels.map((c) => CHANNEL_LABEL[c]).join(' and ')}</span>
        </p>
        <p className="break-words text-sm">{post.caption_start || 'No caption'}</p>
        {showObjective && <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">{post.objective_name}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <ModeChip mode={post.mode} />
          <IdChip id={post.item_id} label="Post ID" />
          <a href={postHref(post.objective_id, post.item_id)} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">Open post</a>
        </div>
        {children}
      </div>
    </li>
  );
}
