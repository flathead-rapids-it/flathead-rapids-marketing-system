// What the shared <Wait> notice shows. Pure, so it is tested without a browser.
// Rule for the Reels pages: anything that makes the person wait shows this in view, with plain words,
// and a failure shows the reason and Try again.

export type WaitState = {
  /** True while the work runs. */
  active: boolean;
  /** Plain words for the wait, e.g. "Finding the beats". */
  message: string;
  /** How long it usually takes, e.g. "about 15-20 s". Shown after the message. */
  usually?: string;
  /** Set when the work failed. Wins over `active`. */
  error?: string | null;
  /** 0 to 1 when the work knows how far it is. Without it the bar is a moving one. */
  progress?: number | null;
};

export type WaitView =
  | { kind: 'idle' }
  | { kind: 'waiting'; text: string; progress: number | null }
  | { kind: 'error'; text: string };

const clean = (s: string) => s.replace(/[….]+$/, '').trim();

export function waitView(s: WaitState): WaitView {
  if (s.error) return { kind: 'error', text: s.error };
  if (!s.active) return { kind: 'idle' };
  const p = s.progress == null || Number.isNaN(s.progress) ? null : Math.min(1, Math.max(0, s.progress));
  return { kind: 'waiting', text: `${clean(s.message)}…${s.usually ? ` ${s.usually}` : ''}`, progress: p };
}
