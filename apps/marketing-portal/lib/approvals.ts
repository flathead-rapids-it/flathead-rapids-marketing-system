// The approvals queue: posts waiting for an admin, across objectives. Pure helpers so they test in node.
// Approve is sent at once. Undo sends `revise` (the server allows it from approved while nothing is scheduled).
// Reject is not on this page yet: the Open link goes to the post, which has the reject form.
import type { Api } from './api';
import type { Channel, ItemKind } from './objectives';

export interface ApprovalRow {
  /** Same as item_id. The shared hold helpers in lib/review.ts key on `id`. */
  id: string;
  item_id: string;
  objective_id: string;
  objective_name: string;
  kind: ItemKind;
  channels: Channel[];
  caption_start: string;
  submitter: string;
  waiting_since: string;
  photo_variant_id: string | null;
  planned_at: string | null;
}

export const QUEUE_LIMIT = 100;
const P = '/campaigns/v1/objectives';

/** The queue, newest first. `total` can be larger than `data` (the page asks for QUEUE_LIMIT). */
export async function loadQueue(api: Pick<Api, 'request'>) {
  const r = await api.request<{ data: Omit<ApprovalRow, 'id'>[]; total: number }>('GET', `${P}/items?state=pending_approval&limit=${QUEUE_LIMIT}`);
  if (!Array.isArray(r?.data)) throw new Error('The server answered without a list. Try again.');
  return { data: r.data.map((x) => ({ ...x, id: x.item_id })), total: r.total };
}

const stepUrl = (r: ApprovalRow, action: 'approve' | 'revise') => `${P}/${encodeURIComponent(r.objective_id)}/items/${encodeURIComponent(r.item_id)}/${action}`;
export const approveRow = (api: Pick<Api, 'request'>, r: ApprovalRow) => api.request('POST', stepUrl(r, 'approve'));
export const undoApprove = (api: Pick<Api, 'request'>, r: ApprovalRow) => api.request('POST', stepUrl(r, 'revise'));

/** True when this person sent the post in. Self-approval is allowed, so this only changes the label. */
export const isMine = (r: Pick<ApprovalRow, 'submitter'>, me: string | undefined) => !!me && r.submitter === me;

/** Admins see every row. Everyone else sees only their own submissions, read only. */
export const visibleRows = (rows: ApprovalRow[], isAdmin: boolean, me: string | undefined) => (isAdmin ? rows : rows.filter((r) => isMine(r, me)));

/** "Waiting since Tue" (this week), else "Waiting since Dec 3". Local time of the browser. */
export function waitingSince(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Waiting';
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 1 && d.getDate() === now.getDate()) return 'Waiting since today';
  if (days < 6) return `Waiting since ${d.toLocaleDateString('en-US', { weekday: 'short' })}`;
  return `Waiting since ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

/** The link that opens the post on its objective page. */
export const openLink = (r: Pick<ApprovalRow, 'objective_id' | 'item_id'>) =>
  `/objectives/?id=${encodeURIComponent(r.objective_id)}&tab=posts&item=${encodeURIComponent(r.item_id)}`;
