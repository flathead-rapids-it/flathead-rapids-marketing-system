// Talks to the API. Every call needs a signed-in team member's token.

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

export type ModerationItem = {
  id: string;
  file_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'manual_review';
  score_explicit: string | number | null;
  score_violence: string | number | null;
  score_hate: string | number | null;
  mime_type: string | null;
  size_bytes: string | number | null;
  created_at: string;
  /** When it was taken, from the file. Null when the file does not say. */
  captured_at: string | null;
  preview_url: string | null;
};

export type Asset = {
  id: string;
  media_type: 'photo' | 'video' | 'document';
  mime_type: string;
  size_bytes: string | number;
  original_name: string;
  title: string | null;
  description: string | null;
  tags: string[];
  uploaded_by: string | null;
  created_at: string;
  /** When it was taken, from the file. Null when the file does not say. */
  captured_at: string | null;
  view_url: string | null;
};

export type Page<T> = { data: T[]; total: number };

type Fetch = typeof fetch;

/** Builds an API client. base is the API address; getToken returns a fresh token or undefined. */
export function createApi(base: string, getToken: () => Promise<string | undefined>, doFetch: Fetch = fetch) {
  const root = base.replace(/\/$/, '');

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const token = await getToken();
    if (!token) throw new ApiError('Your sign-in has ended. Sign in again.', 401, 'SIGNED_OUT');
    let res: Response;
    try {
      res = await doFetch(`${root}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('No connection. Check your network and try again.', 0, 'NETWORK');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message =
        res.status === 403 ? 'Your account does not have access to this.' : data.message ?? 'Something went wrong. Try again.';
      throw new ApiError(message, res.status, data.code);
    }
    return data as T;
  }

  return {
    moderationQueue: () => call<Page<ModerationItem>>('GET', '/guard/v1/moderation/queue'),
    approve: (id: string, note?: string) =>
      call<ModerationItem>('POST', `/guard/v1/moderation/queue/${encodeURIComponent(id)}/approve`, note ? { note } : {}),
    reject: (id: string, note: string) =>
      call<ModerationItem>('POST', `/guard/v1/moderation/queue/${encodeURIComponent(id)}/reject`, { note }),
    assets: (query: string) => call<Page<Asset>>('GET', `/catalog/v1/assets${query ? `?${query}` : ''}`),
  };
}

export type Api = ReturnType<typeof createApi>;
