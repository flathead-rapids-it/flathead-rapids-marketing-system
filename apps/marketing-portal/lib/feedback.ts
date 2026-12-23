// Words and small rules for the Feedback box and Settings > Feedback. Pure, so they test in node.

/** Window event the menu button, the More sheet and the palette send to open the box. */
export const OPEN_FEEDBACK_EVENT = 'frys:open-feedback';
export const openFeedback = () => window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));

export const MESSAGE_MAX = 2000;
export const NOTE_MAX = 2000;
export const FEEDBACK_ADMIN_HREF = '/settings/feedback/';

export type Mood = 'bad' | 'ok' | 'good';
export const MOODS: { value: Mood; face: string; label: string }[] = [
  { value: 'bad', face: '🙁', label: 'Not good' },
  { value: 'ok', face: '😐', label: 'Okay' },
  { value: 'good', face: '🙂', label: 'Good' },
];
export const moodFace = (m: string | null | undefined): string => MOODS.find((x) => x.value === m)?.face ?? '';
export const moodLabel = (m: string | null | undefined): string => MOODS.find((x) => x.value === m)?.label ?? 'No mood';

export type FeedbackStatus = 'new' | 'triaged' | 'actioned' | 'wont_do' | 'duplicate';
export const STATUS_ORDER: FeedbackStatus[] = ['new', 'triaged', 'actioned', 'wont_do', 'duplicate'];
export const STATUS_LABEL: Record<FeedbackStatus, string> = { new: 'New', triaged: 'Triaged', actioned: 'Actioned', wont_do: "Won't do", duplicate: 'Duplicate' };
export const STATUS_CHIP: Record<FeedbackStatus, string> = {
  new: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-100',
  triaged: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  actioned: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-100',
  wont_do: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  duplicate: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
};
export const isStatus = (v: string | null | undefined): v is FeedbackStatus => !!v && (STATUS_ORDER as string[]).includes(v);

export type FeedbackRow = { id: string; created_at: string; user_name: string | null; user_email: string | null; mood: Mood | null; message: string; page_url: string | null; status: FeedbackStatus };
export type FeedbackAction = { id: string; created_at: string; actor_type: 'user' | 'agent'; actor_name: string | null; status: FeedbackStatus; action_taken: string | null; link: string | null };
export type FeedbackDetail = {
  entry: FeedbackRow & { user_oid: string; user_roles: string[]; contact_ok: boolean; route: string | null; context: Record<string, unknown> };
  actions: FeedbackAction[];
};

/** The draft survives closing the box, a failed send and moving to another page (the Shell remounts on each page). Memory only. */
export type Draft = { message: string; mood: Mood | null; contactOk: boolean };
const EMPTY: Draft = { message: '', mood: null, contactOk: false };
let draft: Draft = { ...EMPTY };
export const getDraft = (): Draft => draft;
export const setDraft = (d: Partial<Draft>): void => {
  draft = { ...draft, ...d };
};
export const clearDraft = (): void => {
  draft = { ...EMPTY };
};

/** The body of POST /feedback. `context` comes from lib/feedbackLog.ts snapshot(). */
export function buildBody(d: Draft, context: Record<string, unknown>) {
  return { message: d.message.trim(), mood: d.mood, contact_ok: d.contactOk === true, context };
}

/** Only an http(s) link is shown as a link. Anything else is plain text. */
export const safeHref = (v: string | null | undefined): string | null => {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
};
