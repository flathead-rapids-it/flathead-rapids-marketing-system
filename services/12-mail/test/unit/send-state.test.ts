import { canMove, SEND_STATUSES, type SendStatus } from '../../src/lib/send-state';

// Every pair of statuses, written out. A new arrow must be added here on purpose.
const ALLOWED: [SendStatus, SendStatus][] = [
  ['draft', 'scheduled'], ['draft', 'queued'], ['draft', 'canceled'],
  ['scheduled', 'draft'], ['scheduled', 'queued'], ['scheduled', 'canceled'],
  ['queued', 'sending'], ['queued', 'paused'], ['queued', 'canceled'], ['queued', 'sent'], ['queued', 'failed'],
  ['sending', 'sent'], ['sending', 'paused'], ['sending', 'canceled'], ['sending', 'failed'],
  ['paused', 'queued'], ['paused', 'sending'], ['paused', 'canceled'],
];

describe('send state machine', () => {
  it.each(SEND_STATUSES.flatMap((a) => SEND_STATUSES.map((b) => [a, b] as const)))('%s -> %s', (a, b) => {
    expect(canMove(a, b)).toBe(ALLOWED.some(([x, y]) => x === a && y === b));
  });
  it('sent, canceled and failed are final', () => {
    for (const end of ['sent', 'canceled', 'failed'] as const) for (const to of SEND_STATUSES) expect(canMove(end, to)).toBe(false);
  });
});
