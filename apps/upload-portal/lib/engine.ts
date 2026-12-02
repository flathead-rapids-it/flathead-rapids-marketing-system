import { ApiError, type SignedUpload } from './api';
import { fileKey } from './dupes';
import { checkFile } from './files';
import { SessionManager, type Slot } from './sessions';
import { withRetry } from './retry';

export type Status = 'queued' | 'uploading' | 'finishing' | 'done' | 'error' | 'skipped';

export type Item = {
  id: string;
  key: string;
  name: string;
  size: number;
  mimeType: string;
  status: Status;
  progress: number; // 0..1
  retries: number; // automatic retries used so far
  error?: string;
  duplicate?: boolean;
  previewUrl?: string;
};

export type EngineDeps = {
  createSession: () => Promise<string>;
  requestUpload: (sessionId: string, file: { name: string; mime_type: string; size_bytes: number }) => Promise<SignedUpload>;
  put: (signed: SignedUpload, file: File, onProgress: (loaded: number, total: number) => void) => Promise<void>;
  complete: (sessionId: string, fileId: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  isSent: (key: string) => boolean;
  markSent: (key: string) => void;
  onChange: () => void;
  concurrency?: number;
  random?: () => number;
  now?: () => number;
};

export const POOL_SIZE = 3;
export const PREVIEW_LIMIT = 30;
// A signed URL lives 15 minutes; do not reuse one older than this.
const SIGNED_REUSE_MS = 10 * 60_000;

const needsNewSession = (e: unknown) =>
  e instanceof ApiError && ([401, 403, 410].includes(e.status) || (e.status === 429 && e.code === 'TOO_MANY_FILES'));

export class UploadEngine {
  private items = new Map<string, Item>();
  private files = new Map<string, File>();
  private queue: string[] = [];
  private active = 0;
  private sessions: SessionManager;
  private previewsGiven = 0;
  /** Cumulative bytes put on the wire, including re-sent bytes. Only goes up. */
  wireBytes = 0;
  maxActive = 0;

  constructor(private deps: EngineDeps) {
    this.sessions = new SessionManager(deps.createSession);
  }

  snapshot(): Item[] {
    return Array.from(this.items.values());
  }

  get busy(): boolean {
    return this.active > 0 || this.queue.length > 0;
  }

  /** Returns the new items so the caller can attach previews. */
  add(list: File[]): Item[] {
    const added: Item[] = [];
    const seen = new Set(Array.from(this.items.values()).filter((i) => i.status !== 'skipped').map((i) => i.key));
    for (const file of list) {
      const key = fileKey(file);
      const base = { id: crypto.randomUUID(), key, name: file.name, size: file.size, progress: 0, retries: 0 };
      const check = checkFile(file.name, file.type, file.size);
      let item: Item;
      if (!check.ok) {
        item = { ...base, mimeType: file.type, status: 'skipped', error: check.message };
      } else if (this.deps.isSent(key) || seen.has(key)) {
        item = { ...base, mimeType: check.mimeType, status: 'skipped', duplicate: true, error: 'Already sent from this device.' };
        this.files.set(item.id, file);
      } else {
        item = { ...base, mimeType: check.mimeType, status: 'queued' };
        seen.add(key);
        this.files.set(item.id, file);
        this.queue.push(item.id);
      }
      this.items.set(item.id, item);
      added.push(item);
    }
    this.deps.onChange();
    this.pump();
    return added;
  }

  /** True while the first PREVIEW_LIMIT files are still being handed out. */
  takePreviewSlot(): boolean {
    return this.previewsGiven < PREVIEW_LIMIT && ++this.previewsGiven > 0;
  }

  fileOf(id: string): File | undefined {
    return this.files.get(id);
  }

  setPreview(id: string, previewUrl: string): void {
    this.update(id, { previewUrl });
  }

  retry(id: string): void {
    const it = this.items.get(id);
    if (!it || (it.status !== 'error' && !(it.status === 'skipped' && it.duplicate))) return;
    this.update(id, { status: 'queued', error: undefined, duplicate: false, progress: 0, retries: 0 });
    this.queue.push(id);
    this.pump();
  }

  retryAll(): void {
    for (const it of this.snapshot()) if (it.status === 'error') this.retry(it.id);
  }

  dismiss(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status === 'uploading' || it.status === 'finishing') return;
    this.queue = this.queue.filter((q) => q !== id);
    this.items.delete(id);
    this.files.delete(id);
    this.deps.onChange();
  }

  /** "Send more": forget everything that is finished. */
  reset(): void {
    for (const it of this.snapshot()) if (!['queued', 'uploading', 'finishing'].includes(it.status)) this.dismiss(it.id);
  }

  private update(id: string, changes: Partial<Item>): void {
    const it = this.items.get(id);
    if (!it) return;
    this.items.set(id, { ...it, ...changes });
    this.deps.onChange();
  }

  private pump(): void {
    const limit = this.deps.concurrency ?? POOL_SIZE;
    while (this.active < limit && this.queue.length > 0) {
      const id = this.queue.shift()!;
      this.active += 1;
      this.maxActive = Math.max(this.maxActive, this.active);
      void this.run(id).finally(() => {
        this.active -= 1;
        this.pump();
        this.deps.onChange();
      });
    }
  }

  private async sign(file: File, mimeType: string): Promise<{ signed: SignedUpload; sessionId: string }> {
    for (let replaced = 0; ; replaced++) {
      const slot: Slot = this.sessions.reserve();
      try {
        const sessionId = await slot.ready;
        const signed = await this.deps.requestUpload(sessionId, { name: file.name, mime_type: mimeType, size_bytes: file.size });
        return { signed, sessionId };
      } catch (e) {
        // Full, expired or signed-out session: open a new one (up to twice). A plain gateway 429 is not this; it backs off.
        if (replaced < 2 && needsNewSession(e)) {
          this.sessions.invalidate(slot);
          continue;
        }
        throw e;
      }
    }
  }

  private async run(id: string): Promise<void> {
    const file = this.files.get(id);
    const item = this.items.get(id);
    if (!file || !item) return;
    const now = this.deps.now ?? Date.now;
    let signed: { signed: SignedUpload; sessionId: string } | undefined;
    let signedAt = 0;
    let putDone = false;
    let lastLoaded = 0;

    this.update(id, { status: 'uploading', progress: 0, error: undefined, retries: 0 });
    try {
      await withRetry(
        async () => {
          if (!putDone) {
            if (!signed || now() - signedAt > SIGNED_REUSE_MS) {
              signed = await this.sign(file, item.mimeType);
              signedAt = now();
            }
            lastLoaded = 0;
            await this.deps.put(signed.signed, file, (loaded, total) => {
              this.wireBytes += Math.max(0, loaded - lastLoaded);
              lastLoaded = loaded;
              this.update(id, { progress: total ? loaded / total : 0 });
            });
            putDone = true;
            this.update(id, { status: 'finishing', progress: 1 });
          }
          await this.deps.complete(signed!.sessionId, signed!.signed.file_id);
        },
        {
          sleep: this.deps.sleep,
          random: this.deps.random,
          onRetry: (n) => this.update(id, { retries: n }),
        }
      );
      this.deps.markSent(item.key);
      this.update(id, { status: 'done', progress: 1 });
    } catch (e) {
      const message = e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
      this.update(id, { status: 'error', error: message });
    }
  }
}
