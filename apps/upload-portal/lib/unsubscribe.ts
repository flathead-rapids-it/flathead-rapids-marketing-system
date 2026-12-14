// Calls for the public unsubscribe page. No sign-in and no Authorization header: the token in the link is the proof.
// The mail service (services/12-mail) answers at <api>/mail/v1/public/unsubscribe/<token>.
const API = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');

export type Reason = { code: string; label: string };
export type View = { address_masked: string; state: 'subscribed' | 'unsubscribed'; can_undo: boolean; reasons?: Reason[] };

export class UnsubscribeError extends Error {
  constructor(message: string, public kind: 'invalid' | 'busy' | 'closed' | 'network' | 'other') {
    super(message);
  }
}

const TIMEOUT_MS = 20_000;

async function call(token: string, suffix: string, method: 'GET' | 'POST', body?: unknown): Promise<View> {
  if (!API) throw new UnsubscribeError('This page is not set up yet. Please try again later.', 'closed');
  let res: Response;
  try {
    res = await fetch(`${API}/mail/v1/public/unsubscribe/${encodeURIComponent(token)}${suffix}`, {
      method,
      // No cookies, no Authorization, and no Referer: the link is the only thing we send.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new UnsubscribeError('No connection. Check your signal and try again.', 'network');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data.data as View;
  if (res.status === 404) throw new UnsubscribeError('This link does not work. It may be old or cut short. Please use the link in your newest email.', 'invalid');
  if (res.status === 429) throw new UnsubscribeError('Too many tries. Please wait a minute and try again.', 'busy');
  if (res.status === 503) throw new UnsubscribeError('This page is not open yet. Please try again later.', 'closed');
  throw new UnsubscribeError('Something went wrong. Please try again.', 'other');
}

export const loadView = (token: string) => call(token, '', 'GET');
export const optOut = (token: string, reason_code: string, reason_text?: string) =>
  call(token, '/opt-out', 'POST', reason_code === 'other' && reason_text?.trim() ? { reason_code, reason_text: reason_text.trim() } : { reason_code });
export const undo = (token: string) => call(token, '/undo', 'POST');
