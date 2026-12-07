import { buildCodeEmail } from '../src/senders';

describe('buildCodeEmail', () => {
  const m = buildCodeEmail({ UPLOAD_FROM_EMAIL: 'uploads@flatheadrapids.com' }, 'a@b.com', '123456');
  it('names the sender, puts the code in the subject, and has text and html', () => {
    expect(m.FromEmailAddress).toBe('Flathead Rapids Uploads <uploads@flatheadrapids.com>');
    expect(m.Content?.Simple?.Subject?.Data).toContain('123456');
    expect(m.Content?.Simple?.Body?.Text?.Data).toContain('123456');
    expect(m.Content?.Simple?.Body?.Html?.Data).toContain('123456');
    expect(m.ReplyToAddresses).toEqual(['it@flatheadrapids.com']);
  });
  it('keeps a From that already has a name', () => {
    const n = buildCodeEmail({ UPLOAD_FROM_EMAIL: 'X <x@y.com>' }, 'a@b.com', '1');
    expect(n.FromEmailAddress).toBe('X <x@y.com>');
  });
});
