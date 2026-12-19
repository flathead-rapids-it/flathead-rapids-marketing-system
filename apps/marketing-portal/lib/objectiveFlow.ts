/**
 * The seven stages of an objective and the one-sentence "next step".
 * The stage is a derived label (no new stored state). Pure functions, no network.
 * Source: .review/objective-workflow-ux.md sections 3, 4.1 and 7a.
 */
import { todayISO, type Item, type Objective, type ObjectiveStatus, type ScheduleRow } from './objectives';

export type Stage = 'draft' | 'planning' | 'ready' | 'scheduled' | 'live' | 'paused' | 'done';

/**
 * What the Next step box shows. On a post screen (?item=) it is hidden: the post has its own stage and next line.
 * While the add form is open (?add=) the button is hidden so it cannot change the form under the person.
 */
export function stepBarMode(add: string | null | undefined, item: string | null | undefined): 'hidden' | 'text' | 'full' {
  if (item) return 'hidden';
  return add ? 'text' : 'full';
}

export const STAGE_LABEL: Record<Stage, string> = {
  draft: 'Draft', planning: 'Planning', ready: 'Ready for approval', scheduled: 'Scheduled', live: 'Live', paused: 'Paused', done: 'Done',
};

type ObjectiveLike = Pick<Objective, 'status' | 'start_date' | 'end_date'>;
type ItemLike = Pick<Item, 'id' | 'state' | 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>;
type RowLike = Pick<ScheduleRow, 'item_id' | 'state' | 'scheduled_at' | 'dry_run'>;

const denverDay = (iso: string) => todayISO(new Date(iso));
const inRange = (o: ObjectiveLike, today: string) => o.start_date <= today && (!o.end_date || today <= o.end_date);

/**
 * `schedules` is optional: the portal may know the times of only some posts.
 * Without it, "Live" needs a posted item; with it, a row due today also counts.
 */
export function stageOf(o: ObjectiveLike, items: ItemLike[], today = todayISO(), schedules?: RowLike[]): Stage {
  if (o.status === 'paused') return 'paused';
  if (o.status === 'ended' || o.status === 'archived') return 'done';
  if (items.length === 0) return 'draft';
  if (items.some((i) => i.state === 'draft' || i.state === 'rejected')) return 'planning';
  if (items.some((i) => i.state === 'pending_approval')) return 'ready';
  if (o.status === 'active' && inRange(o, today)) {
    const rowToday = (schedules ?? []).some((r) => ['scheduled', 'firing', 'done'].includes(r.state) && denverDay(r.scheduled_at) === today);
    if (rowToday || items.some((i) => i.state === 'posted')) return 'live';
  }
  return 'scheduled';
}

/**
 * Stage from list data only (counts, no items). Approximate: a draft with posts reads "Planning".
 * shortcut: exact stage needs the items; upgrade when the list route returns stage counts (P-3).
 */
export function listStage(o: Pick<Objective, 'status' | 'start_date' | 'end_date' | 'item_count'>, today = todayISO()): Stage {
  if (o.status === 'paused') return 'paused';
  if (o.status === 'ended' || o.status === 'archived') return 'done';
  if (!o.item_count) return 'draft';
  if (o.status === 'draft') return 'planning';
  return inRange(o, today) ? 'live' : 'scheduled';
}

export type ChecklistPart = { key: 'photo' | 'caption' | 'channel'; label: string; ok: boolean; missing: string };

/** Same three reasons as the server's incompleteReasons (item-store.ts). */
export function checklistOf(p: Pick<Item, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): ChecklistPart[] {
  const reel = p.kind === 'reel';
  return [
    { key: 'photo', label: reel ? 'Reel' : 'Photo', ok: reel ? !!p.reel : p.assets.length >= 1, missing: reel ? 'a reel' : 'a photo' },
    { key: 'caption', label: 'Caption', ok: !!p.caption.trim(), missing: 'a caption' },
    { key: 'channel', label: 'Channel', ok: p.channels.length > 0, missing: 'a channel' },
  ];
}

export const missingOf = (p: Parameters<typeof checklistOf>[0]): string[] => checklistOf(p).filter((c) => !c.ok).map((c) => c.missing);

