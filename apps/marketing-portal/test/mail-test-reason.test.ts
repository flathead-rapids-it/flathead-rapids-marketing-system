import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { testFailureText } from '../lib/mail-test-reason';

describe('testFailureText', () => {
  it('names the address when it is not on the allowed list', () => {
    const t = testFailureText([{ to: 'me@example.com', outcome: 'blocked', reason: 'not_allowlisted' }]);
    expect(t).toContain('me@example.com');
    expect(t).toContain('not on the allowed list');
  });
  it('shows the SES error and falls back for unknown codes', () => {
    expect(testFailureText([{ to: 'a@b.c', outcome: 'error', reason: 'rejected', error: 'MessageRejected: x' }])).toContain('MessageRejected: x');
    expect(testFailureText([{ to: 'a@b.c', outcome: 'blocked', reason: 'zzz' }])).toContain('zzz');
    expect(testFailureText([])).toBe('The test was not sent.');
  });
  it('SendActions shows it instead of the generic message', () => {
    const src = readFileSync(join(__dirname, '..', 'components/mail/SendActions.tsx'), 'utf8');
    expect(src).toContain('testFailureText(r.data.results)');
  });
});
