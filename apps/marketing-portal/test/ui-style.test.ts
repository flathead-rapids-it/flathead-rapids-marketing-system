import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(__dirname, '..', 'components', 'objective');
const files = readdirSync(dir).filter((f) => f.endsWith('.tsx'));
const src = (f: string) => readFileSync(join(dir, f), 'utf8');

describe('Objective buttons use the shared scale', () => {
  it('has no button with its own border, fill or radius', () => {
    for (const f of files) {
      for (const m of src(f).matchAll(/<button[^>]*className="([^"]*)"/g)) {
        expect({ f, cls: m[1] }).not.toEqual({ f, cls: expect.stringMatching(/rounded-(md|lg)|\bborder\b|bg-red-700/) });
      }
    }
  });
  it('has no hand-copied underline text button', () => {
    for (const f of files) expect(src(f)).not.toContain('className="min-h-11 px-3 font-medium underline"');
  });
  it('says "Make this post LIVE" nowhere in the portal copy', () => {
    for (const f of files) expect(src(f)).not.toMatch(/Make this post LIVE/);
    expect(readFileSync(join(__dirname, '..', 'lib', 'today.ts'), 'utf8')).not.toMatch(/Make this post LIVE/);
  });
});