export interface NextStep {
  text: string;
  /** What the button does. `copy` copies the page link. Otherwise it opens a tab, optionally one post. */
  button: { label: string; tab?: 'goals' | 'posts' | 'results'; item?: string; add?: 'image' | 'reel'; copy?: boolean } | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function nextStep(
  stage: Stage,
  items: ItemLike[],
  opts: { isAdmin?: boolean; schedules?: RowLike[]; now?: Date; objectiveStatus?: ObjectiveStatus } = {},
): NextStep {
  const now = opts.now ?? new Date();
  const rows = opts.schedules;
  switch (stage) {
    case 'draft':
      return { text: 'Add your first post.', button: { label: 'Add post', tab: 'posts', add: 'image' } };
    case 'planning': {
      const rejected = items.filter((i) => i.state === 'rejected');
      const drafts = items.filter((i) => i.state === 'draft');
      const lacking = (key: ChecklistPart['key']) => drafts.filter((i) => !checklistOf(i).find((c) => c.key === key)!.ok);
      const photos = lacking('photo');
      const captions = lacking('caption');
      const channels = lacking('channel');
      const need = (list: ItemLike[], one: string, many: string) => ({
        text: `${plural(list.length, 'post')} ${list.length === 1 ? `needs ${one}` : `need ${many}`}.`,
        button: { label: 'Open first one', tab: 'posts' as const, item: list[0].id },
      });
      if (photos.length) return photos.every((i) => i.kind === 'reel') ? need(photos, 'a reel', 'reels') : need(photos, 'a photo', 'photos');
      if (captions.length) return need(captions, 'a caption', 'captions');
      if (channels.length) return need(channels, 'a channel', 'channels');
      if (rejected.length) return { text: `${plural(rejected.length, 'post')} ${rejected.length === 1 ? 'was' : 'were'} sent back. See why and fix.`, button: { label: 'Open first one', tab: 'posts', item: rejected[0].id } };
      return { text: 'Send them for approval.', button: { label: 'Open posts', tab: 'posts' } };
    }
    case 'ready': {
      const pending = items.filter((i) => i.state === 'pending_approval');
      if (opts.isAdmin) return { text: `${plural(pending.length, 'post is', 'posts are')} waiting for you.`, button: { label: 'Open approvals', tab: 'posts', item: pending[0]?.id } };
      return { text: 'Waiting for approval.', button: { label: 'Copy link to remind an admin', copy: true } };
    }
    case 'scheduled': {
      const approved = items.filter((i) => i.state === 'approved');
      const have = new Set((rows ?? []).filter((r) => r.state === 'scheduled').map((r) => r.item_id));
      const unscheduled = approved.filter((i) => !have.has(i.id));
      if (unscheduled.length) return { text: 'Pick when each post goes out.', button: { label: 'Schedule', tab: 'posts', item: unscheduled[0].id } };
      const next = (rows ?? []).filter((r) => r.state === 'scheduled' && new Date(r.scheduled_at) > now).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0];
      if (!next) return { text: 'All posts are approved.', button: { label: 'Open posts', tab: 'posts' } };
      const days = Math.max(0, Math.round((new Date(next.scheduled_at).getTime() - now.getTime()) / 86_400_000));
      return { text: `First post ${days === 0 ? 'is today' : `in ${plural(days, 'day')}`}${next.dry_run ? ', practice run' : ''}.`, button: { label: 'Open posts', tab: 'posts', item: next.item_id } };
    }
    case 'live': {
      const left = (rows ?? []).filter((r) => r.state === 'scheduled' || r.state === 'firing').filter((r) => denverDay(r.scheduled_at) === todayISO(now));
      const n = new Set(left.map((r) => r.item_id)).size;
      return { text: n ? `Today: ${plural(n, 'post')} to go.` : 'Live. No more posts today.', button: { label: 'Open posts', tab: 'posts' } };
    }
    case 'paused':
      return { text: 'Paused. Nothing will post.', button: { label: 'Resume', tab: 'goals' } };
    case 'done':
      return { text: 'This objective has ended.', button: { label: 'See results', tab: 'results' } };
  }
}

/** The plain "needs work" line for a list card. Counts the server does not send yet are skipped. */
export function needsWorkLine(o: { pending_count?: number; incomplete_count?: number; rejected_count?: number }): string | null {
  const parts: string[] = [];
  if (o.incomplete_count) parts.push(`${plural(o.incomplete_count, 'post')} need${o.incomplete_count === 1 ? 's' : ''} work`);
  if (o.rejected_count) parts.push(`${o.rejected_count} sent back`);
  if (o.pending_count) parts.push(`${o.pending_count} waiting for approval`);
  return parts.length ? parts.join(', ') : null;
}

/** Tab to open when the address has none: Goals only for a Draft, else Posts. */
export const defaultTab = (stage: Stage | null): 'goals' | 'posts' => (stage && stage !== 'draft' ? 'posts' : 'goals');

/** The address changes a Next step button makes. Add opens the photo form (?add=image), the one the Posts tab knows. */
export function stepParams(b: NonNullable<NextStep['button']>): Record<string, string | null> {
  return { tab: b.tab ?? null, item: b.item ?? null, add: b.add ?? null };
}

/** The objective list: status filters, paging and search. Search runs on the loaded rows (the API has no text search). */
export const LIST_PAGE = 50;
export const LIST_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'draft', label: 'Drafts' }, { value: 'paused', label: 'Paused' }, { value: 'ended', label: 'Ended' },
];
/** A status from the address, or '' (All) when it is missing or unknown. */
export const listFilterOf = (raw: string | null): string => (LIST_FILTERS.some((f) => f.value === raw) ? (raw as string) : '');

export function matchesQuery(o: Pick<Objective, 'id' | 'name' | 'goal_statement'> & { primary_kpi?: string | null }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [o.name, o.goal_statement, o.primary_kpi ?? '', o.id].some((v) => (v ?? '').toLowerCase().includes(q));
}

/** Add a page to the list. A row that is already there is replaced, not doubled. */
export function mergePage<T extends { id: string }>(have: T[], page: T[]): T[] {
  const ids = new Set(page.map((p) => p.id));
  return [...have.filter((h) => !ids.has(h.id)), ...page];
}
export const hasMore = (loaded: number, total: number) => loaded < total;

/** One line above the list. */
export function listCountText(shown: number, loaded: number, total: number, query: string): string {
  if (query.trim()) return `${shown} of ${loaded} loaded match${total > loaded ? ` (${total} in all)` : ''}`;
  if (total === 0) return 'No objectives yet.';
  return total > loaded ? `${loaded} of ${total} objectives` : `${total} objective${total === 1 ? '' : 's'}`;
}
