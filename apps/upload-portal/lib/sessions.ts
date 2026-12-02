import { MAX_FILES_PER_SESSION } from './files';

export type Slot = { used: number; ready: Promise<string> };

/**
 * Hands out upload-session slots. reserve() is synchronous: the slot is counted
 * before any network call, so parallel files can never push a session past its
 * limit, and all of them share one create-session promise.
 */
export class SessionManager {
  private current: Slot | null = null;

  constructor(
    private create: () => Promise<string>,
    private max = MAX_FILES_PER_SESSION
  ) {}

  reserve(): Slot {
    if (!this.current || this.current.used >= this.max) {
      const slot: Slot = { used: 0, ready: this.create() };
      // Registered first, so a failed create is forgotten before any waiter retries.
      slot.ready.catch(() => this.invalidate(slot));
      this.current = slot;
    }
    this.current.used += 1;
    return this.current;
  }

  /** Drop a session that is full, expired or rejected, so the next reserve() opens a new one. */
  invalidate(slot: Slot): void {
    if (this.current === slot) this.current = null;
  }
}
