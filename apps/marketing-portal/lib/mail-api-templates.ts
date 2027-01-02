// Templates (PR 7): the small client calls and pure helpers the library and the editors need that lib/mail-api.ts (another owner) lacks.
// A new file on purpose. Pure parts test in node.

import type { Api } from './api';
import { KIND_LABEL, needsApproval, type Content, type ContentVersion, type Kind, type Template } from './mail-api';
import { EMAIL_NEW, TEMPLATE_LAYOUTS, layoutHref } from './mail-routes';

const P = '/mail/v1';

/** Every saved version of one message, newest first. */
export const contentVersions = (api: Pick<Api, 'request'>, id: string) =>
  api.request<{ data: ContentVersion[] }>('GET', `${P}/contents/${encodeURIComponent(id)}/versions`);

/** Where "Use this template" goes: the Start step, which reads `template`. */
export const templateUseHref = (id: string) => `${EMAIL_NEW}?template=${encodeURIComponent(id)}`;

export const LIBRARY_PAGE = 24;

/** Name search for the library. Case blind, every word must match. */
export function matchName(rows: Content[], q: string | null): Content[] {
  const words = (q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
}

/** One page of a list. `page` is 1 based and is pulled back into range. */
export function pageOf<T>(rows: T[], page: number, size = LIBRARY_PAGE): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1), pages);
  return { rows: rows.slice((p - 1) * size, p * size), page: p, pages };
}

/** Old `?view=` values of the templates page. layouts -> the layouts page, messages -> this page, anything else is unknown. */
export function oldView(v: string | null): 'layouts' | 'messages' | 'unknown' | null {
  if (v === null) return null;
  return v === 'layouts' || v === 'messages' ? v : 'unknown';
}

/** The "New template" choice: a starter (a new layout is made) or a layout that already exists. */
export type StartFrom = { kind: 'starter'; key: string } | { kind: 'layout'; id: string };
export const startValue = (s: StartFrom) => (s.kind === 'starter' ? `starter:${s.key}` : `layout:${s.id}`);
export function parseStart(v: string): StartFrom | null {
  const i = v.indexOf(':');
  if (i < 0) return null;
  const kind = v.slice(0, i);
  const rest = v.slice(i + 1);
  if (!rest) return null;
  return kind === 'starter' ? { kind: 'starter', key: rest } : kind === 'layout' ? { kind: 'layout', id: rest } : null;
}

/** True when the words in the form differ from the saved version. */
export function isDirty(form: { subject: string; preheader: string; slots: Record<string, string> }, saved: ContentVersion | null, names: string[]): boolean {
  if (!saved) return !!(form.subject || form.preheader || names.some((n) => form.slots[n]));
  const was = saved.body?.slots ?? {};
  return form.subject !== saved.subject || form.preheader !== saved.preheader || names.some((n) => (form.slots[n] ?? '') !== (was[n] ?? ''));
}

/** Runs async jobs at most `limit` at a time, in the order they were added. Used for the card thumbnails. */
export function limiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    while (active < limit && waiting.length) { active += 1; waiting.shift()!(); }
  };
  return function run<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      waiting.push(() => { job().then(resolve, reject).finally(() => { active -= 1; next(); }); });
      next();
    });
  };
}

/** What to tell a person when no layout of a kind is ready: what is missing, the exact clicks, and where to go. */
export function noLayoutHelp(kind: Kind, layouts: Pick<Template, 'id' | 'name' | 'kind' | 'archived' | 'approved_by'>[]): { text: string; href: string; link: string } {
  const label = KIND_LABEL[kind];
  const waiting = layouts.find((t) => t.kind === kind && !t.archived && needsApproval(t));
  if (waiting) return {
    text: `The ${label} layout "${waiting.name}" is waiting for an admin. An admin opens it, clicks Approve next to the newest version, then Yes, approve. Then come back here.`,
    href: layoutHref(waiting.id), link: `Open "${waiting.name}"`,
  };
  return {
    text: `There is no ${label} layout yet. An admin clicks Add a layout, picks a ${label} starting point, clicks Add layout, opens it and clicks Approve. Then come back here.`,
    href: TEMPLATE_LAYOUTS, link: 'Go to Layouts',
  };
}
