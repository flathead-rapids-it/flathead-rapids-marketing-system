// Owner: PR 6 (Create flow).
import type { StubSpec } from './stub';

/** The Start step: name, type, template, sender and audience. It makes the draft. */
export const EMAIL_NEW = '/mail/emails/new/';
/** The checklist page of one draft: `?id=<email>&step=to|from|subject|content|test|schedule&review=1&content=<message id>`. */
const EDIT = '/mail/emails/edit/';
// Typed string | null for the callers written before this page existed (they test it); it is never null now.
export const EMAIL_EDIT: string | null = EDIT;

/** The old `/mail/sends/new/` wizard. `content` (a message id) is the same kind of id as `template`. Steps and choices are dropped. */
export const SENDS_NEW_STUB: StubSpec = { to: EMAIL_NEW, keep: ['date'], rename: { content: 'template' } };

/** The checklist address of one draft. Empty values are left out. */
export function editHref(id: string, o: { step?: string | null; content?: string | null; date?: string | null } = {}): string {
  const q = new URLSearchParams({ id });
  if (o.step) q.set('step', o.step);
  if (o.content) q.set('content', o.content);
  if (o.date) q.set('date', o.date);
  return `${EDIT}?${q.toString()}`;
}
