import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { errorText, statusOf } from '../lib/pageError';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('error text', () => {
  it('names the HTTP status when the error has one', () => {
    expect(statusOf({ status: 503 })).toBe(503);
    expect(errorText({ status: 503 })).toContain('(503)');
    expect(errorText({ status: 403 })).toContain('(403)');
    expect(errorText({ status: 404 })).toContain('(404)');
    expect(errorText({ status: 418 })).toContain('418');
  });
  it('has no status for plain errors', () => {
    expect(statusOf(new Error('x'))).toBeNull();
    expect(statusOf({ status: 'bad' })).toBeNull();
    expect(errorText(new Error('x'))).toBe('This page could not load. Try again.');
  });
});

describe('error.tsx and loading.tsx', () => {
  it('exist, with a 44 px Try again and the wait notice', () => {
    const err = read('app/error.tsx');
    expect(err).toContain("'use client'");
    expect(err).toMatch(/min-h-12[^"]*"[\s\S]*Try again/);
    expect(err).toContain('<Wait');
    expect(read('app/loading.tsx')).toContain('PageLoading');
    expect(read('components/PageLoading.tsx')).toContain('<Wait');
  });
});

describe('landmark names', () => {
  it('are unique', () => {
    expect(read('components/Shell.tsx')).toContain('aria-label="Main, desktop"');
    expect(read('components/MobileNav.tsx')).toContain('aria-label="Main, phone"');
  });
});

describe('dark-mode brand text', () => {
  const files = (d: string): string[] =>
    readdirSync(join(root, d)).flatMap((f) => {
      const p = join(d, f);
      return statSync(join(root, p)).isDirectory() ? (f === 'measure' ? [] : files(p)) : /\.tsx$/.test(f) ? [p] : [];
    });
  it('every text-brand has a lighter dark colour (brand on near-black is 3.7:1, sky-400 is 9:1)', () => {
    const bad: string[] = [];
    for (const f of [...files('components'), ...files('app')]) {
      read(f).split('\n').forEach((line, i) => {
        if (/(?<![:-])text-brand/.test(line) && !/dark:text-sky-400/.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe('small text links', () => {
  it('use the 44 px hit area', () => {
    expect(read('app/globals.css')).toMatch(/\.hit::after[\s\S]*max\(100%, 44px\)/);
    expect(read('components/ReelDetail.tsx')).toContain('className="hit text-sm underline"');
    expect(read('components/PostLog.tsx')).toContain('hit underline');
  });
});
