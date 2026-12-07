const BASE = (process.env.NEXT_PUBLIC_INGEST_URL ?? 'http://localhost:3002').replace(/\/$/, '');

const JSON_TIMEOUT_MS = 30_000;
// A transfer that moves no bytes for this long is treated as dead.
const STALL_MS = 60_000;

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

/** Sends a bearer token when given one. Without it the request is anonymous. */
async function call<T>(path: string, body?: unknown, token?: string, method: 'GET' | 'POST' = 'POST'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new ApiError('The server took too long. Please try again.', 0, 'TIMEOUT');
    throw new ApiError('No connection. Check your signal and try again.', 0, 'NETWORK');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.message ?? 'Something went wrong. Please try again.', res.status, data.code);
  return data as T;
}

/** user_id is set when the session belongs to a signed-in team member. */
export type UploadSession = { id: string; user_id: string | null };
export type SignedUpload = {
  file_id: string;
  upload_url: string;
  method: 'PUT';
  headers: Record<string, string>;
};

/** `who` is the uploader's name plus the proof from checkCode. The server ignores it for signed-in team members. */
export const createSession = (metadata: Record<string, string>, token?: string, who?: { name: string; verified_token: string }) =>
  call<UploadSession>('/uploads', { source: 'web', metadata, ...who }, token);

export type VerifyOptions = { required: boolean; email: boolean; phone: boolean };
export const getVerifyOptions = () => call<VerifyOptions>('/verify/options', undefined, undefined, 'GET');

export const sendCode = (contact: { email: string } | { phone: string }) =>
  call<{ id: string; expires_in: number }>('/verify/start', contact);

export type Verified = { token: string; expires_at: string; kind: 'email' | 'phone'; contact: string };
export const checkCode = (id: string, code: string) => call<Verified>('/verify/check', { id, code });

export const requestUpload = (
  sessionId: string,
  file: { name: string; mime_type: string; size_bytes: number },
  token?: string
) => call<SignedUpload>(`/uploads/${sessionId}/files`, file, token);

export const completeUpload = (sessionId: string, fileId: string, token?: string) =>
  call<unknown>(`/uploads/${sessionId}/files/${fileId}/complete`, undefined, token);

/** Whole-request limit: assume at least 50 KB/s, between 2 minutes and 2 hours. */
export const putTimeoutMs = (sizeBytes: number) => Math.min(2 * 3600_000, Math.max(120_000, (sizeBytes / (50 * 1024)) * 1000));

/** Send the file straight to S3. XHR (not fetch) because only XHR reports upload progress. */
export function putToStorage(
  target: SignedUpload,
  file: File,
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.open(target.method, target.upload_url);
    for (const [k, v] of Object.entries(target.headers)) xhr.setRequestHeader(k, v);
    xhr.timeout = putTimeoutMs(file.size);

    let stall: ReturnType<typeof setTimeout>;
    const timedOut = () => reject(new ApiError('The upload timed out. Please try again.', 0, 'TIMEOUT'));
    let stalled = false;
    stall = setTimeout(() => ((stalled = true), xhr.abort()), STALL_MS);
    xhr.upload.onprogress = (e) => {
      clearTimeout(stall);
      stall = setTimeout(() => ((stalled = true), xhr.abort()), STALL_MS);
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      clearTimeout(stall);
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError('The upload was interrupted. Please try again.', xhr.status, 'STORAGE'));
    };
    xhr.onerror = () => {
      clearTimeout(stall);
      reject(new ApiError('No connection. Check your signal and try again.', 0, 'NETWORK'));
    };
    xhr.onabort = () => {
      clearTimeout(stall);
      if (stalled) timedOut();
      else reject(new ApiError('The upload was cancelled.', 0, 'NETWORK'));
    };
    xhr.ontimeout = () => {
      clearTimeout(stall);
      timedOut();
    };
    xhr.send(file);
  });
}
