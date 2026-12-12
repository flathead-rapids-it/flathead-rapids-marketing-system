/**
 * Disabled-button reason pattern. A disabled primary button always says why, in text next to it
 * (ActionBar shows it and links it with aria-describedby). Never leave a grey button with no reason.
 *
 *   const reason = firstReason([
 *     [!track, 'Pick a song or skip music.'],
 *     [!timingOk, 'Fix the timing problems above.'],
 *   ]);
 *   <ActionBar primary={{ label: 'Next', onClick: next, disabled: !!reason, reason }} />
 *
 * Keep each message short, plain, and about the next thing to do. Do not use the word "consent".
 */
export function firstReason(checks: ReadonlyArray<readonly [failing: boolean, message: string]>): string | null {
  for (const [failing, message] of checks) if (failing) return message;
  return null;
}

/** What the primary button shows. A busy button is disabled but gives no reason (the spinner is the reason). */
export function primaryState(p: { busy?: boolean; disabled?: boolean; reason?: string | null }): { disabled: boolean; busy: boolean; reason: string | null } {
  const busy = !!p.busy;
  const disabled = busy || !!p.disabled;
  return { disabled, busy, reason: !busy && p.disabled && p.reason ? p.reason : null };
}

/** The Make step's primary button: same slot as Next, busy while the Reel is sent, a reason when the timing is not valid. */
export function makePrimary(o: { starting: boolean; timingOk: boolean; onMake: () => void }) {
  return {
    label: 'Make the Reel',
    onClick: o.onMake,
    busy: o.starting,
    busyLabel: 'Making…',
    disabled: !o.timingOk,
    reason: firstReason([[!o.timingOk, 'Go back to Timing and fix the problems to make the Reel.']]),
  };
}

/** Why "Post this Reel" is not ready yet. Null when the Reel is complete. */
export function postReason(status: string | undefined): string | null {
  if (status === 'complete') return null;
  return status === 'failed' ? 'This Reel could not be made, so it cannot be posted. Duplicate it to try again.' : 'Available when the Reel is ready.';
}
