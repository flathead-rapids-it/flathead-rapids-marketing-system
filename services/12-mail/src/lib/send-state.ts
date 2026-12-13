// The send state machine. One table, one function. Status only moves along these arrows; M9 (events) imports it too.
//   draft -> queued -> sending -> sent
//   queued <-> paused <-> sending      (pause and resume)
//   draft | queued | sending | paused -> canceled
// `scheduled` (M7b) sits between draft and queued. sent, canceled and failed never move.
export type SendStatus = 'draft' | 'scheduled' | 'queued' | 'sending' | 'paused' | 'sent' | 'canceled' | 'failed';

export const SEND_STATUSES: SendStatus[] = ['draft', 'scheduled', 'queued', 'sending', 'paused', 'sent', 'canceled', 'failed'];

const NEXT: Record<SendStatus, SendStatus[]> = {
  draft: ['scheduled', 'queued', 'canceled'],
  scheduled: ['draft', 'queued', 'canceled'],
  queued: ['sending', 'paused', 'canceled', 'sent', 'failed'],
  sending: ['sent', 'paused', 'canceled', 'failed'],
  paused: ['queued', 'sending', 'canceled'],
  sent: [],
  canceled: [],
  failed: [],
};

export const canMove = (from: SendStatus, to: SendStatus): boolean => NEXT[from]?.includes(to) ?? false;

/** Statuses in which a send may still be changed or its messages sent. */
export const LIVE_STATUSES: SendStatus[] = ['draft', 'scheduled', 'queued', 'sending', 'paused'];

/** Recipient statuses that are final for the worker (it never touches them again). */
export const RECIPIENT_DONE = ['sent', 'delivered', 'bounced', 'complained', 'skipped', 'failed', 'unknown', 'dry'] as const;
