import type { HistoryRow } from './objectives';

/** Same limit as the server (comments.ts MAX_COMMENT). */
export const NOTE_MAX = 1000;
/** A note left for the next person starts with this. The server keeps it as plain comment text. */
export const HANDOFF_PREFIX = 'Note for the next person: ';
/** Events by one person, of one kind, this close together show as one line. */
export const GROUP_MS = 10 * 60 * 1000;

/** Text to send, or an error. Checks the same rule as the server: 1 to 1000 characters after the handoff prefix. */
export function noteToSend(raw: string, handoff: boolean): { ok: true; text: string } | { ok: false; error: string } {
  const body = raw.trim();
  if (!body) return { ok: false, error: 'Write a note first.' };
  const text = handoff ? `${HANDOFF_PREFIX}${body}` : body;
  if (text.length > NOTE_MAX) return { ok: false, error: `Too long by ${text.length - NOTE_MAX} characters.` };
  return { ok: true, text };
}

/** How many characters are left for the note. */
export const noteLeft = (raw: string, handoff: boolean) => NOTE_MAX - (handoff ? HANDOFF_PREFIX.length : 0) - raw.trim().length;

/** The portal has no staff name list yet, so a name is "You" or a short stable tag taken from the sign-in id. */
export function actorName(actor: string | null | undefined, me: string | undefined): string {
  if (!actor) return 'The system';
  if (me && actor === me) return 'You';
  return `Teammate ${actor.replace(/[^a-z0-9]/gi, '').slice(-4).toLowerCase() || '????'}`;
}

export const isComment = (r: HistoryRow) => r.action === 'comment';
export const isHandoff = (r: HistoryRow) => isComment(r) && (r.reason ?? '').startsWith(HANDOFF_PREFIX);

export interface HistoryGroup { rows: HistoryRow[]; first: HistoryRow }

/** Rows stay oldest first. Comments are never merged. Other events merge when the same person did the same
 * thing within GROUP_MS of the previous one (for example five caption edits in a row). */
export function groupHistory(rows: HistoryRow[]): HistoryGroup[] {
  const out: HistoryGroup[] = [];
  for (const r of rows) {
    const g = out[out.length - 1];
    const prev = g?.rows[g.rows.length - 1];
    const close = prev && Date.parse(r.created_at) - Date.parse(prev.created_at) <= GROUP_MS;
    if (g && prev && !isComment(r) && !isComment(prev) && prev.actor === r.actor && prev.action === r.action && prev.item_id === r.item_id && close) g.rows.push(r);
    else out.push({ rows: [r], first: r });
  }
  return out;
}
