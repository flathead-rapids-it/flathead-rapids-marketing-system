// Turns the result of a test send that mailed nothing into a sentence the owner can act on.
// The server answers 200 with outcome 'blocked' (reason = the send gate's code) or 'error' (reason = SES error kind).

export type TestResult = { to: string; outcome: string; reason?: string; error?: string };

const REASONS: Record<string, (to: string) => string> = {
  not_allowlisted: (to) => `${to} is not on the allowed list, and mail is in test mode, so it was not sent. Only addresses on that list can get mail right now.`,
  mode_off: () => 'Sending is switched off, so nothing was sent.',
  live_not_ok: () => 'Live sending is not confirmed on the server, so nothing was sent.',
  kill_switch: () => 'The stop-all-sending switch is on, so nothing was sent.',
  send_paused: () => 'This email is paused, so nothing was sent.',
  send_canceled: () => 'This email was canceled, so nothing was sent.',
  from_not_allowed: () => 'The sender address is not on the server list of allowed senders.',
  no_config_set: () => 'The server has no tracking setup for this kind of mail.',
  bad_message: () => 'The address, sender or subject has a character that is not allowed (such as a line break).',
};

export function testFailureText(results: TestResult[]): string {
  if (!results.length) return 'The test was not sent.';
  return results
    .map((r) => {
      if (r.outcome === 'error') return `Amazon SES refused the test to ${r.to}: ${r.error ?? r.reason ?? 'unknown error'}`;
      const f = r.reason ? REASONS[r.reason] : undefined;
      return f ? f(r.to) : `The test to ${r.to} was not sent (${r.reason ?? r.outcome}).`;
    })
    .join(' ');
}
