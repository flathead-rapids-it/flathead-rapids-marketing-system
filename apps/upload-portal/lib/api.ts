const BASE = (process.env.NEXT_PUBLIC_INGEST_URL ?? 'http://localhost:3002').replace(/\/$/, '');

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
async function call<T>(path: string, body?: unknown, token?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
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

export const createSession = (metadata: Record<string, string>, token?: string) =>
  call<UploadSession>('/uploads', { source: 'web', metadata }, token);

export const requestUpload = (
  sessionId: string,
  file: { name: string; mime_type: string; size_bytes: number },
  token?: string
) => call<SignedUpload>(`/uploads/${sessionId}/files`, file, token);

export const completeUpload = (sessionId: string, fileId: string, token?: string) =>
  call<unknown>(`/uploads/${sessionId}/files/${fileId}/complete`, undefined, token);

/** Send the file straight to S3. XHR (not fetch) because only XHR reports upload progress. */
export function putToStorage(
  target: SignedUpload,
  file: File,
  onProgress: (fraction: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.upload_url);
    for (const [k, v] of Object.entries(target.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError('The upload was interrupted. Please try again.', xhr.status));
    xhr.onerror = () => reject(new ApiError('No connection. Check your signal and try again.', 0, 'NETWORK'));
    xhr.ontimeout = () => reject(new ApiError('The upload timed out. Please try again.', 0, 'TIMEOUT'));
    xhr.send(file);
  });
}
