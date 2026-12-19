import { readFileSync } from 'fs';
import { join } from 'path';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('action bar', () => {
  test('is opaque and has a top shadow, so nothing shows through', () => {
    const s = read('components/ActionBar.tsx');
    expect(s).not.toMatch(/bg-(white|neutral-950)\/\d+/);
    expect(s).toContain('bg-white ');
    expect(s).toContain('dark:bg-neutral-950"');
    expect(s).toContain('shadow-[0_-6px_8px_-6px');
  });
});

describe('item screen', () => {
  const s = read('components/objective/ItemView.tsx');
  test('caption and channels come before the photo on a phone only', () => {
    expect(s).toContain('max-lg:order-1');
    expect(s).toContain('max-lg:order-2');
  });
  test('loading shows a skeleton after 300 ms, not text only', () => {
    expect(s).toContain('<ItemSkeleton />');
    expect(s).toContain('setTimeout(() => setShow(true), 300)');
    expect(s).toContain('motion-safe:animate-pulse');
    expect(s).not.toContain('className="text-sm">Loading the post');
  });
  test('channel boxes are 44 px high with a 24 px checkbox', () => {
    expect(s).toMatch(/min-h-11[^"]*rounded-md border[^"]*"><input type="checkbox"/);
    expect(s).toContain('className="size-6 shrink-0"');
  });
});
