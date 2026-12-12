import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, '../components/ReelBuilder.tsx'), 'utf8');

describe('phone editor top bar', () => {
  it('shows the same reason as the action bar when Next is disabled', () => {
    expect(src).toContain('id="editor-next-reason"');
    expect(src).toContain("aria-describedby={nextDisabled && nextReason ? 'editor-next-reason' : undefined}");
    expect(src).toContain('reason: nextReason');
  });
});
